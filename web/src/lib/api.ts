export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: 'include',
    ...init,
    // only send a JSON content-type when there's actually a body — Fastify
    // rejects an empty body when content-type is application/json
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    let message = res.statusText;
    try {
      const body = await res.json();
      message = body.error ?? message;
    } catch {
      /* ignore */
    }
    throw new ApiError(res.status, message);
  }
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

export const api = {
  get: <T>(path: string) => request<T>(path),
  post: <T>(path: string, body?: unknown) =>
    request<T>(path, { method: 'POST', body: body ? JSON.stringify(body) : undefined }),
  patch: <T>(path: string, body?: unknown) =>
    request<T>(path, { method: 'PATCH', body: body ? JSON.stringify(body) : undefined }),
  put: <T>(path: string, body?: unknown) =>
    request<T>(path, { method: 'PUT', body: body ? JSON.stringify(body) : undefined }),
  del: <T>(path: string) => request<T>(path, { method: 'DELETE' }),
};

// ---- shared types ----
export interface Account {
  id: string;
  itemId: string;
  name: string;
  officialName: string | null;
  mask: string | null;
  type: string;
  subtype: string | null;
  currentBalance: number | null;
  availableBalance: number | null;
  isoCurrencyCode: string | null;
  item: { id: string; institution: string | null };
}

export interface Transaction {
  id: string;
  amount: number;
  isoCurrencyCode: string | null;
  date: string;
  name: string;
  merchantName: string | null;
  category: string | null;
  pending: boolean;
  reimbursable: boolean;
  reimbursableShareCents: number;
  countAsIncome: boolean;
  // Whether each toggle has any effect on this row — computed server-side by
  // spendingRules so the frontend doesn't duplicate those rules.
  canCountAsIncome: boolean;
  canBeReimbursable: boolean;
  // Whether this row counts as real spending (matches the "Spending by
  // amount" chart); notCountedReason explains why not, e.g. "Card payment".
  countsAsSpending: boolean;
  notCountedReason: string | null;
  account: { name: string; mask: string | null };
}

export interface SpendingCapSettings {
  capCents: number;
  accountIds: string[];
}

export interface SpendingCap extends SpendingCapSettings {
  monthLabel: string;
  spentCents: number;
  remainingCents: number;
  remainingDays: number;
  remainingPerDayCents: number;
  projectedCents: number;
  status: 'green' | 'yellow' | 'red';
  priorMonths: { label: string; spentCents: number }[];
}

export interface AmountBucket {
  label: string;
  min: number;
  max: number | null;
  count: number;
  total: number;
}

export interface Summary {
  payroll: number;
  interestAndBonuses: number;
  giftsAndOneTime: number;
  paybacks: number;
  regularIncome: number;
  totalIncome: number;
  cardSpent: number;
  nonCardSpending: number;
  netRent: number;
  totalSpent: number;
  regularIncomeMinusSpent: number;
  byCategory: { category: string; amount: number }[];
}

export interface ManualAccount {
  id: string;
  name: string;
  type: string;
  balanceCents: number;
  isLiability: boolean;
  updatedAt: string;
  createdAt: string;
}

export interface SyncResult {
  results: Record<string, unknown>;
  // Institution names (or a fallback label) for banks whose balance refresh
  // failed during this sync — transactions still synced normally.
  balanceErrors: string[];
}

export interface PlaidItem {
  id: string;
  institution: string | null;
  status: string;
  createdAt: string;
  _count: { accounts: number; transactions: number };
}

// Transaction dates are calendar dates (stored as UTC midnight), not points in
// time — format in UTC so e.g. Sept 1 never rolls back to Aug 31 in timezones
// behind UTC (new Date(value).toLocaleDateString() would apply the viewer's
// local timezone and shift it).
const UTC_DATE_FORMAT = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC' });
export function formatDate(value: string | Date): string {
  return UTC_DATE_FORMAT.format(new Date(value));
}

// minor units (cents) -> display string
export function money(minor: number | null | undefined, currency = 'USD'): string {
  const value = (minor ?? 0) / 100;
  return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(value);
}

// minor units (cents) -> compact display string, e.g. "$12.3K" — for tight labels
export function compactMoney(minor: number | null | undefined, currency = 'USD'): string {
  const value = (minor ?? 0) / 100;
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency,
    notation: 'compact',
    maximumFractionDigits: 1,
  }).format(value);
}
