import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildFlatInterestSchedule,
  encryptFinanceData,
  decryptFinanceData,
} from '../../src/services/finance.js';

test('flat interest EMI schedule preserves every rupee and clamps month ends', () => {
  const schedule = buildFlatInterestSchedule(
    1_200_000,
    { months: 12, annual_rate: 12, down_payment_pct: 20 },
    '2027-01-31',
  );
  assert.equal(schedule.down_payment, 240_000);
  assert.equal(schedule.principal, 960_000);
  assert.equal(schedule.total_interest, 115_200);
  assert.equal(schedule.total_due, 1_075_200);
  assert.equal(schedule.installments.length, 12);
  assert.equal(schedule.installments[0].amount_due, 89_600);
  assert.equal(schedule.installments[1].due_date, '2027-02-28');
  assert.equal(schedule.installments[2].due_date, '2027-03-31');
  assert.equal(
    schedule.installments.reduce((sum, row) => sum + Math.round(row.amount_due * 100), 0),
    Math.round(schedule.total_due * 100),
  );
});

test('finance identity details are encrypted and authenticated', () => {
  const source = { pan: 'ABCDE1234F', aadhaar: '123456789012', bank_account: '1234567890' };
  const encrypted = encryptFinanceData(source);
  assert.equal(encrypted.includes(source.aadhaar), false);
  assert.deepEqual(decryptFinanceData(encrypted), source);
  const damaged = encrypted.slice(0, -2) + 'xx';
  assert.throws(() => decryptFinanceData(damaged));
});

test('zero interest and uneven cents still produce an exact schedule', () => {
  const schedule = buildFlatInterestSchedule(
    1000.01,
    { months: 3, annual_rate: 0, down_payment_pct: 10 },
    '2028-01-31',
  );
  assert.equal(schedule.total_interest, 0);
  assert.equal(schedule.installments[1].due_date, '2028-02-29');
  assert.equal(
    schedule.installments.reduce((sum, row) => sum + Math.round(row.principal_due * 100), 0),
    Math.round(schedule.principal * 100),
  );
});
