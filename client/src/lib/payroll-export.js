const cell = value => {
  let text = String(value ?? '');
  if (/^\s*[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g,'""')}"`;
};

export function payrollCsv(report) {
  const columns = ['Month','Staff ID','Name','Role','Department','Joining date','Active',
    'Current monthly salary (INR)','Present days','Absent days','Half days','Leave days','Recorded days'];
  const rows = (report.rows || []).map(row => [report.month,row.id,row.name,row.role,row.department || '',
    row.joining_date,row.active ? 'Yes' : 'No',Number(row.current_monthly_salary || 0).toFixed(2),
    row.present_days,row.absent_days,row.half_days,row.leave_days,row.recorded_days]);
  return '\uFEFF' + [columns,...rows].map(row => row.map(cell).join(',')).join('\r\n') + '\r\n';
}
