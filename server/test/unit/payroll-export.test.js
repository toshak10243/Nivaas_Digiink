import test from 'node:test';
import assert from 'node:assert/strict';
import { payrollCsv } from '../../../client/src/lib/payroll-export.js';
import { calculatePayroll } from '../../../shared/payroll.js';

test('calendar payroll deducts absences, half days, unpaid leave and pre-join days', () => {
  const row = calculatePayroll(
    {
      joining_date: '2026-04-06',
      current_monthly_salary: 30000,
      absent_days: 1,
      half_days: 1,
      leave_days: 2,
      unpaid_leave_days: 1,
      pf_deduction: 1800,
      esi_deduction: 0,
      professional_tax_deduction: 200,
      tds_deduction: 1000,
      other_deduction: 0,
    },
    '2026-04',
  );
  assert.equal(row.days_in_month, 30);
  assert.equal(row.pre_join_days, 5);
  assert.equal(row.unpaid_days, 7.5);
  assert.equal(row.attendance_deduction, 7500);
  assert.equal(row.gross_pay, 22500);
  assert.equal(row.manual_deductions, 3000);
  assert.equal(row.net_pay, 19500);
  assert.equal(row.payroll_review_required, false);
});

test('payroll CSV exports calculated pay and protects formula-like values', () => {
  const csv = payrollCsv({
    month: '2026-12',
    rows: [
      {
        id: 'staff-1',
        name: '=SUM(1,2)',
        role: 'staff',
        department: 'Accounts, Jaipur',
        joining_date: '2025-01-01',
        active: true,
        current_monthly_salary: 30000,
        days_in_month: 31,
        pre_join_days: 0,
        present_days: 18,
        absent_days: 1,
        half_days: 1,
        leave_days: 2,
        unpaid_leave_days: 0,
        recorded_days: 22,
        unpaid_days: 1.5,
        attendance_deduction: 1451.61,
        gross_pay: 28548.39,
        pf_deduction: 1800,
        esi_deduction: 0,
        professional_tax_deduction: 200,
        tds_deduction: 1000,
        other_deduction: 0,
        deduction_note: '',
        manual_deductions: 3000,
        total_deductions: 4451.61,
        net_pay: 25548.39,
      },
    ],
  });
  assert.match(csv, /"'=SUM\(1,2\)"/);
  assert.match(csv, /"Accounts, Jaipur"/);
  assert.match(csv, /"30000\.00"/);
  assert.match(csv, /Net pay \(INR\)/);
  assert.match(csv, /"25548\.39"/);
  assert.match(csv, /"18","1","1","2","0","22"/);
});
