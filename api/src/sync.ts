import type { Transaction as PlaidTransaction, RemovedTransaction } from 'plaid';
import { prisma } from './db.js';
import { decrypt } from './crypto.js';
import { plaid, toMinorUnits } from './plaid.js';
import { applyCategoryOverride } from './spendingRules.js';

const BALANCE_FRESHNESS_MS = 24 * 60 * 60 * 1000;

/** Whether a sync in `mode` should leave the stored balance alone rather
 * than overwrite it with what Plaid just returned. A cached sync never
 * rewrites a balance (live or cached) that was written less than 24h ago —
 * a cached balance can be older than a live one just fetched, and routine
 * background syncs shouldn't hammer the row every few hours either. A live
 * sync always writes: it's the freshest source there is. */
export function shouldSkipBalanceUpdate(
  mode: 'live' | 'cached',
  existingBalanceUpdatedAt: Date | null | undefined,
  now: Date = new Date(),
): boolean {
  if (mode === 'live' || !existingBalanceUpdatedAt) return false;
  return now.getTime() - existingBalanceUpdatedAt.getTime() < BALANCE_FRESHNESS_MS;
}

/**
 * Pull the latest account balances for an Item and upsert them.
 *
 * `mode: 'live'` uses /accounts/balance/get, which forces a live balance
 * check with the institution — confirmed to return a materially different,
 * correct balance where /accounts/get had been serving a stale cached one.
 * It's billed per call, so it's reserved for "sync now" and newly-linked
 * banks. `mode: 'cached'` uses /accounts/get (free) for routine background
 * syncs — see shouldSkipBalanceUpdate above for when that's allowed to
 * actually write the balance.
 */
export async function syncAccounts(itemId: string, mode: 'live' | 'cached') {
  const item = await prisma.item.findUniqueOrThrow({ where: { id: itemId } });
  const accessToken = decrypt(item.accessToken);

  const { data } =
    mode === 'live'
      ? await plaid.accountsBalanceGet({ access_token: accessToken })
      : await plaid.accountsGet({ access_token: accessToken });

  for (const acc of data.accounts) {
    const existing = await prisma.account.findUnique({
      where: { plaidAccountId: acc.account_id },
      select: { balanceUpdatedAt: true },
    });
    const skipBalance = shouldSkipBalanceUpdate(mode, existing?.balanceUpdatedAt);
    const now = new Date();

    const fields = {
      name: acc.name,
      officialName: acc.official_name ?? null,
      mask: acc.mask ?? null,
      type: String(acc.type),
      subtype: acc.subtype ? String(acc.subtype) : null,
      isoCurrencyCode: acc.balances.iso_currency_code ?? null,
      ...(skipBalance
        ? {}
        : {
            currentBalance: toMinorUnits(acc.balances.current),
            availableBalance: toMinorUnits(acc.balances.available),
            balanceUpdatedAt: now,
          }),
    };

    await prisma.account.upsert({
      where: { plaidAccountId: acc.account_id },
      create: { plaidAccountId: acc.account_id, itemId: item.id, ...fields },
      update: fields,
    });
  }
}

async function accountRowId(plaidAccountId: string, itemId: string): Promise<string | null> {
  const acc = await prisma.account.findUnique({ where: { plaidAccountId } });
  return acc?.id ?? null;
}

/** Stores one transaction and reports whether it actually landed. Returns
 * false if the account it belongs to doesn't exist yet (e.g. syncAccounts
 * failed outright on a brand-new bank) — the caller must not advance the
 * sync cursor past a row that couldn't be stored, or it's lost for good. */
export async function upsertTransaction(txn: PlaidTransaction, itemId: string): Promise<boolean> {
  const accId = await accountRowId(txn.account_id, itemId);
  if (!accId) return false; // account not seen yet; syncAccounts runs first so this is rare

  const data = {
    itemId,
    accountId: accId,
    amount: toMinorUnits(txn.amount),
    isoCurrencyCode: txn.iso_currency_code ?? null,
    date: new Date(txn.date),
    authorizedDate: txn.authorized_date ? new Date(txn.authorized_date) : null,
    name: txn.name,
    merchantName: txn.merchant_name ?? null,
    category: applyCategoryOverride(txn.name, txn.personal_finance_category?.primary ?? null),
    categoryDetailed: txn.personal_finance_category?.detailed ?? null,
    paymentChannel: txn.payment_channel ?? null,
    pending: txn.pending,
  };

  // When a pending charge posts, Plaid gives it a brand-new transaction_id
  // and points back to the pending one via pending_transaction_id — the old
  // pending row is deleted once Plaid reports it in `removed`. Carry the
  // user's choices on that row forward onto the new one, but only on
  // *create*: if the posted row already exists (e.g. it's synced again),
  // never overwrite choices already made on it directly.
  let carried: Partial<{ reimbursable: boolean; reimbursableShareCents: number; countAsIncome: boolean }> = {};
  if (txn.pending_transaction_id) {
    const pendingRow = await prisma.transaction.findUnique({
      where: { plaidTxnId: txn.pending_transaction_id },
      select: { reimbursable: true, reimbursableShareCents: true, countAsIncome: true },
    });
    if (pendingRow) carried = pendingRow;
  }

  await prisma.transaction.upsert({
    where: { plaidTxnId: txn.transaction_id },
    create: { plaidTxnId: txn.transaction_id, ...data, ...carried },
    update: data,
  });
  return true;
}

/**
 * Incremental transactions sync for a single Item using the /transactions/sync
 * cursor. Handles added / modified / removed and pages until has_more is false.
 */
export async function syncTransactions(itemId: string) {
  const item = await prisma.item.findUniqueOrThrow({ where: { id: itemId } });
  const accessToken = decrypt(item.accessToken);

  let cursor = item.cursor ?? undefined;
  let added: PlaidTransaction[] = [];
  let modified: PlaidTransaction[] = [];
  let removed: RemovedTransaction[] = [];
  let hasMore = true;

  while (hasMore) {
    const { data } = await plaid.transactionsSync({
      access_token: accessToken,
      cursor,
    });
    added = added.concat(data.added);
    modified = modified.concat(data.modified);
    removed = removed.concat(data.removed);
    hasMore = data.has_more;
    cursor = data.next_cursor;
  }

  let storedAdded = 0;
  let missingAccount = 0;
  for (const txn of added) {
    if (await upsertTransaction(txn, itemId)) storedAdded++;
    else missingAccount++;
  }
  let storedModified = 0;
  for (const txn of modified) {
    if (await upsertTransaction(txn, itemId)) storedModified++;
    else missingAccount++;
  }
  if (removed.length) {
    await prisma.transaction.deleteMany({
      where: { plaidTxnId: { in: removed.map((r) => r.transaction_id!) } },
    });
  }

  // A row whose account doesn't exist yet couldn't be stored. Plaid's sync
  // cursor only ever moves forward — advancing it past that row anyway
  // would drop it for good, since the next sync would no longer see it in
  // the delta. Leave the cursor where it was instead, so the exact same
  // rows come back (stored ones upsert harmlessly again) once the account
  // exists.
  if (missingAccount > 0) {
    return {
      added: storedAdded,
      modified: storedModified,
      removed: removed.length,
      transactionsError: { error: `${missingAccount} transaction(s) skipped: account not synced yet` },
    };
  }

  await prisma.item.update({
    where: { id: itemId },
    data: { cursor },
  });

  await prisma.meta.upsert({
    where: { key: 'lastSyncAt' },
    create: { key: 'lastSyncAt', value: new Date().toISOString() },
    update: { value: new Date().toISOString() },
  });

  return { added: storedAdded, modified: storedModified, removed: removed.length };
}

/**
 * Sync one Item's accounts (balance check) and transactions. A failed
 * balance check is reported but never blocks the transactions sync that
 * follows — losing a balance refresh is much less costly than silently
 * falling behind on transactions. `liveBalance: true` is for "sync now" and
 * newly-linked banks; omit it for routine/background syncs.
 */
export async function syncItem(itemId: string, options: { liveBalance?: boolean } = {}) {
  const mode: 'live' | 'cached' = options.liveBalance ? 'live' : 'cached';
  let balanceError: { error: string; error_code?: string; error_type?: string } | undefined;
  try {
    await syncAccounts(itemId, mode);
  } catch (err) {
    balanceError = describeError(err);
    if (balanceError.error_code === 'ITEM_LOGIN_REQUIRED') {
      await prisma.item.update({ where: { id: itemId }, data: { status: 'login_required' } });
    }
    // The live balance call failed — fall back to the free/cached endpoint
    // so account rows still get created for a brand-new bank. Transactions
    // below would otherwise have nowhere to attach to and get silently
    // skipped. (shouldSkipBalanceUpdate still protects a balance written
    // within the last 24h.) Skip the fallback on ITEM_LOGIN_REQUIRED — the
    // same bad access token would just fail it again.
    if (mode === 'live' && balanceError.error_code !== 'ITEM_LOGIN_REQUIRED') {
      try {
        await syncAccounts(itemId, 'cached');
      } catch {
        // Both calls failed. Account rows may still be missing; syncTransactions
        // below detects that itself and refuses to advance the cursor, so
        // nothing is lost — the original (live) error above is still reported.
      }
    }
  }
  const result = await syncTransactions(itemId);
  return balanceError ? { ...result, balanceError } : result;
}

interface PlaidErrorBody {
  error_code?: string;
  error_type?: string;
  error_message?: string;
}

function describeError(err: unknown): { error: string; error_code?: string; error_type?: string } {
  const axiosLike = err as { isAxiosError?: boolean; response?: { data: PlaidErrorBody } };
  if (axiosLike.isAxiosError && axiosLike.response) {
    const data = axiosLike.response.data ?? {};
    return {
      error: data.error_message ?? 'Plaid request failed',
      error_code: data.error_code,
      error_type: data.error_type,
    };
  }
  return { error: (err as Error).message };
}

export async function syncAll(options: { liveBalance?: boolean } = {}) {
  const items = await prisma.item.findMany({ where: { status: 'active' } });
  const results: Record<string, unknown> = {};
  for (const item of items) {
    try {
      results[item.id] = await syncItem(item.id, options);
    } catch (err) {
      const described = describeError(err);
      results[item.id] = described;
      // mark the item so the UI can prompt for re-link instead of syncing silently forever
      if (described.error_code === 'ITEM_LOGIN_REQUIRED') {
        await prisma.item.update({ where: { id: item.id }, data: { status: 'login_required' } });
      }
    }
  }
  return results;
}
