import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { prisma } from '../db.js';
import { requireAuth } from '../auth.js';
import {
  summarize,
  appliesIncomeOverride,
  isSpendingRow,
  spendingExclusionReason,
  spendContribution,
} from '../spendingRules.js';
import { env } from '../env.js';

// Amount-range buckets for the spending-distribution summary, in dollars.
// `min` is exclusive, `max` is inclusive (except the top, open-ended bucket).
// Ordered smallest to largest — the frontend renders them left to right.
const AMOUNT_BUCKETS = [
  { label: '$0 – $20', min: 0, max: 20 },
  { label: '$20 – $50', min: 20, max: 50 },
  { label: '$50 – $100', min: 50, max: 100 },
  { label: '$100 – $250', min: 100, max: 250 },
  { label: '$250 – $500', min: 250, max: 500 },
  { label: '$500 – $1,000', min: 500, max: 1000 },
  { label: '$1,000+', min: 1000, max: null },
] as const;

// Filters shared by the transaction list and the amount-bucket summary.
const listFilters = z.object({
  accountId: z.string().optional(),
  itemId: z.string().optional(), // financial institution (Plaid Item)
  search: z.string().optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  // comma-separated AMOUNT_BUCKETS `min` markers selected on the graph, e.g.
  // "0,500,1000" — matches a transaction that falls in ANY of them (OR)
  amountBuckets: z.string().optional(),
  // 'out' = money spent (red in the grid), 'in' = money gained (green)
  flow: z.enum(['all', 'out', 'in']).default('all'),
});

// Structural filters only — date range, account/institution, search text.
// Flow and amountBuckets are applied in JS (see applyListFilters below)
// because "only show rows that count as spending" needs isSpendingRow,
// which depends on the account's type and the roommate's name, not just the
// row itself.
function buildWhere(q: z.infer<typeof listFilters>): Prisma.TransactionWhereInput {
  const where: Prisma.TransactionWhereInput = {};
  if (q.accountId) where.accountId = q.accountId;
  if (q.itemId) where.itemId = q.itemId;
  if (q.search) where.name = { contains: q.search };
  if (q.from || q.to) {
    where.date = {
      ...(q.from ? { gte: new Date(q.from) } : {}),
      ...(q.to ? { lte: new Date(q.to) } : {}),
    };
  }
  return where;
}

function matchesAnyBucket(amountCents: number, buckets: readonly { min: number; max: number | null }[]): boolean {
  return buckets.some((b) => amountCents > b.min * 100 && (b.max === null || amountCents <= b.max * 100));
}

interface AnnotatedRow {
  name: string;
  amount: number;
  account: { type: string };
  countsAsSpending: boolean;
}

// The "Spent" filter and the amount-range filter both only show rows that
// count as spending, so the transaction list always matches the "Spending by
// amount" chart. With "all" flow and no range selected, every structurally
// matching row is kept (non-spending ones are just dimmed by the frontend
// via countsAsSpending/notCountedReason).
function applyListFilters<T extends AnnotatedRow>(
  rows: T[],
  flow: 'all' | 'out' | 'in',
  amountBuckets: string | undefined,
): T[] {
  let result = rows;
  if (flow === 'out') result = result.filter((r) => r.amount > 0);
  else if (flow === 'in') result = result.filter((r) => r.amount < 0);

  let bucketsSelected = false;
  if (amountBuckets) {
    const mins = new Set(amountBuckets.split(',').map(Number));
    const selected = AMOUNT_BUCKETS.filter((b) => mins.has(b.min));
    if (selected.length) {
      bucketsSelected = true;
      result = result.filter((r) => matchesAnyBucket(r.amount, selected));
    }
  }

  if (flow === 'out' || bucketsSelected) result = result.filter((r) => r.countsAsSpending);
  return result;
}

export async function transactionRoutes(app: FastifyInstance) {
  app.get('/api/transactions', { preHandler: requireAuth }, async (request) => {
    const q = listFilters
      .extend({
        page: z.coerce.number().min(0).default(0),
        pageSize: z.coerce.number().min(1).max(200).default(50),
        sortField: z.enum(['date', 'name', 'amount', 'category', 'pending', 'account']).default('date'),
        sortOrder: z.enum(['asc', 'desc']).default('desc'),
      })
      .parse(request.query);

    const where = buildWhere(q);

    const matching = await prisma.transaction.findMany({
      where,
      include: { account: { select: { name: true, mask: true, type: true } } },
    });

    // Whether the "count as income" and "reimbursable" toggles have any
    // effect on each row, and whether it counts as real spending (and why
    // not, for the dimmed "Not counted" rows) — computed here so the
    // frontend doesn't have to duplicate spendingRules' carve-outs.
    const annotated = matching.map((r) => {
      const base = { name: r.name, amount: r.amount, accountType: r.account.type };
      return {
        ...r,
        canCountAsIncome: appliesIncomeOverride(base, env.ROOMMATE_NAME),
        canBeReimbursable: r.amount > 0,
        countsAsSpending: isSpendingRow(base, env.ROOMMATE_NAME),
        notCountedReason: r.amount > 0 ? spendingExclusionReason(base, env.ROOMMATE_NAME) : null,
      };
    });

    const filtered = applyListFilters(annotated, q.flow, q.amountBuckets);

    const dir = q.sortOrder === 'desc' ? -1 : 1;
    filtered.sort((a, b) => {
      let primary: number;
      switch (q.sortField) {
        case 'date':
          primary = a.date.getTime() - b.date.getTime();
          break;
        case 'name':
          primary = a.name.localeCompare(b.name);
          break;
        case 'amount':
          primary = a.amount - b.amount;
          break;
        case 'category':
          primary = (a.category ?? '').localeCompare(b.category ?? '');
          break;
        case 'pending':
          primary = Number(a.pending) - Number(b.pending);
          break;
        case 'account':
          primary = a.account.name.localeCompare(b.account.name);
          break;
      }
      primary *= dir;
      if (primary !== 0) return primary;
      // secondary sort by date (desc) keeps paging stable when the primary field has ties
      return q.sortField === 'date' ? 0 : b.date.getTime() - a.date.getTime();
    });

    const total = filtered.length;
    const rows = filtered.slice(q.page * q.pageSize, q.page * q.pageSize + q.pageSize);

    return { rows, total, page: q.page, pageSize: q.pageSize };
  });

  // Count + total per amount range, over whatever the transaction list is
  // currently filtered to (same accountId/search/from/to). Only rows that
  // count as real spending (isSpendingRow — matches summarize()'s purchase
  // branch), so a card bill payment or an internal transfer never shows up
  // alongside the charge it's paying off. A reimbursable row's bucket
  // placement still uses its full amount, but its contribution to the
  // bucket's dollar total is only "my share" (spendContribution). Includes
  // pending rows, same as the list itself — these two used to disagree
  // (pending: false here but not there), which showed up as the bucket total
  // silently lagging the list's row count.
  app.get('/api/transactions/buckets', { preHandler: requireAuth }, async (request) => {
    const q = listFilters.parse(request.query);
    const where = buildWhere(q);

    const matching = await prisma.transaction.findMany({
      where,
      select: {
        name: true,
        category: true,
        amount: true,
        reimbursable: true,
        reimbursableShareCents: true,
        account: { select: { type: true } },
      },
    });

    const spendingRows = matching.filter((r) =>
      isSpendingRow({ name: r.name, amount: r.amount, accountType: r.account.type }, env.ROOMMATE_NAME),
    );

    const buckets = AMOUNT_BUCKETS.map((b) => {
      const inBucket = spendingRows.filter((r) => matchesAnyBucket(r.amount, [b]));
      const total = inBucket.reduce((sum, r) => sum + spendContribution(r), 0);
      return { label: b.label, min: b.min, max: b.max, count: inBucket.length, total };
    });

    return { buckets };
  });

  // Income/spend breakdown for the dashboard, over an arbitrary date window
  // (a rolling range or a specific calendar month), optionally scoped to one
  // account or institution. The window is resolved client-side; this route
  // just takes the resulting from/to. All the classification logic lives in
  // spendingRules.summarize() — see its doc comment for the rules.
  app.get('/api/summary', { preHandler: requireAuth }, async (request) => {
    const q = z
      .object({
        from: z.string().optional(),
        to: z.string().optional(),
        accountId: z.string().optional(),
        itemId: z.string().optional(),
      })
      .parse(request.query);

    // 120-day fallback if neither bound is given (e.g. a direct API call)
    const since = q.from
      ? new Date(q.from)
      : (() => {
          const d = new Date();
          d.setDate(d.getDate() - 120);
          return d;
        })();
    const until = q.to ? new Date(q.to) : undefined;

    const rows = await prisma.transaction.findMany({
      where: {
        date: { gte: since, ...(until ? { lte: until } : {}) },
        ...(q.accountId ? { accountId: q.accountId } : {}),
        ...(q.itemId ? { itemId: q.itemId } : {}),
      },
      select: {
        name: true,
        category: true,
        categoryDetailed: true,
        amount: true,
        reimbursable: true,
        reimbursableShareCents: true,
        countAsIncome: true,
        account: { select: { type: true } },
      },
    });

    // Scoping to one account/bank usually splits the rent charge from the
    // roommate's payment across two different results (they land on
    // different accounts) — netting them against each other here would make
    // one of those results negative for no real reason, so skip it.
    const isAccountFiltered = Boolean(q.accountId || q.itemId);

    return summarize(
      rows.map((r) => ({ ...r, accountType: r.account.type })),
      env.ROOMMATE_NAME,
      { netRoommateAgainstRent: !isAccountFiltered },
    );
  });

  // "Friends are paying me back" toggle on a single row, with an optional
  // "my share" amount (in cents) that still counts toward spending. Only a
  // purchase (amount > 0) can be reimbursable — a refund can't be "paid
  // back", and spendContribution() would otherwise ignore the flag anyway.
  app.patch('/api/transactions/:id/reimbursable', { preHandler: requireAuth }, async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const body = z
      .object({ reimbursable: z.boolean(), shareCents: z.number().int().min(0).optional() })
      .safeParse(request.body ?? {});
    if (!body.success) return reply.code(400).send({ error: 'bad request' });

    const existing = await prisma.transaction.findUnique({ where: { id: params.id }, select: { amount: true } });
    if (!existing) return reply.code(404).send({ error: 'not found' });
    if (body.data.reimbursable && existing.amount <= 0) {
      return reply.code(400).send({ error: 'only a purchase can be marked reimbursable' });
    }

    const txn = await prisma.transaction.update({
      where: { id: params.id },
      data: {
        reimbursable: body.data.reimbursable,
        reimbursableShareCents: body.data.reimbursable ? (body.data.shareCents ?? 0) : 0,
      },
    });
    return { transaction: txn };
  });

  // Force a specific inflow (e.g. a Zelle/Venmo payment that's real income,
  // not a payback) into the income total, overriding its default
  // classification in spendingRules.summarize().
  app.patch('/api/transactions/:id/count-as-income', { preHandler: requireAuth }, async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const body = z.object({ countAsIncome: z.boolean() }).safeParse(request.body ?? {});
    if (!body.success) return reply.code(400).send({ error: 'bad request' });

    const txn = await prisma.transaction.update({
      where: { id: params.id },
      data: { countAsIncome: body.data.countAsIncome },
    });
    return { transaction: txn };
  });
}
