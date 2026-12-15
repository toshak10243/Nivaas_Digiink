// Quote every cell and neutralize spreadsheet formulas from names and notes.
const cell = (value) => {
  let text = String(value ?? '');
  if (/^\s*[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
};

export function payrollCsv(report) {
  const columns = [
    'Month',
    'Staff ID',
    'Name',
    'Role',
    'Department',
    'Joining date',
    'Active',
    'Current monthly salary (INR)',
    'Calendar days',
    'Pre-join days',
    'Present days',
    'Absent days',
    'Half days',
    'Paid leave days',
    'Unpaid leave days',
    'Recorded days',
    'Unpaid days',
    'Attendance deduction (INR)',
    'Gross pay (INR)',
    'PF deduction (INR)',
    'ESI deduction (INR)',
    'Professional tax (INR)',
    'TDS deduction (INR)',
    'Other deduction (INR)',
    'Other deduction note',
    'Manual deductions (INR)',
    'Total deductions (INR)',
    'Net pay (INR)',
    'Review required',
  ];
  const rows = (report.rows || []).map((row) => [
    report.month,
    row.id,
    row.name,
    row.role,
    row.department || '',
    row.joining_date,
    row.active ? 'Yes' : 'No',
    Number(row.current_monthly_salary || 0).toFixed(2),
    row.days_in_month,
    row.pre_join_days,
    row.present_days,
    row.absent_days,
    row.half_days,
    Number(row.leave_days || 0) - Number(row.unpaid_leave_days || 0),
    row.unpaid_leave_days,
    row.recorded_days,
    row.unpaid_days,
    Number(row.attendance_deduction || 0).toFixed(2),
    Number(row.gross_pay || 0).toFixed(2),
    ...['pf', 'esi', 'professional_tax', 'tds', 'other'].map((key) =>
      Number(row[`${key}_deduction`] || 0).toFixed(2),
    ),
    row.deduction_note || '',
    Number(row.manual_deductions || 0).toFixed(2),
    Number(row.total_deductions || 0).toFixed(2),
    Number(row.net_pay || 0).toFixed(2),
    row.payroll_review_required ? 'Yes' : 'No',
  ]);
  return '\uFEFF' + [columns, ...rows].map((row) => row.map(cell).join(',')).join('\r\n') + '\r\n';
}
