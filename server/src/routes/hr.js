import { Router } from 'express';
import { one, many, tx } from '../db.js';
import { allow, allowModule, fail, h } from '../lib/auth.js';
import { date, number, text, uuid } from '../lib/validate.js';
import { calculatePayroll, PAYROLL_DEDUCTION_KEYS } from '../../../shared/payroll.js';

const r = Router();
const today = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const monthOf = (value) => {
  const month = value || today().slice(0, 7);
  if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month))
    throw fail(400, 'Month must be YYYY-MM');
  return month;
};

// ---------- Staff overview ----------
r.get(
  '/hr',
  allowModule('hr'),
  h(async (req, res) => {
    const day = today();
    const staff = await many(
      `SELECT u.id, u.name, u.role, u.team_id, t.name AS team_name, u.phone, u.email,
      u.active, u.joining_date::text AS joining_date, u.profile->>'department' AS department,
      COALESCE((u.profile->>'salary')::numeric,0) AS salary,
      (SELECT a.appraisal_date::text FROM hr_appraisals a WHERE a.org_id=u.org_id AND a.user_id=u.id
       ORDER BY a.appraisal_date DESC,a.created_at DESC LIMIT 1) AS last_appraisal_date
    FROM users u LEFT JOIN teams t ON t.id=u.team_id
    WHERE u.org_id=$1 AND u.role<>'customer' ORDER BY u.active DESC,u.name`,
      [req.user.org],
    );
    const present = await one(
      `SELECT count(*)::int AS total FROM hr_attendance a JOIN users u ON u.id=a.user_id
    WHERE a.org_id=$1 AND a.day=$2 AND a.status='present' AND u.active AND u.role<>'customer'`,
      [req.user.org, day],
    );
    res.json({
      staff,
      today: day,
      summary: {
        people: staff.filter((user) => user.active).length,
        present_today: present.total,
        monthly_salary: staff
          .filter((user) => user.active)
          .reduce((sum, user) => sum + Number(user.salary || 0), 0),
      },
    });
  }),
);

// ---------- Daily attendance ----------
r.get(
  '/hr/attendance',
  allowModule('hr'),
  h(async (req, res) => {
    const month = monthOf(req.query.month);
    const userId = req.query.user_id;
    if (userId) uuid(userId, 'Staff ID');
    const rows = await many(
      `SELECT a.id,a.user_id,a.day::text AS day,a.status,a.updated_at,m.name AS marked_by_name
    FROM hr_attendance a LEFT JOIN users m ON m.id=a.marked_by
    JOIN users u ON u.id=a.user_id AND u.org_id=a.org_id
    WHERE a.org_id=$1 AND a.day >= $2::date AND a.day < ($2::date + interval '1 month')
      AND u.role<>'customer' ${userId ? 'AND a.user_id=$3' : ''}
    ORDER BY a.day DESC,u.name`,
      userId ? [req.user.org, `${month}-01`, userId] : [req.user.org, `${month}-01`],
    );
    res.json(rows);
  }),
);

r.put(
  '/hr/attendance/:id/:day',
  allow('admin'),
  h(async (req, res) => {
    uuid(req.params.id, 'Staff ID');
    const day = date(req.params.day, 'Attendance date', { optional: false }).slice(0, 10);
    if (Object.keys(req.body || {}).some((key) => key !== 'status'))
      throw fail(400, 'Unsupported attendance field');
    const status = req.body?.status;
    if (!['present', 'absent', 'half_day', 'leave'].includes(status))
      throw fail(400, 'Choose present, absent, half day or leave');
    const saved = await tx(async (t) => {
      const staff = await t.one(
        `SELECT id,active,joining_date::text FROM users WHERE id=$1 AND org_id=$2 AND role<>'customer' FOR UPDATE`,
        [req.params.id, req.user.org],
      );
      if (!staff) throw fail(404, 'Staff member not found');
      if (day < staff.joining_date) throw fail(400, 'Attendance date is before joining date');
      if (day > today() && status !== 'leave')
        throw fail(400, 'Future attendance can only be marked as leave');
      if (!staff.active && day >= today())
        throw fail(409, 'Reactivate this staff member before marking current attendance');
      if (
        await t.one(
          `SELECT id FROM hr_attendance WHERE org_id=$1 AND user_id=$2 AND day=$3 AND leave_request_id IS NOT NULL`,
          [req.user.org, staff.id, day],
        )
      )
        throw fail(409, 'This day belongs to an approved leave request');
      return t.one(
        `INSERT INTO hr_attendance (org_id,user_id,day,status,marked_by)
      VALUES ($1,$2,$3,$4,$5) ON CONFLICT (org_id,user_id,day)
      DO UPDATE SET status=EXCLUDED.status,marked_by=EXCLUDED.marked_by,updated_at=now()
      RETURNING id,user_id,day::text AS day,status,updated_at`,
        [req.user.org, staff.id, day, status, req.user.id],
      );
    });
    res.json(saved);
  }),
);

// ---------- Leave requests and approvals ----------
r.get(
  '/hr/leave-requests/mine',
  allow('admin', 'sales', 'broker', 'maintenance', 'staff'),
  h(async (req, res) => {
    res.json(
      await many(
        `SELECT r.id,r.start_day::text AS start_day,r.end_day::text AS end_day,r.leave_type,
    r.reason,r.status,r.decision_note,r.decided_at,r.created_at,d.name AS decided_by_name
    FROM hr_leave_requests r LEFT JOIN users d ON d.id=r.decided_by
    WHERE r.org_id=$1 AND r.user_id=$2 ORDER BY r.created_at DESC`,
        [req.user.org, req.user.id],
      ),
    );
  }),
);

r.get(
  '/hr/leave-requests',
  allow('admin'),
  h(async (req, res) => {
    const status = req.query.status;
    if (status && !['pending', 'approved', 'rejected', 'cancelled'].includes(status))
      throw fail(400, 'Invalid leave status');
    const rows = await many(
      `SELECT r.id,r.user_id,r.start_day::text AS start_day,r.end_day::text AS end_day,
    r.leave_type,r.reason,r.status,r.decision_note,r.decided_at,r.created_at,
    u.name AS staff_name,u.role,u.profile->>'department' AS department,d.name AS decided_by_name
    FROM hr_leave_requests r JOIN users u ON u.id=r.user_id LEFT JOIN users d ON d.id=r.decided_by
    WHERE r.org_id=$1 ${status ? 'AND r.status=$2' : ''}
    ORDER BY (r.status='pending') DESC,r.created_at DESC`,
      status ? [req.user.org, status] : [req.user.org],
    );
    res.json(rows);
  }),
);

r.post(
  '/hr/leave-requests',
  allow('admin', 'sales', 'broker', 'maintenance', 'staff'),
  h(async (req, res) => {
    const b = req.body || {};
    if (
      Object.keys(b).some((key) => !['start_day', 'end_day', 'leave_type', 'reason'].includes(key))
    )
      throw fail(400, 'Unsupported leave field');
    const start = date(b.start_day, 'Start date', { optional: false }).slice(0, 10);
    const end = date(b.end_day, 'End date', { optional: false }).slice(0, 10);
    const leaveType = text(b.leave_type, 'Leave type', { optional: false, max: 20 });
    if (!['annual', 'sick', 'casual', 'unpaid', 'other'].includes(leaveType))
      throw fail(400, 'Choose a leave type');
    const reason = text(b.reason, 'Reason', { optional: false, max: 1000 });
    const duration = (Date.parse(end) - Date.parse(start)) / 86400000 + 1;
    if (duration < 1 || duration > 366) throw fail(400, 'Leave must cover 1 to 366 days');
    const saved = await tx(async (t) => {
      const user = await t.one(
        `SELECT id,active,joining_date::text FROM users WHERE id=$1 AND org_id=$2 AND role<>'customer' FOR UPDATE`,
        [req.user.id, req.user.org],
      );
      if (!user || !user.active) throw fail(409, 'Only active staff can request leave');
      if (start < user.joining_date) throw fail(400, 'Leave cannot begin before joining date');
      if (
        await t.one(
          `SELECT id FROM hr_leave_requests WHERE org_id=$1 AND user_id=$2
      AND status IN ('pending','approved') AND start_day<=$4::date AND end_day>=$3::date LIMIT 1`,
          [req.user.org, user.id, start, end],
        )
      )
        throw fail(409, 'A pending or approved request overlaps these dates');
      return t.one(
        `INSERT INTO hr_leave_requests (org_id,user_id,start_day,end_day,leave_type,reason)
      VALUES ($1,$2,$3,$4,$5,$6) RETURNING id,start_day::text AS start_day,end_day::text AS end_day,leave_type,reason,status,created_at`,
        [req.user.org, user.id, start, end, leaveType, reason],
      );
    });
    res.status(201).json(saved);
  }),
);

r.post(
  '/hr/leave-requests/:id/cancel',
  allow('admin', 'sales', 'broker', 'maintenance', 'staff'),
  h(async (req, res) => {
    uuid(req.params.id, 'Leave request ID');
    const row = await one(
      `UPDATE hr_leave_requests SET status='cancelled' WHERE id=$1 AND org_id=$2 AND user_id=$3 AND status='pending'
    RETURNING id,status`,
      [req.params.id, req.user.org, req.user.id],
    );
    if (!row) throw fail(409, 'Only your pending request can be cancelled');
    res.json(row);
  }),
);

r.post(
  '/hr/leave-requests/:id/decision',
  allow('admin'),
  h(async (req, res) => {
    uuid(req.params.id, 'Leave request ID');
    const b = req.body || {};
    if (Object.keys(b).some((key) => !['decision', 'note'].includes(key)))
      throw fail(400, 'Unsupported decision field');
    if (!['approved', 'rejected'].includes(b.decision)) throw fail(400, 'Choose approve or reject');
    const note = b.note ? text(b.note, 'Decision note', { max: 1000 }) : null;
    if (b.decision === 'rejected' && !note) throw fail(400, 'Give a reason for rejection');
    const result = await tx(async (t) => {
      const owner = await t.one(`SELECT user_id FROM hr_leave_requests WHERE id=$1 AND org_id=$2`, [
        req.params.id,
        req.user.org,
      ]);
      if (!owner) throw fail(404, 'Leave request not found');
      const user = await t.one(`SELECT id,active FROM users WHERE id=$1 AND org_id=$2 FOR UPDATE`, [
        owner.user_id,
        req.user.org,
      ]);
      const request = await t.one(
        `SELECT * FROM hr_leave_requests WHERE id=$1 AND org_id=$2 FOR UPDATE`,
        [req.params.id, req.user.org],
      );
      if (request.status !== 'pending')
        throw fail(409, 'This leave request has already been decided');
      if (b.decision === 'approved') {
        if (!user.active) throw fail(409, 'Reactivate this staff member before approving leave');
        const conflict = await t.one(
          `SELECT day::text AS day FROM hr_attendance WHERE org_id=$1 AND user_id=$2
        AND day BETWEEN $3::date AND $4::date AND (status IN ('present','half_day') OR leave_request_id IS NOT NULL) LIMIT 1`,
          [req.user.org, user.id, request.start_day, request.end_day],
        );
        if (conflict)
          throw fail(409, `Attendance on ${conflict.day} conflicts with this leave request`);
        await t.q(
          `INSERT INTO hr_attendance (org_id,user_id,day,status,marked_by,leave_request_id)
        SELECT $1,$2,days.day::date,'leave',$3,$4 FROM generate_series($5::date,$6::date,interval '1 day') AS days(day)
        ON CONFLICT (org_id,user_id,day) DO UPDATE SET status='leave',marked_by=EXCLUDED.marked_by,
          leave_request_id=EXCLUDED.leave_request_id,updated_at=now()`,
          [req.user.org, user.id, req.user.id, request.id, request.start_day, request.end_day],
        );
      }
      return t.one(
        `UPDATE hr_leave_requests SET status=$3,decided_by=$4,decided_at=now(),decision_note=$5
      WHERE id=$1 AND org_id=$2 RETURNING id,user_id,start_day::text AS start_day,end_day::text AS end_day,status,decision_note,decided_at`,
        [request.id, req.user.org, b.decision, req.user.id, note],
      );
    });
    res.json(result);
  }),
);

// ---------- Monthly payroll and deduction revisions ----------
r.get(
  '/hr/payroll',
  allow('admin'),
  h(async (req, res) => {
    const month = monthOf(req.query.month);
    if (month > today().slice(0, 7)) throw fail(400, 'Payroll month cannot be in the future');
    const rows = await many(
      `SELECT u.id,u.name,u.role,u.profile->>'department' AS department,
    u.joining_date::text AS joining_date,u.active,COALESCE((u.profile->>'salary')::numeric,0) AS current_monthly_salary,
    count(a.id) FILTER (WHERE a.status='present')::int AS present_days,
    count(a.id) FILTER (WHERE a.status='absent')::int AS absent_days,
    count(a.id) FILTER (WHERE a.status='half_day')::int AS half_days,
    count(a.id) FILTER (WHERE a.status='leave')::int AS leave_days,
    count(a.id) FILTER (WHERE a.status='leave' AND lr.leave_type='unpaid')::int AS unpaid_leave_days,
    count(a.id)::int AS recorded_days
    FROM users u LEFT JOIN hr_attendance a ON a.user_id=u.id AND a.org_id=u.org_id
      AND a.day >= $2::date AND a.day < ($2::date + interval '1 month')
    LEFT JOIN hr_leave_requests lr ON lr.id=a.leave_request_id
    WHERE u.org_id=$1 AND u.role<>'customer' AND u.joining_date < ($2::date + interval '1 month')
    GROUP BY u.id ORDER BY u.name`,
      [req.user.org, `${month}-01`],
    );
    const deductions = await many(
      `SELECT DISTINCT ON (user_id) user_id,id,pf,esi,professional_tax,tds,other,note,
    changed_by_name,created_at FROM hr_payroll_deductions
    WHERE org_id=$1 AND month=$2::date ORDER BY user_id,created_at DESC,id DESC`,
      [req.user.org, `${month}-01`],
    );
    const byUser = new Map(deductions.map((item) => [item.user_id, item]));
    res.json({
      month,
      salary_basis: 'current_at_export',
      policy: 'calendar_days_paid_leave_manual_statutory',
      rows: rows.map((row) =>
        calculatePayroll(
          {
            ...row,
            ...Object.fromEntries(
              PAYROLL_DEDUCTION_KEYS.map((key) => [
                `${key}_deduction`,
                byUser.get(row.id)?.[key] || 0,
              ]),
            ),
            deduction_revision_id: byUser.get(row.id)?.id || null,
            deduction_note: byUser.get(row.id)?.note || null,
          },
          month,
        ),
      ),
    });
  }),
);

r.get(
  '/hr/payroll/:month/:id/deductions',
  allow('admin'),
  h(async (req, res) => {
    const month = monthOf(req.params.month);
    uuid(req.params.id, 'Staff ID');
    const staff = await one(`SELECT id FROM users WHERE org_id=$1 AND id=$2 AND role<>'customer'`, [
      req.user.org,
      req.params.id,
    ]);
    if (!staff) throw fail(404, 'Staff member not found');
    res.json(
      await many(
        `SELECT id,pf,esi,professional_tax,tds,other,note,changed_by_name,created_at
    FROM hr_payroll_deductions WHERE org_id=$1 AND user_id=$2 AND month=$3::date
    ORDER BY created_at DESC,id DESC`,
        [req.user.org, staff.id, `${month}-01`],
      ),
    );
  }),
);

r.post(
  '/hr/payroll/:month/:id/deductions',
  allow('admin'),
  h(async (req, res) => {
    const month = monthOf(req.params.month);
    uuid(req.params.id, 'Staff ID');
    if (month > today().slice(0, 7)) throw fail(400, 'Payroll month cannot be in the future');
    const body = req.body || {};
    if (Object.keys(body).some((key) => ![...PAYROLL_DEDUCTION_KEYS, 'note'].includes(key)))
      throw fail(400, 'Unsupported payroll deduction field');
    const values = PAYROLL_DEDUCTION_KEYS.map((key) => {
      const value = number(body[key], key.replaceAll('_', ' '), {
        min: 0,
        max: 100_000_000,
        optional: false,
      });
      if (Math.abs(Math.round(value * 100) - value * 100) > 0.000001)
        throw fail(400, 'Deductions must use at most two decimal places');
      return value;
    });
    const note = text(body.note, 'Deduction note', { max: 1000 });
    if (values[4] > 0 && !note) throw fail(400, 'Explain other deductions in the note');
    const staff = await one(`SELECT id FROM users WHERE org_id=$1 AND id=$2 AND role<>'customer'`, [
      req.user.org,
      req.params.id,
    ]);
    if (!staff) throw fail(404, 'Staff member not found');
    const saved = await one(
      `INSERT INTO hr_payroll_deductions
    (org_id,user_id,month,pf,esi,professional_tax,tds,other,note,changed_by,changed_by_name)
    VALUES ($1,$2,$3::date,$4,$5,$6,$7,$8,$9,$10,$11)
    RETURNING id,pf,esi,professional_tax,tds,other,note,changed_by_name,created_at`,
      [req.user.org, staff.id, `${month}-01`, ...values, note || null, req.user.id, req.user.name],
    );
    res.status(201).json(saved);
  }),
);

// ---------- Staff details and appraisals ----------
r.patch(
  '/hr/staff/:id',
  allow('admin'),
  h(async (req, res) => {
    uuid(req.params.id, 'Staff ID');
    const body = req.body || {};
    if (Object.keys(body).some((key) => !['joining_date', 'department', 'active'].includes(key)))
      throw fail(400, 'Unsupported staff field');
    const joiningDate =
      body.joining_date === undefined
        ? null
        : date(body.joining_date, 'Joining date', { optional: false }).slice(0, 10);
    const department =
      body.department === undefined
        ? null
        : text(body.department, 'Department', { optional: false, max: 100 });
    if (body.active !== undefined && typeof body.active !== 'boolean')
      throw fail(400, 'Active must be true or false');
    const saved = await one(
      `UPDATE users SET joining_date=COALESCE($3,joining_date),
      profile=CASE WHEN $4::text IS NULL THEN profile ELSE jsonb_set(profile,'{department}',to_jsonb($4::text),true) END,
      active=COALESCE($5,active)
    WHERE id=$1 AND org_id=$2 AND role<>'customer'
    RETURNING id,name,role,joining_date::text AS joining_date,profile->>'department' AS department,active`,
      [req.params.id, req.user.org, joiningDate, department, body.active ?? null],
    );
    if (!saved) throw fail(404, 'Staff member not found');
    res.json(saved);
  }),
);

r.get(
  '/hr/appraisals/:id',
  allowModule('hr'),
  h(async (req, res) => {
    uuid(req.params.id, 'Staff ID');
    if (
      !(await one(`SELECT id FROM users WHERE id=$1 AND org_id=$2 AND role<>'customer'`, [
        req.params.id,
        req.user.org,
      ]))
    )
      throw fail(404, 'Staff member not found');
    res.json(
      await many(
        `SELECT id,appraisal_date::text AS appraisal_date,old_salary,new_salary,
      new_salary-old_salary AS increase_amount,
      CASE WHEN old_salary=0 THEN NULL ELSE round((new_salary-old_salary)*100/old_salary,2) END AS increase_percent,
      changed_by_name,created_at FROM hr_appraisals WHERE org_id=$1 AND user_id=$2
      ORDER BY appraisal_date DESC,created_at DESC`,
        [req.user.org, req.params.id],
      ),
    );
  }),
);

r.post(
  '/hr/appraisals/:id',
  allow('admin'),
  h(async (req, res) => {
    uuid(req.params.id, 'Staff ID');
    const body = req.body || {};
    if (Object.keys(body).some((key) => !['appraisal_date', 'new_salary'].includes(key)))
      throw fail(400, 'Unsupported appraisal field');
    const appraisalDate = date(body.appraisal_date, 'Appraisal date', { optional: false }).slice(
      0,
      10,
    );
    if (appraisalDate > today()) throw fail(400, 'Appraisal date cannot be in the future');
    const newSalary = number(body.new_salary, 'New salary', {
      min: 0,
      max: 100_000_000,
      optional: false,
    });
    const result = await tx(async (t) => {
      const staff = await t.one(
        `SELECT id,profile,joining_date::text FROM users
      WHERE id=$1 AND org_id=$2 AND role<>'customer' FOR UPDATE`,
        [req.params.id, req.user.org],
      );
      if (!staff) throw fail(404, 'Staff member not found');
      if (appraisalDate < staff.joining_date)
        throw fail(400, 'Appraisal date is before joining date');
      const latest = await t.one(
        `SELECT max(appraisal_date)::text AS day FROM hr_appraisals WHERE org_id=$1 AND user_id=$2`,
        [req.user.org, staff.id],
      );
      if (latest?.day && appraisalDate < latest.day)
        throw fail(409, 'Appraisal date must follow the latest appraisal');
      const oldSalary = Number(staff.profile?.salary || 0);
      if (oldSalary === newSalary) throw fail(400, 'New salary must differ from current salary');
      const appraisal = await t.one(
        `INSERT INTO hr_appraisals
      (org_id,user_id,appraisal_date,old_salary,new_salary,changed_by,changed_by_name)
      VALUES ($1,$2,$3,$4,$5,$6,$7)
      RETURNING id,appraisal_date::text AS appraisal_date,old_salary,new_salary,
        new_salary-old_salary AS increase_amount,
        CASE WHEN old_salary=0 THEN NULL ELSE round((new_salary-old_salary)*100/old_salary,2) END AS increase_percent,
        changed_by_name,created_at`,
        [req.user.org, staff.id, appraisalDate, oldSalary, newSalary, req.user.id, req.user.name],
      );
      await t.q(
        `UPDATE users SET profile=jsonb_set(profile,'{salary}',to_jsonb($2::numeric),true) WHERE id=$1`,
        [staff.id, newSalary],
      );
      await t.q(
        `INSERT INTO team_member_history (org_id,user_id,field,old_value,new_value,changed_by,changed_by_name)
      VALUES ($1,$2,'salary',$3::jsonb,$4::jsonb,$5,$6)`,
        [
          req.user.org,
          staff.id,
          JSON.stringify(oldSalary),
          JSON.stringify(newSalary),
          req.user.id,
          req.user.name,
        ],
      );
      return appraisal;
    });
    res.status(201).json(result);
  }),
);

export default r;
