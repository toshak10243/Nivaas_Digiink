import test from 'node:test';
import assert from 'node:assert/strict';
import { payrollCsv } from '../../../client/src/lib/payroll-export.js';

test('payroll CSV exports base salary and attendance without formulas or deductions', () => {
  const csv = payrollCsv({ month:'2026-12',rows:[{
    id:'staff-1',name:'=SUM(1,2)',role:'staff',department:'Accounts, Jaipur',joining_date:'2025-01-01',active:true,
    current_monthly_salary:30000,present_days:18,absent_days:1,half_days:1,leave_days:2,recorded_days:22,
  }] });
  assert.match(csv,/"'=SUM\(1,2\)"/);
  assert.match(csv,/"Accounts, Jaipur"/);
  assert.match(csv,/"30000\.00"/);
  assert.match(csv,/"18","1","1","2","22"/);
  assert.doesNotMatch(csv,/net pay|deduction/i);
});
