export const PAYROLL_DEDUCTION_KEYS = ['pf', 'esi', 'professional_tax', 'tds', 'other'];

// Round at the boundary so every amount in the report has paise precision.
const cents = (value) => Math.round(Number(value || 0) * 100);
const rupees = (value) => value / 100;

export function calculatePayroll(row, month) {
  // Calendar-day policy: only recorded unpaid time and days before joining reduce base pay.
  const [year, calendarMonth] = month.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(year, calendarMonth, 0)).getUTCDate();
  const monthStart = `${month}-01`;
  const joiningDate = String(row.joining_date || monthStart).slice(0, 10);
  const preJoinDays =
    joiningDate <= monthStart
      ? 0
      : joiningDate.startsWith(month)
        ? Number(joiningDate.slice(8, 10)) - 1
        : daysInMonth;
  const unpaidDays =
    preJoinDays +
    Number(row.absent_days || 0) +
    Number(row.half_days || 0) / 2 +
    Number(row.unpaid_leave_days || 0);
  const monthlySalaryCents = cents(row.current_monthly_salary);
  const attendanceDeductionCents = Math.min(
    monthlySalaryCents,
    Math.round((monthlySalaryCents * Math.min(daysInMonth, unpaidDays)) / daysInMonth),
  );
  const grossCents = monthlySalaryCents - attendanceDeductionCents;
  const deductions = Object.fromEntries(
    PAYROLL_DEDUCTION_KEYS.map((key) => [key, rupees(cents(row[`${key}_deduction`]))]),
  );
  const manualDeductionCents = PAYROLL_DEDUCTION_KEYS.reduce(
    (sum, key) => sum + cents(deductions[key]),
    0,
  );
  return {
    ...row,
    days_in_month: daysInMonth,
    pre_join_days: preJoinDays,
    unpaid_days: unpaidDays,
    attendance_deduction: rupees(attendanceDeductionCents),
    gross_pay: rupees(grossCents),
    ...Object.fromEntries(
      PAYROLL_DEDUCTION_KEYS.map((key) => [`${key}_deduction`, deductions[key]]),
    ),
    manual_deductions: rupees(manualDeductionCents),
    total_deductions: rupees(attendanceDeductionCents + manualDeductionCents),
    net_pay: rupees(grossCents - manualDeductionCents),
    payroll_review_required: manualDeductionCents > grossCents,
  };
}
