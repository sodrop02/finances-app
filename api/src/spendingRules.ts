// Merchant-name rules for the monthly spending cap, and for cleaning up
// Plaid's category guesses. Keyed on the transaction `name` field (not
// category) because Plaid's category is sometimes wrong for the exact rows
// these rules care about — see isExcludedFromSpend below.

// Plaid categorizes these merchants oddly (e.g. a parking garage as
// ENTERTAINMENT). Applied once at sync time in upsertTransaction, so it
// re-applies on every re-sync of a row and needs no separate backfill logic
// going forward.
export const CATEGORY_OVERRIDES: Record<string, string> = {
  'Quantum Park': 'Parking',
  Colonial: 'Parking',
  'Hulu Hot Pot & BBQ': 'Food and drink',
};

export function applyCategoryOverride(name: string, category: string | null): string | null {
  return CATEGORY_OVERRIDES[name] ?? category;
}

// Name of the rent charge. The spending cap (sumSpend/isExcludedFromSpend
// below) keeps excluding it outright, via EXCLUDED_NAMES, unchanged. The
// dashboard summary (summarize, further down) instead gives it its own "net
// rent" treatment — checked before EXCLUDED_NAMES in that function's loop,
// so the two features see this name differently without either affecting
// the other's logic.
export const RENT_CHARGE_NAME = 'Bilt Housing Payment';

// Rows that aren't real spending or income: rent (and its paired offset,
// which Plaid sometimes mislabels as INCOME — so this matches on name, not
// category), and credit card bill payments.
//
// Deliberately NOT excluding by Plaid's TRANSFER_IN/TRANSFER_OUT category:
// the only two TRANSFER_OUT rows seen in practice are a round-up-to-savings
// debit (real money leaving the account, not a wash) and a parking charge
// Plaid mis-bucketed (fixed by CATEGORY_OVERRIDES instead). There's no
// observed case of a genuine two-sided self-transfer to calibrate a
// category-based rule against, so one isn't guessed at here — add specific
// merchant names below if a real one shows up.
// Paying a tracked credit card's bill from a tracked bank account, and the
// matching receiving leg on the card itself. Without these, a bill payment
// double-counts as spend: once as the lump sum leaving the bank account,
// and again as the card's own itemized purchases it paid for.
const CARD_PAYMENT_NAMES = new Set([
  'Payment - Bilt Housing',
  'Payment',
  'Autopay Payment',
  'BILT CARD', // SoFi -> Bilt card
  'WF Credit Card', // SoFi -> Wells Fargo card
  'CAPITAL ONE', // SoFi -> Capital One card
  'AUTOMATIC PAYMENT - THANK YOU', // Wells Fargo card's side of the above
  'CAPITAL ONE AUTOPAY PYMT', // Capital One card's side of the above
]);

// Moving money to a named savings vault/brokerage that doesn't match the
// generic "To/From Savings/Checking" shape below (isInternalTransferName).
const OTHER_TRANSFER_NAMES = new Set([
  'To Emergency Fund Vault',
  'FID BKG SVC LLC', // SoFi -> Fidelity
]);

export const EXCLUDED_NAMES = new Set([RENT_CHARGE_NAME, ...CARD_PAYMENT_NAMES, ...OTHER_TRANSFER_NAMES]);

// Moving money between two of the user's own tracked savings/checking
// accounts — not spend (and, on the receiving side, not income either).
// Matched by shape rather than the account's own digits, which aren't
// committed here: "To"/"From", then "Savings"/"Checking", then "•" or "-",
// then any 4 digits — e.g. "To Savings • 1234" or "From Checking - 5678".
const INTERNAL_TRANSFER_PATTERN = /^(?:To|From) (?:Savings|Checking) [•-] \d{4}$/;

export function isInternalTransferName(name: string): boolean {
  return INTERNAL_TRANSFER_PATTERN.test(name);
}

export function isExcludedFromSpend(txn: { name: string; category?: string | null }): boolean {
  return EXCLUDED_NAMES.has(txn.name) || isInternalTransferName(txn.name);
}

// Recurring payroll deposits, by exact name — add more as they show up.
// Everything else that's a real inflow (not in EXCLUDED_NAMES above) is
// "other income": refunds, Zelle/Venmo received, bonuses, interest, etc.
export const DIRECT_DEPOSIT_NAMES = new Set(['SCIENCE APPLICAT']);

export interface SpendRow {
  name: string;
  category: string | null;
  amount: number;
  reimbursable: boolean;
  reimbursableShareCents: number;
}

/** A transaction's contribution to "spend": its own amount, unless it's been
 * marked reimbursable, in which case only the "my share" amount counts.
 * A refund (amount <= 0) can never be reimbursable — only a purchase can —
 * so a stale or bad `reimbursable` flag on one is ignored and the full
 * refund is subtracted, here and in the spending cap. */
export function spendContribution(txn: SpendRow): number {
  if (txn.amount <= 0) return txn.amount;
  return txn.reimbursable ? txn.reimbursableShareCents : txn.amount;
}

/** Total spend over a set of rows: purchases minus refunds minus the
 * reimbursed portion of reimbursable rows, with rent/card-payment/transfer
 * rows excluded entirely. */
export function sumSpend(rows: SpendRow[]): number {
  return rows.reduce((sum, r) => (isExcludedFromSpend(r) ? sum : sum + spendContribution(r)), 0);
}

// ---- Dashboard income/spend breakdown ----
//
// Separate from the spending-cap logic above (sumSpend/isExcludedFromSpend),
// which is untouched. This section backs the richer Dashboard summary:
// income split into payroll/interest&bonuses/gifts/paybacks, spend split
// into card purchases (net of refunds)/non-card spending/net rent.

/** The roommate's Zelle sender name, exactly as Plaid renders it. Built from
 * ROOMMATE_NAME so the actual name never appears as a literal in this file. */
export function roommatePaymentName(roommateName: string): string {
  return `Zelle® Payment from ${roommateName}`;
}

function isRoommatePayment(name: string, roommateName: string | undefined): boolean {
  return roommateName !== undefined && name === roommatePaymentName(roommateName);
}

/** Why a row doesn't count as real spending (for the "Transactions by
 * amount" chart/list and, below, summarize()'s purchase branch) — null if it
 * does count. Rent counts despite being in EXCLUDED_NAMES: the spending cap
 * excludes it outright (see isExcludedFromSpend), but the dashboard and this
 * chart both treat it as real spend. Only meaningful for amount > 0 rows;
 * callers check that separately (isSpendingRow below) since an inflow was
 * never "spending" in the first place and isn't worth labeling as excluded
 * spend. */
export function spendingExclusionReason(
  row: { name: string; accountType: string },
  roommateName: string | undefined,
): string | null {
  if (row.name === RENT_CHARGE_NAME) return null;
  if (row.accountType === 'investment') return 'Investment account';
  if (CARD_PAYMENT_NAMES.has(row.name)) return 'Card payment';
  if (OTHER_TRANSFER_NAMES.has(row.name) || isInternalTransferName(row.name)) {
    return 'Transfer between your accounts';
  }
  if (isRoommatePayment(row.name, roommateName)) return 'Payment to your roommate';
  return null;
}

/** Whether a row counts as real spending — a purchase (amount > 0) with no
 * spendingExclusionReason. Shared by the "Transactions by amount" chart/list
 * and summarize()'s purchase branch below, so both always agree. */
export function isSpendingRow(
  row: { name: string; amount: number; accountType: string },
  roommateName: string | undefined,
): boolean {
  return row.amount > 0 && spendingExclusionReason(row, roommateName) === null;
}

/** Whether the "count as income" override has any effect on a row — used by
 * the API so the frontend doesn't have to duplicate these rules just to
 * decide whether to show the checkbox. True only for the rows that actually
 * reach the income-classification branch in summarize() below: a non-credit,
 * non-investment inflow that isn't the rent charge, a roommate payment, or
 * an excluded/internal-transfer name. */
export function appliesIncomeOverride(
  row: { name: string; amount: number; accountType: string },
  roommateName: string | undefined,
): boolean {
  return (
    row.amount < 0 &&
    row.accountType !== 'investment' &&
    row.accountType !== 'credit' &&
    row.name !== RENT_CHARGE_NAME &&
    !isRoommatePayment(row.name, roommateName) &&
    !EXCLUDED_NAMES.has(row.name) &&
    !isInternalTransferName(row.name)
  );
}

/** Plaid's raw category ("FOOD_AND_DRINK") and a CATEGORY_OVERRIDES label
 * ("Food and drink") for the same real category must group together —
 * normalize both to the same Title Case string. */
export function canonicalCategory(raw: string | null): string {
  if (!raw) return 'Uncategorized';
  const words = raw
    .replace(/[^a-zA-Z]+/g, ' ')
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return 'Uncategorized';
  return words.map((w, i) => (i === 0 ? w[0].toUpperCase() + w.slice(1) : w)).join(' ');
}

export interface SummaryRow {
  name: string;
  category: string | null;
  categoryDetailed: string | null;
  amount: number;
  accountType: string;
  reimbursable: boolean;
  reimbursableShareCents: number;
  countAsIncome: boolean;
}

export interface SummaryResult {
  payroll: number;
  interestAndBonuses: number;
  giftsAndOneTime: number;
  paybacks: number;
  regularIncome: number; // payroll + interestAndBonuses
  totalIncome: number; // regularIncome + giftsAndOneTime
  cardSpent: number; // card purchases net of card refunds, rent and excluded names carved out
  nonCardSpending: number;
  netRent: number; // rent charged minus the roommate's payments received, in the same window
  totalSpent: number; // cardSpent + nonCardSpending + netRent
  regularIncomeMinusSpent: number;
  byCategory: { category: string; amount: number }[];
}

/**
 * The full income/spend breakdown for a window's worth of transactions
 * (already filtered to the desired date range, accounts, etc.) — see the
 * module comment above for what each field means.
 *
 * Per row, in order: investment-account activity is dropped entirely; the
 * rent charge is tallied separately (rentCharged) and dropped from spend;
 * a roommate payment is tallied separately (roommatePaid) and never counts
 * as spend or income; anything else in EXCLUDED_NAMES or matching
 * isInternalTransferName is dropped. Of what's left: a purchase
 * (amount > 0) becomes cardSpent or nonCardSpending depending on the
 * account; a credit-account refund (amount < 0) nets against cardSpent;
 * any other inflow is classified, in order, as a manual "count as income"
 * override -> payroll (DIRECT_DEPOSIT_NAMES) -> a check deposit
 * (TRANSFER_IN_DEPOSIT) -> Plaid's own INCOME category -> a default of
 * "paybacks". netRent is rentCharged minus roommatePaid, unless
 * `netRoommateAgainstRent` is false (set when the result is scoped to one
 * account/bank — the rent charge and the roommate's payment usually land on
 * different accounts, so subtracting one from a total that may not contain
 * the other can swing it negative for no real reason).
 */
export function summarize(
  rows: SummaryRow[],
  roommateName: string | undefined,
  options: { netRoommateAgainstRent?: boolean } = {},
): SummaryResult {
  const netRoommateAgainstRent = options.netRoommateAgainstRent ?? true;
  let payroll = 0;
  let interestAndBonuses = 0;
  let giftsAndOneTime = 0;
  let paybacks = 0;
  let cardSpent = 0;
  let nonCardSpending = 0;
  let rentCharged = 0;
  let roommatePaid = 0;
  const categoryTotals = new Map<string, number>();

  const addCategory = (category: string | null, amount: number) => {
    const key = canonicalCategory(category);
    categoryTotals.set(key, (categoryTotals.get(key) ?? 0) + amount);
  };

  for (const row of rows) {
    if (row.accountType === 'investment') continue; // retirement/investment activity never counts

    if (row.name === RENT_CHARGE_NAME) {
      rentCharged += row.amount;
      continue;
    }
    if (isRoommatePayment(row.name, roommateName)) {
      if (row.amount < 0) roommatePaid += -row.amount;
      continue; // his contribution nets against rent — never Paybacks, never spend
    }
    if (EXCLUDED_NAMES.has(row.name) || isInternalTransferName(row.name)) continue;

    if (isSpendingRow(row, roommateName)) {
      const contribution = spendContribution(row);
      if (row.accountType === 'credit') cardSpent += contribution;
      else nonCardSpending += contribution;
      addCategory(row.category, contribution);
      continue;
    }

    // inflow (row.amount < 0)
    if (row.accountType === 'credit') {
      // a refund on a tracked card — nets against that card's purchases
      const contribution = spendContribution(row);
      cardSpent += contribution;
      addCategory(row.category, contribution);
      continue;
    }

    const inflow = -row.amount;
    if (row.countAsIncome) interestAndBonuses += inflow;
    else if (DIRECT_DEPOSIT_NAMES.has(row.name)) payroll += inflow;
    else if (row.categoryDetailed === 'TRANSFER_IN_DEPOSIT') giftsAndOneTime += inflow;
    else if (row.category === 'INCOME') interestAndBonuses += inflow;
    else paybacks += inflow;
  }

  const netRent = netRoommateAgainstRent ? rentCharged - roommatePaid : rentCharged;
  if (netRent !== 0) addCategory('RENT_AND_UTILITIES', netRent);

  const regularIncome = payroll + interestAndBonuses;
  const totalIncome = regularIncome + giftsAndOneTime;
  const totalSpent = cardSpent + nonCardSpending + netRent;

  const byCategory = [...categoryTotals.entries()]
    .map(([category, amount]) => ({ category, amount }))
    .sort((a, b) => b.amount - a.amount);

  return {
    payroll,
    interestAndBonuses,
    giftsAndOneTime,
    paybacks,
    regularIncome,
    totalIncome,
    cardSpent,
    nonCardSpending,
    netRent,
    totalSpent,
    regularIncomeMinusSpent: regularIncome - totalSpent,
    byCategory,
  };
}

export interface DateParts {
  year: number;
  month: number; // 1-12
  day: number;
}

/** Today's date in an IANA time zone, independent of the server's own TZ. */
export function todayInTZ(timeZone: string): DateParts {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return { year: get('year'), month: get('month'), day: get('day') };
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

export interface MonthWindow {
  /** ISO date, inclusive */
  from: string;
  /** ISO date, inclusive */
  to: string;
  daysInMonth: number;
  label: string;
}

/** The calendar-month window for `year`/`month` (1-12). */
export function monthWindow(year: number, month: number): MonthWindow {
  const daysInMonth = new Date(year, month, 0).getDate(); // day 0 of next month = last day of this one
  const label = new Date(year, month - 1, 1).toLocaleString('en-US', { month: 'long', year: 'numeric' });
  return {
    from: `${year}-${pad(month)}-01`,
    to: `${year}-${pad(month)}-${pad(daysInMonth)}`,
    daysInMonth,
    label,
  };
}

/** `monthsAgo` calendar months before `today` (0 = the current month). */
export function monthWindowRelative(today: DateParts, monthsAgo: number): MonthWindow {
  const d = new Date(today.year, today.month - 1 - monthsAgo, 1);
  return monthWindow(d.getFullYear(), d.getMonth() + 1);
}
