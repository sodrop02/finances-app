import { describe, expect, it } from 'vitest';
import {
  applyCategoryOverride,
  isExcludedFromSpend,
  isInternalTransferName,
  spendContribution,
  sumSpend,
  todayInTZ,
  monthWindow,
  monthWindowRelative,
  canonicalCategory,
  roommatePaymentName,
  summarize,
  appliesIncomeOverride,
  isSpendingRow,
  spendingExclusionReason,
  type SpendRow,
  type SummaryRow,
} from './spendingRules.js';

// Made-up roommate, never a real name — keeps this file safe to commit.
const ROOMMATE = 'Pat Example';

function inc(overrides: Partial<SummaryRow>): SummaryRow {
  return {
    name: 'Mystery Co',
    category: null,
    categoryDetailed: null,
    amount: 500,
    accountType: 'depository',
    reimbursable: false,
    reimbursableShareCents: 0,
    countAsIncome: false,
    ...overrides,
  };
}

function row(overrides: Partial<SpendRow>): SpendRow {
  return {
    name: 'Coffee Shop',
    category: 'FOOD_AND_DRINK',
    amount: 500,
    reimbursable: false,
    reimbursableShareCents: 0,
    ...overrides,
  };
}

describe('applyCategoryOverride', () => {
  it('overrides known-bad merchant categories', () => {
    expect(applyCategoryOverride('Quantum Park', 'ENTERTAINMENT')).toBe('Parking');
    expect(applyCategoryOverride('Colonial', 'OTHER')).toBe('Parking');
    expect(applyCategoryOverride('Hulu Hot Pot & BBQ', 'ENTERTAINMENT')).toBe('Food and drink');
  });

  it('leaves other merchants alone', () => {
    expect(applyCategoryOverride('Chipotle Mexican Grill', 'FOOD_AND_DRINK')).toBe('FOOD_AND_DRINK');
    expect(applyCategoryOverride('Unknown Merchant', null)).toBeNull();
  });
});

describe('isExcludedFromSpend', () => {
  it('excludes rent and its offset regardless of category', () => {
    expect(isExcludedFromSpend({ name: 'Bilt Housing Payment', category: 'RENT_AND_UTILITIES' })).toBe(true);
    // the offset is sometimes miscategorized as INCOME by Plaid — must not matter
    expect(isExcludedFromSpend({ name: 'Payment - Bilt Housing', category: 'INCOME' })).toBe(true);
    expect(isExcludedFromSpend({ name: 'Payment - Bilt Housing', category: 'RENT_AND_UTILITIES' })).toBe(true);
  });

  it('excludes card bill payments', () => {
    expect(isExcludedFromSpend({ name: 'Payment', category: 'LOAN_PAYMENTS' })).toBe(true);
    expect(isExcludedFromSpend({ name: 'Autopay Payment', category: 'LOAN_PAYMENTS' })).toBe(true);
  });

  it('does not exclude a TRANSFER_OUT-categorized round-up — it is real money leaving the account', () => {
    expect(isExcludedFromSpend({ name: 'Hn Roundup St2307', category: 'TRANSFER_OUT' })).toBe(false);
  });

  it('does not exclude ordinary purchases', () => {
    expect(isExcludedFromSpend({ name: '7-Eleven', category: 'FOOD_AND_DRINK' })).toBe(false);
  });

  it('excludes internal savings/checking transfers by shape, not by committed account digits', () => {
    expect(isExcludedFromSpend({ name: 'To Savings • 1234', category: 'TRANSFER_OUT' })).toBe(true);
    expect(isExcludedFromSpend({ name: 'To Checking - 9999', category: 'TRANSFER_OUT' })).toBe(true);
    expect(isExcludedFromSpend({ name: 'From Savings • 1234', category: 'TRANSFER_IN' })).toBe(true);
    expect(isExcludedFromSpend({ name: 'From Checking - 9999', category: 'TRANSFER_IN' })).toBe(true);
  });
});

describe('isInternalTransferName', () => {
  it('matches "To"/"From" + "Savings"/"Checking" + a separator + 4 digits', () => {
    expect(isInternalTransferName('To Savings • 1234')).toBe(true);
    expect(isInternalTransferName('To Savings - 1234')).toBe(true);
    expect(isInternalTransferName('From Checking • 0001')).toBe(true);
  });

  it('is anchored — does not match a merchant name that merely contains the words', () => {
    expect(isInternalTransferName('Savings Account Interest')).toBe(false);
    expect(isInternalTransferName('To Savings • 1234 extra')).toBe(false);
    expect(isInternalTransferName('Zelle To Savings • 1234')).toBe(false);
  });

  it('requires exactly 4 digits', () => {
    expect(isInternalTransferName('To Savings • 123')).toBe(false);
    expect(isInternalTransferName('To Savings • 12345')).toBe(false);
  });

  it('does not match ordinary merchant names', () => {
    expect(isInternalTransferName('7-Eleven')).toBe(false);
  });
});

describe('spendContribution / sumSpend', () => {
  it('counts a plain purchase at full amount', () => {
    expect(spendContribution(row({ amount: 1000 }))).toBe(1000);
  });

  it('nets refunds against purchases', () => {
    const rows = [row({ amount: 1000 }), row({ name: 'Amazon', amount: -300 })];
    expect(sumSpend(rows)).toBe(700);
  });

  it('counts only the "my share" of a reimbursable purchase', () => {
    const r = row({ amount: 10000, reimbursable: true, reimbursableShareCents: 2500 });
    expect(spendContribution(r)).toBe(2500);
    expect(sumSpend([r])).toBe(2500);
  });

  it('defaults a reimbursable purchase to $0 of my spend when no share is set', () => {
    const r = row({ amount: 10000, reimbursable: true, reimbursableShareCents: 0 });
    expect(sumSpend([r])).toBe(0);
  });

  it('ignores a stale/bad reimbursable flag on a refund and subtracts the full amount', () => {
    const refund = row({ name: 'Amazon', amount: -3000, reimbursable: true, reimbursableShareCents: 500 });
    expect(spendContribution(refund)).toBe(-3000);
    expect(sumSpend([row({ amount: 10000 }), refund])).toBe(7000);
  });

  it('drops excluded rows out of the sum entirely, even if flagged reimbursable', () => {
    const rent = row({ name: 'Bilt Housing Payment', amount: 300000, reimbursable: true, reimbursableShareCents: 100000 });
    expect(sumSpend([rent])).toBe(0);
  });

  it('mixes purchases, a refund, and a partially-reimbursed purchase', () => {
    const rows = [
      row({ amount: 2000 }), // purchase
      row({ name: 'Amazon', amount: -500 }), // refund
      row({ name: 'Group dinner', amount: 8000, reimbursable: true, reimbursableShareCents: 2000 }), // my $20 share of $80
      row({ name: 'Payment', category: 'LOAN_PAYMENTS', amount: 50000 }), // excluded
    ];
    expect(sumSpend(rows)).toBe(2000 - 500 + 2000);
  });
});

describe('month boundaries', () => {
  it('computes the current-month window', () => {
    const w = monthWindow(2026, 12);
    expect(w).toMatchObject({ from: '2026-12-01', to: '2026-12-31', daysInMonth: 31, label: 'December 2026' });
  });

  it('handles February and leap years', () => {
    expect(monthWindow(2026, 2).to).toBe('2026-02-28');
    expect(monthWindow(2024, 2).to).toBe('2024-02-29');
  });

  it('walks back whole calendar months, including across a year boundary', () => {
    const today = { year: 2026, month: 1, day: 15 };
    expect(monthWindowRelative(today, 0).label).toBe('January 2026');
    expect(monthWindowRelative(today, 1).label).toBe('December 2025');
    expect(monthWindowRelative(today, 2).label).toBe('November 2025');
  });

  it('todayInTZ returns well-formed date parts', () => {
    const d = todayInTZ('America/New_York');
    expect(d.month).toBeGreaterThanOrEqual(1);
    expect(d.month).toBeLessThanOrEqual(12);
    expect(d.day).toBeGreaterThanOrEqual(1);
    expect(d.day).toBeLessThanOrEqual(31);
  });
});

describe('canonicalCategory', () => {
  it('merges a raw Plaid category and a human override label', () => {
    expect(canonicalCategory('FOOD_AND_DRINK')).toBe('Food and drink');
    expect(canonicalCategory('Food and drink')).toBe('Food and drink');
  });

  it('title-cases a single-word category', () => {
    expect(canonicalCategory('Parking')).toBe('Parking');
    expect(canonicalCategory('GENERAL_MERCHANDISE')).toBe('General merchandise');
  });

  it('falls back to Uncategorized for null', () => {
    expect(canonicalCategory(null)).toBe('Uncategorized');
  });
});

describe('summarize — income', () => {
  it('classifies a payroll deposit (by DIRECT_DEPOSIT_NAMES) as payroll', () => {
    const r = summarize([inc({ name: 'SCIENCE APPLICAT', amount: -200000, category: 'INCOME' })], ROOMMATE);
    expect(r.payroll).toBe(200000);
    expect(r.regularIncome).toBe(200000);
  });

  it('classifies category INCOME (interest, bonuses) separately from payroll', () => {
    const rows = [
      inc({ name: 'Interest earned', amount: -1500, category: 'INCOME', categoryDetailed: 'INCOME_INTEREST_EARNED' }),
      inc({ name: 'Referral Bonus', amount: -10000, category: 'INCOME', categoryDetailed: 'INCOME_CONTRACTOR' }),
    ];
    const r = summarize(rows, ROOMMATE);
    expect(r.interestAndBonuses).toBe(11500);
    expect(r.payroll).toBe(0);
    expect(r.regularIncome).toBe(11500);
  });

  it('puts check deposits (TRANSFER_IN_DEPOSIT) in gifts & one-time, included in total but not regular income', () => {
    const r = summarize(
      [inc({ name: 'Mobile Check Deposit', amount: -50000, category: 'TRANSFER_IN', categoryDetailed: 'TRANSFER_IN_DEPOSIT' })],
      ROOMMATE,
    );
    expect(r.giftsAndOneTime).toBe(50000);
    expect(r.regularIncome).toBe(0);
    expect(r.totalIncome).toBe(50000);
  });

  it('treats Zelle/Venmo received as Paybacks, not income', () => {
    const rows = [
      inc({ name: 'Zelle® Payment from Alex Nguyen', amount: -7000, category: 'TRANSFER_IN' }),
      inc({ name: 'Venmo', amount: -3000, category: 'TRANSFER_IN', categoryDetailed: 'TRANSFER_IN_TRANSFER_IN_FROM_APPS' }),
    ];
    const r = summarize(rows, ROOMMATE);
    expect(r.paybacks).toBe(10000);
    expect(r.regularIncome).toBe(0);
    expect(r.totalIncome).toBe(0);
  });

  it('excludes the roommate\'s payments from Paybacks entirely (handled via net rent)', () => {
    const rows = [inc({ name: roommatePaymentName(ROOMMATE), amount: -160000, category: 'TRANSFER_IN' })];
    const r = summarize(rows, ROOMMATE);
    expect(r.paybacks).toBe(0);
    expect(r.totalIncome).toBe(0);
  });

  it('a manual "count as income" override moves a payback into income', () => {
    const r = summarize(
      [inc({ name: 'Zelle® Payment from Alex Nguyen', amount: -7000, category: 'TRANSFER_IN', countAsIncome: true })],
      ROOMMATE,
    );
    expect(r.paybacks).toBe(0);
    expect(r.interestAndBonuses).toBe(7000);
    expect(r.regularIncome).toBe(7000);
  });

  it('never counts investment/retirement account activity as income', () => {
    const r = summarize(
      [inc({ name: 'Dividend', amount: -5000, category: 'INCOME', accountType: 'investment' })],
      ROOMMATE,
    );
    expect(r.interestAndBonuses).toBe(0);
    expect(r.totalIncome).toBe(0);
  });
});

describe('summarize — spend', () => {
  it('nets card refunds against card purchases', () => {
    const rows = [
      inc({ name: 'Store', amount: 10000, category: 'GENERAL_MERCHANDISE', accountType: 'credit' }),
      inc({ name: 'Store', amount: -3000, category: 'GENERAL_MERCHANDISE', accountType: 'credit' }),
    ];
    const r = summarize(rows, ROOMMATE);
    expect(r.cardSpent).toBe(7000);
    expect(r.totalSpent).toBe(7000);
  });

  it('does not net a bank account inflow against non-card spending (it is income, not a refund)', () => {
    const rows = [
      inc({ name: 'Store', amount: 5000, category: 'GENERAL_MERCHANDISE', accountType: 'depository' }),
      inc({ name: 'Paycheck-like inflow', amount: -200000, category: 'INCOME', accountType: 'depository' }),
    ];
    const r = summarize(rows, ROOMMATE);
    expect(r.nonCardSpending).toBe(5000);
  });

  it('never counts investment/retirement account activity as spend', () => {
    const r = summarize([inc({ name: 'Buy VTSAX', amount: 20000, accountType: 'investment' })], ROOMMATE);
    expect(r.cardSpent).toBe(0);
    expect(r.nonCardSpending).toBe(0);
    expect(r.totalSpent).toBe(0);
  });

  it('a reimbursable card purchase only contributes its "my share" to cardSpent', () => {
    const r = summarize(
      [inc({ name: 'Group dinner', amount: 8000, accountType: 'credit', reimbursable: true, reimbursableShareCents: 2000 })],
      ROOMMATE,
    );
    expect(r.cardSpent).toBe(2000);
  });

  it('keeps excluding BILT CARD withdrawals and the Payment - Bilt Housing credit', () => {
    const rows = [
      inc({ name: 'BILT CARD', amount: 316000, category: 'RENT_AND_UTILITIES', accountType: 'depository' }),
      inc({ name: 'Payment - Bilt Housing', amount: -316000, category: 'INCOME', accountType: 'credit' }),
    ];
    const r = summarize(rows, ROOMMATE);
    expect(r.nonCardSpending).toBe(0);
    expect(r.cardSpent).toBe(0);
    expect(r.totalSpent).toBe(0);
  });

  it('computes net rent as the charge minus the roommate\'s payments, and nothing else', () => {
    const rows = [
      inc({ name: 'Bilt Housing Payment', amount: 315000, category: 'RENT_AND_UTILITIES', accountType: 'credit' }),
      inc({ name: roommatePaymentName(ROOMMATE), amount: -160000, category: 'TRANSFER_IN', accountType: 'depository' }),
    ];
    const r = summarize(rows, ROOMMATE);
    expect(r.netRent).toBe(155000);
    expect(r.totalSpent).toBe(155000);
    expect(r.cardSpent).toBe(0);
  });

  it('with no roommate configured, net rent is the full charge', () => {
    const r = summarize(
      [inc({ name: 'Bilt Housing Payment', amount: 315000, category: 'RENT_AND_UTILITIES', accountType: 'credit' })],
      undefined,
    );
    expect(r.netRent).toBe(315000);
  });

  it('merges a raw category and its override label in byCategory, and includes net rent as Rent and utilities', () => {
    const rows = [
      inc({ name: 'Quantum Park', amount: 2000, category: 'Parking', accountType: 'credit' }),
      inc({ name: 'Some Garage', amount: 1500, category: 'PARKING', accountType: 'credit' }),
      inc({ name: 'Bilt Housing Payment', amount: 315000, category: 'RENT_AND_UTILITIES', accountType: 'credit' }),
      inc({ name: roommatePaymentName(ROOMMATE), amount: -160000, category: 'TRANSFER_IN', accountType: 'depository' }),
    ];
    const r = summarize(rows, ROOMMATE);
    const parking = r.byCategory.find((c) => c.category === 'Parking');
    const rent = r.byCategory.find((c) => c.category === 'Rent and utilities');
    expect(parking?.amount).toBe(3500);
    expect(rent?.amount).toBe(155000);
  });
});

describe('summarize — account-filtered scoping (netRoommateAgainstRent)', () => {
  it('nets the roommate payment against rent by default (unfiltered)', () => {
    const rows = [
      inc({ name: 'Bilt Housing Payment', amount: 315000, category: 'RENT_AND_UTILITIES', accountType: 'credit' }),
      inc({ name: roommatePaymentName(ROOMMATE), amount: -160000, category: 'TRANSFER_IN', accountType: 'depository' }),
    ];
    const r = summarize(rows, ROOMMATE);
    expect(r.netRent).toBe(155000);
  });

  it('shows the rent charge in full when scoped to one account, instead of going negative', () => {
    // Scoped to the card that pays rent — the roommate's Zelle payment lands
    // on a different (bank) account, so it isn't even in this row set, but
    // the bug this guards is the same either way: netting against a total
    // that doesn't contain the other side of the wash should never happen.
    const rows = [
      inc({ name: 'Bilt Housing Payment', amount: 315000, category: 'RENT_AND_UTILITIES', accountType: 'credit' }),
    ];
    const r = summarize(rows, ROOMMATE, { netRoommateAgainstRent: false });
    expect(r.netRent).toBe(315000);
    expect(r.totalSpent).toBe(315000);
  });

  it('never lets a roommate payment make a filtered total negative, even if both rows are present', () => {
    const rows = [
      inc({ name: 'Non-card spend', amount: 5000, category: 'GENERAL_MERCHANDISE', accountType: 'depository' }),
      inc({ name: roommatePaymentName(ROOMMATE), amount: -160000, category: 'TRANSFER_IN', accountType: 'depository' }),
    ];
    const r = summarize(rows, ROOMMATE, { netRoommateAgainstRent: false });
    expect(r.netRent).toBe(0);
    expect(r.totalSpent).toBe(5000);
    expect(r.totalSpent).toBeGreaterThanOrEqual(0);
  });
});

describe('appliesIncomeOverride', () => {
  it('applies to an ordinary Zelle/Venmo payback', () => {
    expect(
      appliesIncomeOverride({ name: 'Zelle® Payment from Alex Nguyen', amount: -7000, accountType: 'depository' }, ROOMMATE),
    ).toBe(true);
  });

  it('does not apply to a purchase (outflow)', () => {
    expect(appliesIncomeOverride({ name: 'Store', amount: 5000, accountType: 'depository' }, ROOMMATE)).toBe(false);
  });

  it('does not apply to the roommate\'s own rent-sharing payment', () => {
    expect(
      appliesIncomeOverride({ name: roommatePaymentName(ROOMMATE), amount: -160000, accountType: 'depository' }, ROOMMATE),
    ).toBe(false);
  });

  it('does not apply to a card refund', () => {
    expect(appliesIncomeOverride({ name: 'Store', amount: -3000, accountType: 'credit' }, ROOMMATE)).toBe(false);
  });

  it('does not apply to a card bill payment', () => {
    expect(appliesIncomeOverride({ name: 'BILT CARD', amount: -316000, accountType: 'credit' }, ROOMMATE)).toBe(false);
  });

  it('does not apply to an internal savings/checking transfer', () => {
    expect(appliesIncomeOverride({ name: 'From Savings • 1234', amount: -5000, accountType: 'depository' }, ROOMMATE)).toBe(
      false,
    );
  });

  it('does not apply to investment/retirement account activity', () => {
    expect(appliesIncomeOverride({ name: 'Dividend', amount: -5000, accountType: 'investment' }, ROOMMATE)).toBe(false);
  });

  it('does not apply to the rent charge itself', () => {
    expect(
      appliesIncomeOverride({ name: 'Bilt Housing Payment', amount: -315000, accountType: 'credit' }, ROOMMATE),
    ).toBe(false);
  });
});

describe('isSpendingRow — "Spending by amount" chart/list', () => {
  it('counts a rent charge plus the card payment that pays it off exactly once (the charge, not the payment)', () => {
    const rentCharge = inc({ name: 'Bilt Housing Payment', amount: 315000, accountType: 'credit' });
    const cardPayment = inc({ name: 'BILT CARD', amount: 316000, accountType: 'depository' });
    const rows = [rentCharge, cardPayment];
    const spendingCount = rows.filter((r) => isSpendingRow(r, ROOMMATE)).length;
    expect(spendingCount).toBe(1);
    expect(isSpendingRow(rentCharge, ROOMMATE)).toBe(true);
    expect(isSpendingRow(cardPayment, ROOMMATE)).toBe(false);
    expect(spendingExclusionReason(cardPayment, ROOMMATE)).toBe('Card payment');
  });

  it('never counts an internal transfer between the user\'s own accounts', () => {
    const toSavings = inc({ name: 'To Savings • 1234', amount: 20000, accountType: 'depository' });
    const fromChecking = inc({ name: 'From Checking - 5678', amount: 9900, accountType: 'depository' });
    const rows = [toSavings, fromChecking];
    expect(rows.filter((r) => isSpendingRow(r, ROOMMATE)).length).toBe(0);
    expect(spendingExclusionReason(toSavings, ROOMMATE)).toBe('Transfer between your accounts');
  });

  it('counts an ordinary purchase', () => {
    expect(isSpendingRow(inc({ name: 'Coffee Shop', amount: 500 }), ROOMMATE)).toBe(true);
  });

  it('never counts an inflow (amount <= 0), with no exclusion reason surfaced', () => {
    expect(isSpendingRow(inc({ name: 'Store', amount: -3000, accountType: 'credit' }), ROOMMATE)).toBe(false);
  });

  it('never counts investment-account activity', () => {
    expect(isSpendingRow(inc({ name: 'Buy VTSAX', amount: 20000, accountType: 'investment' }), ROOMMATE)).toBe(false);
  });
});

describe('summarize — totals', () => {
  it('computes regularIncomeMinusSpent from regular income and total spend only (gifts/net-rent-netting excluded from the "regular" half as applicable)', () => {
    const rows = [
      inc({ name: 'SCIENCE APPLICAT', amount: -200000, category: 'INCOME' }),
      inc({ name: 'Store', amount: 50000, category: 'GENERAL_MERCHANDISE', accountType: 'credit' }),
    ];
    const r = summarize(rows, ROOMMATE);
    expect(r.regularIncome).toBe(200000);
    expect(r.totalSpent).toBe(50000);
    expect(r.regularIncomeMinusSpent).toBe(150000);
  });
});
