import test from 'node:test';
import assert from 'node:assert/strict';
import {
  allocatePayment,
  installmentBalances,
  moneyCents,
  settlementTotals,
} from '../../src/services/finance-ledger.js';

const rows = [
  {
    id: 'emi-1',
    principal_due: '900.00',
    interest_due: '100.00',
    principal_paid: '0',
    interest_paid: '0',
    interest_waived: '0',
  },
  {
    id: 'emi-2',
    principal_due: '900.00',
    interest_due: '100.00',
    principal_paid: '0',
    interest_paid: '0',
    interest_waived: '0',
  },
];

test('partial and advance payments allocate interest first without changing the schedule', () => {
  const first = allocatePayment(rows, moneyCents('250.00'));
  assert.deepEqual(first.allocations, [
    { installment_id: 'emi-1', principal_amount: 150, interest_amount: 100 },
  ]);
  const after = [{ ...rows[0], principal_paid: 150, interest_paid: 100 }, rows[1]];
  const advance = allocatePayment(after, moneyCents('1250.00'));
  assert.deepEqual(advance.allocations, [
    { installment_id: 'emi-1', principal_amount: 750, interest_amount: 0 },
    { installment_id: 'emi-2', principal_amount: 400, interest_amount: 100 },
  ]);
  assert.equal(advance.unapplied_cents, 0);
  assert.equal(allocatePayment(after, moneyCents('1750.01')).unapplied_cents, 1);
  assert.equal(rows[0].principal_due, '900.00');
});

test('settlement requires all principal and limits interest and late-fee waivers', () => {
  const paid = [{ ...rows[0], principal_paid: 900, interest_paid: 100 }, rows[1]];
  assert.deepEqual(settlementTotals(paid, 5000, 2000, 1000), {
    principal_cents: 90000,
    interest_cents: 10000,
    cash_cents: 96000,
  });
  assert.throws(() => settlementTotals(paid, 10001, 0, 0));
  assert.throws(() => settlementTotals(paid, 0, 1000, 1001));
  assert.deepEqual(
    installmentBalances(paid).map((row) => row.principal_left),
    [0, 90000],
  );
});

test('money accepts exact paise and rejects fractional paise', () => {
  assert.equal(moneyCents('12.34'), 1234);
  assert.throws(() => moneyCents('12.345'));
  assert.throws(() => moneyCents('not-a-number'));
});
