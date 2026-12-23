import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { Transaction as PlaidTransaction } from 'plaid';

const {
  accountFindUnique,
  accountUpsert,
  txnFindUnique,
  txnUpsert,
  itemFindUniqueOrThrow,
  itemUpdate,
  metaUpsert,
  accountsBalanceGet,
  accountsGet,
  transactionsSync,
} = vi.hoisted(() => ({
  accountFindUnique: vi.fn(),
  accountUpsert: vi.fn(),
  txnFindUnique: vi.fn(),
  txnUpsert: vi.fn(),
  itemFindUniqueOrThrow: vi.fn(),
  itemUpdate: vi.fn(),
  metaUpsert: vi.fn(),
  accountsBalanceGet: vi.fn(),
  accountsGet: vi.fn(),
  transactionsSync: vi.fn(),
}));

vi.mock('./db.js', () => ({
  prisma: {
    account: { findUnique: accountFindUnique, upsert: accountUpsert },
    transaction: { findUnique: txnFindUnique, upsert: txnUpsert },
    item: { findUniqueOrThrow: itemFindUniqueOrThrow, update: itemUpdate },
    meta: { upsert: metaUpsert },
  },
}));

vi.mock('./crypto.js', () => ({
  decrypt: () => 'decrypted-access-token',
}));

vi.mock('./plaid.js', () => ({
  plaid: { accountsBalanceGet, accountsGet, transactionsSync },
  toMinorUnits: (amount: number | null | undefined) => Math.round((amount ?? 0) * 100),
}));

const { upsertTransaction, syncAccounts, syncItem, shouldSkipBalanceUpdate } = await import('./sync.js');

function plaidTxn(overrides: Partial<PlaidTransaction> = {}): PlaidTransaction {
  return {
    transaction_id: 'txn_1',
    account_id: 'acc_plaid_1',
    amount: 10,
    iso_currency_code: 'USD',
    date: '2026-01-01',
    authorized_date: null,
    name: 'Coffee Shop',
    merchant_name: null,
    personal_finance_category: null,
    payment_channel: 'in store',
    pending: false,
    pending_transaction_id: null,
    ...overrides,
  } as PlaidTransaction;
}

describe('upsertTransaction', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    accountFindUnique.mockResolvedValue({ id: 'row_acc_1' });
  });

  it('creates a plain transaction with no carried choices when there is no pending_transaction_id', async () => {
    await upsertTransaction(plaidTxn(), 'item_1');
    expect(txnFindUnique).not.toHaveBeenCalled();
    const { create } = txnUpsert.mock.calls[0][0];
    expect(create).not.toHaveProperty('reimbursable');
    expect(create).not.toHaveProperty('reimbursableShareCents');
    expect(create).not.toHaveProperty('countAsIncome');
  });

  it('carries reimbursable/share/countAsIncome from the pending row onto the newly-posted one', async () => {
    txnFindUnique.mockResolvedValue({ reimbursable: true, reimbursableShareCents: 2500, countAsIncome: false });
    await upsertTransaction(
      plaidTxn({ transaction_id: 'txn_posted', pending_transaction_id: 'txn_pending' }),
      'item_1',
    );
    expect(txnFindUnique).toHaveBeenCalledWith({
      where: { plaidTxnId: 'txn_pending' },
      select: { reimbursable: true, reimbursableShareCents: true, countAsIncome: true },
    });
    const { create } = txnUpsert.mock.calls[0][0];
    expect(create).toMatchObject({ reimbursable: true, reimbursableShareCents: 2500, countAsIncome: false });
  });

  it('never carries choices into the update branch, even when a pending row is found', async () => {
    txnFindUnique.mockResolvedValue({ reimbursable: true, reimbursableShareCents: 2500, countAsIncome: true });
    await upsertTransaction(
      plaidTxn({ transaction_id: 'txn_posted', pending_transaction_id: 'txn_pending' }),
      'item_1',
    );
    const { update } = txnUpsert.mock.calls[0][0];
    expect(update).not.toHaveProperty('reimbursable');
    expect(update).not.toHaveProperty('reimbursableShareCents');
    expect(update).not.toHaveProperty('countAsIncome');
  });

  it('skips rows for an account that has not been synced yet', async () => {
    accountFindUnique.mockResolvedValue(null);
    await upsertTransaction(plaidTxn(), 'item_1');
    expect(txnUpsert).not.toHaveBeenCalled();
  });
});

describe('syncAccounts balance mode', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    itemFindUniqueOrThrow.mockResolvedValue({ id: 'item_1', accessToken: 'enc' });
    accountsBalanceGet.mockResolvedValue({ data: { accounts: [] } });
    accountsGet.mockResolvedValue({ data: { accounts: [] } });
  });

  it('uses the live (billed) balance endpoint for mode "live"', async () => {
    await syncAccounts('item_1', 'live');
    expect(accountsBalanceGet).toHaveBeenCalled();
    expect(accountsGet).not.toHaveBeenCalled();
  });

  it('uses the free, cached endpoint for mode "cached"', async () => {
    await syncAccounts('item_1', 'cached');
    expect(accountsGet).toHaveBeenCalled();
    expect(accountsBalanceGet).not.toHaveBeenCalled();
  });
});

describe('shouldSkipBalanceUpdate', () => {
  const now = new Date('2026-01-02T00:00:00Z');

  it('never skips a live sync, however recent the existing balance is', () => {
    expect(shouldSkipBalanceUpdate('live', new Date('2026-01-01T23:59:00Z'), now)).toBe(false);
  });

  it('never skips when there is no existing balanceUpdatedAt', () => {
    expect(shouldSkipBalanceUpdate('cached', null, now)).toBe(false);
    expect(shouldSkipBalanceUpdate('cached', undefined, now)).toBe(false);
  });

  it('skips a cached sync within 24h of any prior write, live or cached', () => {
    expect(shouldSkipBalanceUpdate('cached', new Date('2026-01-01T12:00:00Z'), now)).toBe(true);
  });

  it('allows a cached sync to write again once 24h have passed', () => {
    expect(shouldSkipBalanceUpdate('cached', new Date('2026-01-01T00:00:00Z'), now)).toBe(false);
  });
});

describe('syncAccounts balance freshness', () => {
  const plaidAccount = {
    account_id: 'acc_plaid_1',
    name: 'Checking',
    official_name: null,
    mask: '1234',
    type: 'depository',
    subtype: 'checking',
    balances: { current: 100, available: 100, iso_currency_code: 'USD' },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    itemFindUniqueOrThrow.mockResolvedValue({ id: 'item_1', accessToken: 'enc' });
    accountsGet.mockResolvedValue({ data: { accounts: [plaidAccount] } });
    accountsBalanceGet.mockResolvedValue({ data: { accounts: [plaidAccount] } });
  });

  it('skips the balance fields on a cached sync when a recent write exists, but still updates other fields', async () => {
    accountFindUnique.mockResolvedValue({ balanceUpdatedAt: new Date() });
    await syncAccounts('item_1', 'cached');
    const { update } = accountUpsert.mock.calls[0][0];
    expect(update).not.toHaveProperty('currentBalance');
    expect(update).not.toHaveProperty('availableBalance');
    expect(update).not.toHaveProperty('balanceUpdatedAt');
    expect(update.name).toBe('Checking');
  });

  it('writes the balance fields on a cached sync when the existing one is stale', async () => {
    accountFindUnique.mockResolvedValue({ balanceUpdatedAt: new Date(Date.now() - 25 * 60 * 60 * 1000) });
    await syncAccounts('item_1', 'cached');
    const { update } = accountUpsert.mock.calls[0][0];
    expect(update.currentBalance).toBe(10000);
    expect(update).toHaveProperty('balanceUpdatedAt');
  });

  it('writes the balance fields on a cached sync for a brand-new account', async () => {
    accountFindUnique.mockResolvedValue(null);
    await syncAccounts('item_1', 'cached');
    const { create } = accountUpsert.mock.calls[0][0];
    expect(create.currentBalance).toBe(10000);
  });

  it('always writes the balance fields on a live sync, even if one was just written', async () => {
    accountFindUnique.mockResolvedValue({ balanceUpdatedAt: new Date() });
    await syncAccounts('item_1', 'live');
    const { update } = accountUpsert.mock.calls[0][0];
    expect(update.currentBalance).toBe(10000);
    expect(update).toHaveProperty('balanceUpdatedAt');
  });
});

describe('syncItem', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    itemFindUniqueOrThrow.mockResolvedValue({ id: 'item_1', accessToken: 'enc', cursor: null });
    accountsGet.mockResolvedValue({ data: { accounts: [] } });
    accountsBalanceGet.mockResolvedValue({ data: { accounts: [] } });
    transactionsSync.mockResolvedValue({
      data: { added: [], modified: [], removed: [], has_more: false, next_cursor: 'cursor_1' },
    });
  });

  it('still syncs transactions when the balance check fails', async () => {
    accountsGet.mockRejectedValue(new Error('balance check boom'));
    const result = await syncItem('item_1');
    expect(transactionsSync).toHaveBeenCalled();
    expect(result).toMatchObject({ added: 0, modified: 0, removed: 0 });
    expect((result as { balanceError?: { error: string } }).balanceError?.error).toBe('balance check boom');
  });

  it('marks the item login_required when the balance check reports ITEM_LOGIN_REQUIRED, without throwing', async () => {
    const err = Object.assign(new Error('bad login'), {
      isAxiosError: true,
      response: { data: { error_code: 'ITEM_LOGIN_REQUIRED', error_message: 'bad login' } },
    });
    accountsGet.mockRejectedValue(err);
    await syncItem('item_1');
    expect(itemUpdate).toHaveBeenCalledWith({ where: { id: 'item_1' }, data: { status: 'login_required' } });
    expect(transactionsSync).toHaveBeenCalled();
  });

  it('does not report a balanceError when the balance check succeeds', async () => {
    const result = await syncItem('item_1');
    expect(result).not.toHaveProperty('balanceError');
  });

  it('passes liveBalance through to syncAccounts', async () => {
    await syncItem('item_1', { liveBalance: true });
    expect(accountsBalanceGet).toHaveBeenCalled();
    expect(accountsGet).not.toHaveBeenCalled();
  });

  it('does not bother falling back to cached balance on ITEM_LOGIN_REQUIRED — the token is bad either way', async () => {
    const err = Object.assign(new Error('bad login'), {
      isAxiosError: true,
      response: { data: { error_code: 'ITEM_LOGIN_REQUIRED', error_message: 'bad login' } },
    });
    accountsBalanceGet.mockRejectedValue(err);
    await syncItem('item_1', { liveBalance: true });
    expect(accountsGet).not.toHaveBeenCalled();
  });
});

describe('syncItem — a failed live balance check must not lose transactions', () => {
  const plaidAccount = {
    account_id: 'acc_plaid_1',
    name: 'Checking',
    official_name: null,
    mask: '1234',
    type: 'depository',
    subtype: 'checking',
    balances: { current: 100, available: 100, iso_currency_code: 'USD' },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    itemFindUniqueOrThrow.mockResolvedValue({ id: 'item_1', accessToken: 'enc', cursor: null });
  });

  it('falls back to the cached balance endpoint on a new bank, so its transactions are still stored', async () => {
    accountsBalanceGet.mockRejectedValue(new Error('live balance boom'));
    accountsGet.mockResolvedValue({ data: { accounts: [plaidAccount] } });
    // the fallback call creates the account row; findUnique now sees it
    accountFindUnique.mockResolvedValue({ id: 'acc_row_1', balanceUpdatedAt: null });
    transactionsSync.mockResolvedValue({
      data: {
        added: [plaidTxn({ transaction_id: 'txn_new' })],
        modified: [],
        removed: [],
        has_more: false,
        next_cursor: 'cursor_1',
      },
    });

    const result = (await syncItem('item_1', { liveBalance: true })) as {
      added: number;
      modified: number;
      removed: number;
      balanceError?: { error: string };
    };

    expect(accountsBalanceGet).toHaveBeenCalled();
    expect(accountsGet).toHaveBeenCalled(); // the fallback
    expect(accountUpsert).toHaveBeenCalled(); // account row created via the fallback
    expect(txnUpsert).toHaveBeenCalled(); // transaction actually stored
    expect(result).toMatchObject({ added: 1, modified: 0, removed: 0 });
    expect(result.balanceError?.error).toBe('live balance boom'); // original error still reported
    expect(itemUpdate).toHaveBeenCalledWith({ where: { id: 'item_1' }, data: { cursor: 'cursor_1' } });
  });

  it('does not save the cursor when both account calls fail, so a later successful sync stores everything', async () => {
    accountsBalanceGet.mockRejectedValue(new Error('live balance boom'));
    accountsGet.mockRejectedValue(new Error('cached balance also boom'));
    accountFindUnique.mockResolvedValue(null); // no account row exists anywhere
    transactionsSync.mockResolvedValue({
      data: {
        added: [plaidTxn({ transaction_id: 'txn_new' })],
        modified: [],
        removed: [],
        has_more: false,
        next_cursor: 'cursor_1',
      },
    });

    const first = (await syncItem('item_1', { liveBalance: true })) as {
      added: number;
      modified: number;
      removed: number;
      transactionsError?: { error: string };
    };
    expect(first).toMatchObject({ added: 0, modified: 0, removed: 0 });
    expect(first.transactionsError?.error).toMatch(/account not synced yet/);
    expect(itemUpdate.mock.calls.some(([arg]) => arg && typeof arg === 'object' && 'data' in arg && 'cursor' in (arg as { data: object }).data)).toBe(false);

    // The next sync: the cursor was never advanced, so Plaid returns the
    // exact same delta, and this time the account exists.
    vi.clearAllMocks();
    itemFindUniqueOrThrow.mockResolvedValue({ id: 'item_1', accessToken: 'enc', cursor: null });
    accountsBalanceGet.mockResolvedValue({ data: { accounts: [plaidAccount] } });
    accountFindUnique.mockResolvedValue({ id: 'acc_row_1', balanceUpdatedAt: null });
    transactionsSync.mockResolvedValue({
      data: {
        added: [plaidTxn({ transaction_id: 'txn_new' })],
        modified: [],
        removed: [],
        has_more: false,
        next_cursor: 'cursor_1',
      },
    });

    const second = (await syncItem('item_1', { liveBalance: true })) as {
      added: number;
      modified: number;
      removed: number;
      transactionsError?: { error: string };
    };
    expect(second).toMatchObject({ added: 1, modified: 0, removed: 0 });
    expect(second.transactionsError).toBeUndefined();
    expect(itemUpdate).toHaveBeenCalledWith({ where: { id: 'item_1' }, data: { cursor: 'cursor_1' } });
  });
});

describe('syncTransactions — only counts what was actually stored', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    itemFindUniqueOrThrow.mockResolvedValue({ id: 'item_1', accessToken: 'enc', cursor: null });
  });

  it('withholds the cursor and reports transactionsError when any row has no matching account', async () => {
    accountFindUnique
      .mockResolvedValueOnce({ id: 'acc_row_1' }) // txn_ok
      .mockResolvedValueOnce(null); // txn_orphan
    transactionsSync.mockResolvedValue({
      data: {
        added: [plaidTxn({ transaction_id: 'txn_ok' }), plaidTxn({ transaction_id: 'txn_orphan' })],
        modified: [],
        removed: [],
        has_more: false,
        next_cursor: 'cursor_1',
      },
    });

    const { syncTransactions } = await import('./sync.js');
    const result = (await syncTransactions('item_1')) as {
      added: number;
      modified: number;
      removed: number;
      transactionsError?: { error: string };
    };

    expect(result.added).toBe(1); // only the stored one counted
    expect(result.transactionsError?.error).toContain('1 transaction');
    expect(itemUpdate).not.toHaveBeenCalled();
    expect(metaUpsert).not.toHaveBeenCalled();
  });
});
