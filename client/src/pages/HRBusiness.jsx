import React, { useState } from 'react';
import { api } from '../api/index.js';
import { Icon, Modal, Field, useLoad, Loading, Empty, Pill } from '../components/ui.jsx';
import { inr, date } from '../lib/format.js';
import { payrollCsv } from '../lib/payroll-export.js';

const today = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const STATES = [
  ['present', 'Present'],
  ['absent', 'Absent'],
  ['half_day', 'Half day'],
  ['leave', 'Leave'],
];
const roleName = (user) =>
  user.department ||
  {
    admin: 'Admin',
    sales: 'Sales',
    broker: 'Broker',
    maintenance: 'Maintenance',
    staff: 'Office staff',
  }[user.role] ||
  user.role;

export default function HRBusiness({ me, say, go }) {
  const canEdit = me.user.role === 'admin';
  const [selectedDay, setSelectedDay] = useState(today());
  const [month, setMonth] = useState(today().slice(0, 7));
  const [payrollMonth, setPayrollMonth] = useState(today().slice(0, 7));
  const [person, setPerson] = useState('');
  const [view, setView] = useState('day');
  const [edit, setEdit] = useState(null);
  const [appraise, setAppraise] = useState(null);
  const [historyPerson, setHistoryPerson] = useState(null);
  const [deductionPerson, setDeductionPerson] = useState(null);
  const [busy, setBusy] = useState(null);
  const [data, reload] = useLoad(() => api.get('/api/hr'), []);
  const [attendance, reloadAttendance] = useLoad(
    () => api.get(`/api/hr/attendance?month=${month}`),
    [month],
  );
  const [payroll, reloadPayroll] = useLoad(
    () => (canEdit ? api.get(`/api/hr/payroll?month=${payrollMonth}`) : Promise.resolve(null)),
    [payrollMonth, canEdit],
  );
  const exportPayroll = async () => {
    try {
      const report = await api.get(`/api/hr/payroll?month=${payrollMonth}`);
      if (report.rows.some((row) => row.payroll_review_required))
        throw new Error('Resolve deductions greater than gross pay before exporting payroll');
      const blob = new Blob([payrollCsv(report)], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `nivaas-payroll-${payrollMonth}.csv`;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      say(`Payroll CSV downloaded for ${payrollMonth}`);
    } catch (error) {
      say(error.message);
    }
  };
  if (!data || !attendance)
    return (
      <div className="page">
        <Loading />
      </div>
    );

  const staff = data.staff;
  const visible = staff.filter((user) => (person ? user.id === person : user.active));
  const byKey = new Map(attendance.map((row) => [`${row.user_id}:${row.day}`, row]));
  const days = Array.from(
    { length: new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0).getDate() },
    (_, index) => `${month}-${String(index + 1).padStart(2, '0')}`,
  );
  const mark = async (user, status, day = selectedDay) => {
    setBusy(`${user.id}:${day}`);
    try {
      await api.put(`/api/hr/attendance/${user.id}/${day}`, { status });
      await reloadAttendance();
      await reload();
    } catch (error) {
      say(error.message);
    } finally {
      setBusy(null);
    }
  };
  const changeDay = (value) => {
    setSelectedDay(value);
    setMonth(value.slice(0, 7));
  };
  return (
    <div className="page wide">
      <div className="pagehead">
        <div style={{ flex: 1 }}>
          <h2>HR &amp; Business</h2>
          <p>
            Staff, attendance, salary and appraisals from the same accounts used on the Team page.
          </p>
        </div>
        <button className="btn" onClick={() => go('leave')}>
          <Icon name="calendar" />
          My leave
        </button>
        {canEdit && (
          <>
            <label className="muted">
              Payroll month{' '}
              <input
                className="input"
                type="month"
                value={payrollMonth}
                max={today().slice(0, 7)}
                onChange={(event) => setPayrollMonth(event.target.value)}
              />
            </label>
            <button className="btn" onClick={exportPayroll}>
              <Icon name="download" />
              Export payroll CSV
            </button>
            <button className="btn sun" onClick={() => go('team')}>
              <Icon name="users" />
              Manage people in Team
            </button>
          </>
        )}
      </div>
      <div className="kgrid" style={{ marginBottom: 20 }}>
        <div className="card" style={{ padding: 18 }}>
          <small className="muted">People working here</small>
          <h2>{data.summary.people}</h2>
        </div>
        <div className="card" style={{ padding: 18 }}>
          <small className="muted">Present today</small>
          <h2>{data.summary.present_today}</h2>
        </div>
        <div className="card" style={{ padding: 18 }}>
          <small className="muted">Monthly salary cost</small>
          <h2>{inr(data.summary.monthly_salary)}</h2>
        </div>
      </div>
      {canEdit && (
        <>
          <p className="note" style={{ marginBottom: 20 }}>
            Payroll uses current monthly salary, divided by calendar days. Absent days, half days,
            unpaid leave and days before joining reduce pay. Approved paid leave and unmarked days
            do not. Enter PF, ESI, professional tax and TDS amounts manually.
          </p>
          <div className="card" style={{ marginBottom: 20 }}>
            <div className="card-h">
              <h3>Payroll preview · {payrollMonth}</h3>
              <span className="muted">Current salary basis</span>
            </div>
            {!payroll ? (
              <Loading />
            ) : (
              <div className="tablewrap">
                <table>
                  <thead>
                    <tr>
                      <th>Person</th>
                      <th>Base salary</th>
                      <th>Unpaid days</th>
                      <th>Attendance deduction</th>
                      <th>Gross pay</th>
                      <th>Other deductions</th>
                      <th>Net pay</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {payroll.rows.map((row) => (
                      <tr key={row.id}>
                        <td>
                          <b>{row.name}</b>
                        </td>
                        <td className="num">{inr(row.current_monthly_salary)}</td>
                        <td className="num">{row.unpaid_days}</td>
                        <td className="num">{inr(row.attendance_deduction)}</td>
                        <td className="num">{inr(row.gross_pay)}</td>
                        <td className="num">{inr(row.manual_deductions)}</td>
                        <td className="num">
                          <b>{inr(row.net_pay)}</b>
                          {row.payroll_review_required && (
                            <div className="muted">Review deductions</div>
                          )}
                        </td>
                        <td>
                          <button className="btn sm" onClick={() => setDeductionPerson(row)}>
                            Deductions
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
      <div className="card" style={{ marginBottom: 20 }}>
        <div className="card-h">
          <h3>All staff</h3>
          <span className="muted">
            {staff.length} accounts · {data.summary.people} active
          </span>
        </div>
        {staff.length === 0 ? (
          <Empty icon="users" title="No staff yet" />
        ) : (
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Role / department</th>
                  <th>Joining date</th>
                  <th>Phone</th>
                  <th>Current salary</th>
                  <th>Last appraisal</th>
                  <th>Status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {staff.map((user) => (
                  <tr key={user.id}>
                    <td>
                      <b>{user.name}</b>
                      <div className="muted" style={{ fontSize: 12 }}>
                        {user.team_name || 'No team'}
                      </div>
                    </td>
                    <td>{roleName(user)}</td>
                    <td>{date(user.joining_date)}</td>
                    <td className="mono">{user.phone || '—'}</td>
                    <td className="num">{inr(user.salary)}</td>
                    <td>{user.last_appraisal_date ? date(user.last_appraisal_date) : '—'}</td>
                    <td>
                      <Pill
                        s={user.active ? 'active' : 'inactive'}
                        label={user.active ? 'Active' : 'Left'}
                      />
                    </td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      {canEdit && (
                        <>
                          <button className="btn sm" onClick={() => setEdit(user)}>
                            Edit
                          </button>
                          <button className="btn sm ghost" onClick={() => setAppraise(user)}>
                            Appraisal
                          </button>
                        </>
                      )}
                      <button className="btn sm ghost" onClick={() => setHistoryPerson(user)}>
                        History
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {canEdit && (
        <LeaveApprovals
          say={say}
          onChanged={() => {
            reloadAttendance();
            reload();
          }}
        />
      )}
      <div className="card">
        <div className="card-h">
          <div>
            <h3>Daily attendance</h3>
            <span className="muted">Unmarked days remain visible until recorded.</span>
          </div>
        </div>
        <div
          className="card-b"
          style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'end' }}
        >
          <Field label="View" id="hr-view">
            <select
              id="hr-view"
              className="select"
              value={view}
              onChange={(event) => setView(event.target.value)}
            >
              <option value="day">By day</option>
              <option value="month">By month</option>
            </select>
          </Field>
          {view === 'day' ? (
            <Field label="Date" id="hr-day">
              <input
                id="hr-day"
                className="input"
                type="date"
                value={selectedDay}
                onChange={(event) => changeDay(event.target.value)}
              />
            </Field>
          ) : (
            <Field label="Month" id="hr-month">
              <input
                id="hr-month"
                className="input"
                type="month"
                value={month}
                onChange={(event) => setMonth(event.target.value)}
              />
            </Field>
          )}
          <Field label="Person" id="hr-person">
            <select
              id="hr-person"
              className="select"
              value={person}
              onChange={(event) => setPerson(event.target.value)}
            >
              <option value="">All staff</option>
              {staff.map((user) => (
                <option key={user.id} value={user.id}>
                  {user.name}
                </option>
              ))}
            </select>
          </Field>
        </div>
        {view === 'day' ? (
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>Person</th>
                  <th>Department</th>
                  <th>Status on {date(selectedDay)}</th>
                  <th>Mark attendance</th>
                </tr>
              </thead>
              <tbody>
                {visible
                  .filter((user) => user.joining_date <= selectedDay)
                  .map((user) => {
                    const row = byKey.get(`${user.id}:${selectedDay}`);
                    return (
                      <tr key={user.id}>
                        <td>
                          <b>{user.name}</b>
                        </td>
                        <td>{roleName(user)}</td>
                        <td>
                          {row
                            ? STATES.find(([key]) => key === row.status)?.[1]
                            : selectedDay > today()
                              ? 'Upcoming'
                              : 'Not marked'}
                        </td>
                        <td style={{ whiteSpace: 'nowrap' }}>
                          {canEdit &&
                            STATES.map(([key, label]) => (
                              <button
                                key={key}
                                className={`btn sm ${row?.status === key ? 'sun' : 'ghost'}`}
                                disabled={
                                  busy === `${user.id}:${selectedDay}` ||
                                  (selectedDay > today() && key !== 'leave') ||
                                  (!user.active && selectedDay >= today())
                                }
                                onClick={() => mark(user, key)}
                              >
                                {label}
                              </button>
                            ))}
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>Date</th>
                  {visible.map((user) => (
                    <th key={user.id}>{user.name}</th>
                  ))}
                  <th>Present</th>
                  <th>Absent</th>
                  <th>Half day</th>
                  <th>Leave</th>
                  <th>Not marked</th>
                </tr>
              </thead>
              <tbody>
                {days.map((day) => {
                  const rows = visible
                    .filter((user) => user.joining_date <= day)
                    .map((user) => byKey.get(`${user.id}:${day}`));
                  const count = (status) => rows.filter((row) => row?.status === status).length;
                  return (
                    <tr key={day}>
                      <td>
                        <button
                          className="btn sm ghost"
                          onClick={() => {
                            changeDay(day);
                            setView('day');
                          }}
                        >
                          {date(day)}
                        </button>
                      </td>
                      {visible.map((user) => (
                        <td key={user.id}>
                          {user.joining_date > day
                            ? '—'
                            : STATES.find(
                                ([key]) => key === byKey.get(`${user.id}:${day}`)?.status,
                              )?.[1] || (day > today() ? 'Upcoming' : 'Not marked')}
                        </td>
                      ))}
                      <td>{count('present')}</td>
                      <td>{count('absent')}</td>
                      <td>{count('half_day')}</td>
                      <td>{count('leave')}</td>
                      <td>{day > today() ? '—' : rows.filter((row) => !row).length}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {edit && (
        <StaffModal
          user={edit}
          say={say}
          onClose={() => setEdit(null)}
          onSaved={() => {
            setEdit(null);
            reload();
          }}
        />
      )}
      {appraise && (
        <AppraisalModal
          user={appraise}
          say={say}
          onClose={() => setAppraise(null)}
          onSaved={() => {
            setAppraise(null);
            reload();
          }}
        />
      )}
      {historyPerson && (
        <HistoryModal user={historyPerson} onClose={() => setHistoryPerson(null)} />
      )}
      {deductionPerson && (
        <DeductionModal
          row={deductionPerson}
          month={payrollMonth}
          say={say}
          onClose={() => setDeductionPerson(null)}
          onSaved={() => {
            setDeductionPerson(null);
            reloadPayroll();
          }}
        />
      )}
    </div>
  );
}

// ---------- Payroll deduction entry and revision history ----------
function DeductionModal({ row, month, say, onClose, onSaved }) {
  const fields = [
    ['pf', 'PF'],
    ['esi', 'ESI'],
    ['professional_tax', 'Professional tax'],
    ['tds', 'TDS'],
    ['other', 'Other'],
  ];
  const [values, setValues] = useState(
    Object.fromEntries(fields.map(([key]) => [key, String(row[`${key}_deduction`] || 0)])),
  );
  const [note, setNote] = useState(row.deduction_note || '');
  const [history] = useLoad(
    () => api.get(`/api/hr/payroll/${month}/${row.id}/deductions`),
    [month, row.id],
  );
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await api.post(`/api/hr/payroll/${month}/${row.id}/deductions`, {
        ...Object.fromEntries(fields.map(([key]) => [key, Number(values[key])])),
        note,
      });
      say('Payroll deductions saved');
      onSaved();
    } catch (error) {
      say(error.message);
      setBusy(false);
    }
  };
  return (
    <Modal
      title={`Payroll deductions · ${row.name}`}
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn sun"
            disabled={
              busy ||
              fields.some(
                ([key]) => !Number.isFinite(Number(values[key])) || Number(values[key]) < 0,
              )
            }
            onClick={save}
          >
            Save deductions
          </button>
        </>
      }
    >
      <p>
        Month: <b>{month}</b> · Gross pay before manual deductions: <b>{inr(row.gross_pay)}</b>
      </p>
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
        {fields.map(([key, label]) => (
          <Field key={key} label={`${label} (₹)`} id={`deduction-${key}`}>
            <input
              id={`deduction-${key}`}
              className="input"
              type="number"
              min="0"
              step="0.01"
              value={values[key]}
              onChange={(event) =>
                setValues((current) => ({ ...current, [key]: event.target.value }))
              }
            />
          </Field>
        ))}
      </div>
      <Field label="Note (required for Other)" id="deduction-note">
        <textarea
          id="deduction-note"
          className="input"
          rows="2"
          value={note}
          onChange={(event) => setNote(event.target.value)}
        />
      </Field>
      <h4>Change history</h4>
      {!history ? (
        <Loading />
      ) : !history.length ? (
        <p className="muted">No deductions entered for this month.</p>
      ) : (
        <div className="list">
          {history.map((item) => (
            <div key={item.id} className="lrow" style={{ display: 'block' }}>
              <b>{item.changed_by_name}</b> · {new Date(item.created_at).toLocaleString('en-IN')}
              <div className="muted">
                PF {inr(item.pf)}, ESI {inr(item.esi)}, professional tax{' '}
                {inr(item.professional_tax)}, TDS {inr(item.tds)}, other {inr(item.other)}
                {item.note ? ` · ${item.note}` : ''}
              </div>
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}

// ---------- Leave approvals ----------
function LeaveApprovals({ say, onChanged }) {
  const [rows, reload] = useLoad(() => api.get('/api/hr/leave-requests'), []);
  const [notes, setNotes] = useState({});
  const [busy, setBusy] = useState('');
  const decide = async (row, decision) => {
    setBusy(row.id);
    try {
      await api.post(`/api/hr/leave-requests/${row.id}/decision`, {
        decision,
        note: notes[row.id] || '',
      });
      await reload();
      onChanged();
      say(`Leave ${decision}`);
    } catch (error) {
      say(error.message);
    } finally {
      setBusy('');
    }
  };
  const pending = (rows || []).filter((row) => row.status === 'pending');
  const decided = (rows || []).filter((row) => row.status !== 'pending');
  const entry = (row) => (
    <div key={row.id} className="lrow" style={{ flexWrap: 'wrap', alignItems: 'start', gap: 10 }}>
      <Icon name="calendar" />
      <div style={{ flex: 1, minWidth: 200 }}>
        <b>
          {row.staff_name} · {date(row.start_day)} – {date(row.end_day)}
        </b>
        <small className="muted">
          {row.department || row.role} · {row.leave_type} · {row.reason}
        </small>
        {row.decision_note && <small className="muted">Decision note: {row.decision_note}</small>}
        {row.status === 'pending' && (
          <textarea
            className="input"
            rows="2"
            style={{ marginTop: 8 }}
            placeholder="Decision note (required to reject)"
            value={notes[row.id] || ''}
            onChange={(event) =>
              setNotes((current) => ({ ...current, [row.id]: event.target.value }))
            }
          />
        )}
      </div>
      {row.status === 'pending' ? (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button
            className="btn sm sun"
            disabled={busy === row.id}
            onClick={() => decide(row, 'approved')}
          >
            Approve
          </button>
          <button
            className="btn sm ghost"
            disabled={busy === row.id || !notes[row.id]?.trim()}
            onClick={() => decide(row, 'rejected')}
          >
            Reject
          </button>
        </div>
      ) : (
        <Pill s={row.status} label={row.status} />
      )}
    </div>
  );
  return (
    <div className="card" style={{ marginBottom: 20 }}>
      <div className="card-h">
        <h3>Leave requests</h3>
        <span className="muted">{pending.length} awaiting approval</span>
      </div>
      {!rows ? (
        <Loading />
      ) : (
        <>
          <div className="list">
            {pending.length ? (
              pending.map(entry)
            ) : (
              <div className="card-b muted">No pending requests.</div>
            )}
          </div>
          {decided.length > 0 && (
            <details className="card-b">
              <summary>Past decisions ({decided.length})</summary>
              <div className="list">{decided.map(entry)}</div>
            </details>
          )}
        </>
      )}
    </div>
  );
}

// ---------- Staff details ----------
function StaffModal({ user, say, onClose, onSaved }) {
  const [joiningDate, setJoiningDate] = useState(user.joining_date || '');
  const [department, setDepartment] = useState(user.department || roleName(user));
  const [active, setActive] = useState(user.active);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await api.patch(`/api/hr/staff/${user.id}`, {
        joining_date: joiningDate,
        department,
        active,
      });
      onSaved();
    } catch (error) {
      say(error.message);
      setBusy(false);
    }
  };
  return (
    <Modal
      title={`Edit ${user.name}`}
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn sun"
            disabled={busy || !joiningDate || !department.trim()}
            onClick={save}
          >
            Save
          </button>
        </>
      }
    >
      <Field label="Joining date" id="hr-join">
        <input
          id="hr-join"
          className="input"
          type="date"
          value={joiningDate}
          onChange={(event) => setJoiningDate(event.target.value)}
        />
      </Field>
      <Field label="Department" id="hr-dept">
        <input
          id="hr-dept"
          className="input"
          value={department}
          onChange={(event) => setDepartment(event.target.value)}
        />
      </Field>
      <Field label="Employment status" id="hr-active">
        <select
          id="hr-active"
          className="select"
          value={active ? 'active' : 'left'}
          onChange={(event) => setActive(event.target.value === 'active')}
        >
          <option value="active">Active</option>
          <option value="left">Left</option>
        </select>
      </Field>
    </Modal>
  );
}

// ---------- Appraisals and salary history ----------
function AppraisalModal({ user, say, onClose, onSaved }) {
  const [appraisalDate, setAppraisalDate] = useState(today());
  const [salary, setSalary] = useState(String(user.salary || 0));
  const [busy, setBusy] = useState(false);
  const difference = Number(salary) - Number(user.salary || 0);
  const save = async () => {
    setBusy(true);
    try {
      await api.post(`/api/hr/appraisals/${user.id}`, {
        appraisal_date: appraisalDate,
        new_salary: Number(salary),
      });
      onSaved();
    } catch (error) {
      say(error.message);
      setBusy(false);
    }
  };
  return (
    <Modal
      title={`Appraisal · ${user.name}`}
      onClose={onClose}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn sun"
            disabled={
              busy ||
              !appraisalDate ||
              Number(salary) < 0 ||
              !Number.isFinite(Number(salary)) ||
              !difference
            }
            onClick={save}
          >
            Save appraisal
          </button>
        </>
      }
    >
      <p>
        Current salary: <b>{inr(user.salary)}</b>
      </p>
      <Field label="Appraisal date" id="hr-appraisal-date">
        <input
          id="hr-appraisal-date"
          className="input"
          type="date"
          max={today()}
          value={appraisalDate}
          onChange={(event) => setAppraisalDate(event.target.value)}
        />
      </Field>
      <Field label="New monthly salary (₹)" id="hr-appraisal-salary">
        <input
          id="hr-appraisal-salary"
          className="input"
          type="number"
          min="0"
          value={salary}
          onChange={(event) => setSalary(event.target.value)}
        />
      </Field>
      <p className="note">
        Change: {inr(difference)}
        {Number(user.salary) > 0
          ? ` (${((difference * 100) / Number(user.salary)).toFixed(2)}%)`
          : ''}
      </p>
    </Modal>
  );
}

function HistoryModal({ user, onClose }) {
  const [rows] = useLoad(() => api.get(`/api/hr/appraisals/${user.id}`), [user.id]);
  return (
    <Modal
      title={`Appraisal history · ${user.name}`}
      onClose={onClose}
      wide
      footer={
        <button className="btn sun" onClick={onClose}>
          Done
        </button>
      }
    >
      {!rows ? (
        <Loading />
      ) : rows.length === 0 ? (
        <p className="muted">No appraisals recorded yet.</p>
      ) : (
        <div className="tablewrap">
          <table>
            <thead>
              <tr>
                <th>Date</th>
                <th>Old salary</th>
                <th>New salary</th>
                <th>Change</th>
                <th>Changed by</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td>{date(row.appraisal_date)}</td>
                  <td>{inr(row.old_salary)}</td>
                  <td>{inr(row.new_salary)}</td>
                  <td>
                    {inr(row.increase_amount)}{' '}
                    {row.increase_percent == null ? '' : `(${row.increase_percent}%)`}
                  </td>
                  <td>{row.changed_by_name}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  );
}
