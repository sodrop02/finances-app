import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { prisma } from '../db.js';
import { requireAuth } from '../auth.js';
import { sumSpend, todayInTZ, monthWindow, monthWindowRelative } from '../spendingRules.js';

const TIME_ZONE = 'America/New_York';
const DEFAULT_CAP_CENTS = 150_000; // $1,500
const SETTINGS_KEY = 'spendingCap';

interface SpendingCapSettings {
  capCents: number;
  accountIds: string[];
}

async function getSettings(): Promise<SpendingCapSettings> {
  const row = await prisma.meta.findUnique({ where: { key: SETTINGS_KEY } });
  if (row) return JSON.parse(row.value) as SpendingCapSettings;

  // No settings saved yet — default to the Bilt Obsidian Card if we can find
  // one, so the card isn't empty on first load.
  const biltCard = await prisma.account.findFirst({ where: { name: 'Bilt Obsidian Card' } });
  return { capCents: DEFAULT_CAP_CENTS, accountIds: biltCard ? [biltCard.id] : [] };
}

async function computeSpend(accountIds: string[], from: string, to: string): Promise<number> {
  if (accountIds.length === 0) return 0;
  const rows = await prisma.transaction.findMany({
    where: {
      accountId: { in: accountIds },
      date: { gte: new Date(from), lte: new Date(to) },
    },
    select: { name: true, category: true, amount: true, reimbursable: true, reimbursableShareCents: true },
  });
  return sumSpend(rows);
}

export async function spendingCapRoutes(app: FastifyInstance) {
  app.get('/api/settings/spending-cap', { preHandler: requireAuth }, async () => getSettings());

  app.put('/api/settings/spending-cap', { preHandler: requireAuth }, async (request, reply) => {
    const body = z
      .object({ capCents: z.number().int().min(0), accountIds: z.array(z.string()) })
      .safeParse(request.body ?? {});
    if (!body.success) return reply.code(400).send({ error: 'bad request' });

    await prisma.meta.upsert({
      where: { key: SETTINGS_KEY },
      create: { key: SETTINGS_KEY, value: JSON.stringify(body.data) },
      update: { value: JSON.stringify(body.data) },
    });
    return body.data;
  });

  // Dashboard card: spend so far this calendar month (America/New_York)
  // against the cap, pace projection, and the last 3 months for comparison.
  app.get('/api/spending-cap', { preHandler: requireAuth }, async () => {
    const settings = await getSettings();
    const today = todayInTZ(TIME_ZONE);
    const current = monthWindow(today.year, today.month);

    const spentCents = await computeSpend(settings.accountIds, current.from, current.to);
    const remainingCents = settings.capCents - spentCents;
    const remainingDays = current.daysInMonth - today.day + 1; // today counts as remaining
    const remainingPerDayCents = Math.round(remainingCents / remainingDays);
    const projectedCents = Math.round((spentCents / today.day) * current.daysInMonth);

    const status: 'green' | 'yellow' | 'red' =
      spentCents > settings.capCents ? 'red' : projectedCents > settings.capCents ? 'yellow' : 'green';

    const priorMonths = await Promise.all(
      [1, 2, 3].map(async (monthsAgo) => {
        const w = monthWindowRelative(today, monthsAgo);
        return { label: w.label, spentCents: await computeSpend(settings.accountIds, w.from, w.to) };
      }),
    );

    return {
      ...settings,
      monthLabel: current.label,
      spentCents,
      remainingCents,
      remainingDays,
      remainingPerDayCents,
      projectedCents,
      status,
      priorMonths,
    };
  });
}
