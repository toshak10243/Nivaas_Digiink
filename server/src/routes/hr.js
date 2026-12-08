import { Router } from 'express';
import { one, many, tx } from '../db.js';
import { allow, allowModule, fail, h } from '../lib/auth.js';
import { date, number, text, uuid } from '../lib/validate.js';

const r = Router();
const today = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

r.get('/hr', allowModule('hr'), h(async (req, res) => {
  const day = today();
  const staff = await many(`SELECT u.id, u.name, u.role, u.team_id, t.name AS team_name, u.phone, u.email,
      u.active, u.joining_date::text AS joining_date, u.profile->>'department' AS department,
      COALESCE((u.profile->>'salary')::numeric,0) AS salary,
      (SELECT a.appraisal_date::text FROM hr_appraisals a WHERE a.org_id=u.org_id AND a.user_id=u.id
       ORDER BY a.appraisal_date DESC,a.created_at DESC LIMIT 1) AS last_appraisal_date
    FROM users u LEFT JOIN teams t ON t.id=u.team_id
    WHERE u.org_id=$1 AND u.role<>'customer' ORDER BY u.active DESC,u.name`, [req.user.org]);
  const present = await one(`SELECT count(*)::int AS total FROM hr_attendance a JOIN users u ON u.id=a.user_id
    WHERE a.org_id=$1 AND a.day=$2 AND a.status='present' AND u.active AND u.role<>'customer'`, [req.user.org, day]);
  res.json({ staff, today: day, summary: {
    people: staff.filter(user => user.active).length,
    present_today: present.total,
    monthly_salary: staff.filter(user => user.active).reduce((sum, user) => sum + Number(user.salary || 0), 0),
  } });
}));

r.get('/hr/attendance', allowModule('hr'), h(async (req, res) => {
  const month = req.query.month || today().slice(0, 7);
  if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw fail(400, 'Month must be YYYY-MM');
  const userId = req.query.user_id;
  if (userId) uuid(userId, 'Staff ID');
  const rows = await many(`SELECT a.id,a.user_id,a.day::text AS day,a.status,a.updated_at,m.name AS marked_by_name
    FROM hr_attendance a LEFT JOIN users m ON m.id=a.marked_by
    JOIN users u ON u.id=a.user_id AND u.org_id=a.org_id
    WHERE a.org_id=$1 AND a.day >= $2::date AND a.day < ($2::date + interval '1 month')
      AND u.role<>'customer' ${userId ? 'AND a.user_id=$3' : ''}
    ORDER BY a.day DESC,u.name`, userId ? [req.user.org, `${month}-01`, userId] : [req.user.org, `${month}-01`]);
  res.json(rows);
}));

r.put('/hr/attendance/:id/:day', allow('admin'), h(async (req, res) => {
  uuid(req.params.id, 'Staff ID');
  const day = date(req.params.day, 'Attendance date', { optional: false }).slice(0, 10);
  if (Object.keys(req.body || {}).some(key => key !== 'status')) throw fail(400, 'Unsupported attendance field');
  const status = req.body?.status;
  if (!['present', 'absent', 'half_day', 'leave'].includes(status)) throw fail(400, 'Choose present, absent, half day or leave');
  const staff = await one(`SELECT id,active,joining_date::text FROM users WHERE id=$1 AND org_id=$2 AND role<>'customer'`, [req.params.id, req.user.org]);
  if (!staff) throw fail(404, 'Staff member not found');
  if (day < staff.joining_date) throw fail(400, 'Attendance date is before joining date');
  if (day > today() && status !== 'leave') throw fail(400, 'Future attendance can only be marked as leave');
  if (!staff.active && day >= today()) throw fail(409, 'Reactivate this staff member before marking current attendance');
  const saved = await one(`INSERT INTO hr_attendance (org_id,user_id,day,status,marked_by)
    VALUES ($1,$2,$3,$4,$5) ON CONFLICT (org_id,user_id,day)
    DO UPDATE SET status=EXCLUDED.status,marked_by=EXCLUDED.marked_by,updated_at=now()
    RETURNING id,user_id,day::text AS day,status,updated_at`, [req.user.org, staff.id, day, status, req.user.id]);
  res.json(saved);
}));

r.patch('/hr/staff/:id', allow('admin'), h(async (req, res) => {
  uuid(req.params.id, 'Staff ID');
  const body = req.body || {};
  if (Object.keys(body).some(key => !['joining_date', 'department', 'active'].includes(key))) throw fail(400, 'Unsupported staff field');
  const joiningDate = body.joining_date === undefined ? null : date(body.joining_date, 'Joining date', { optional: false }).slice(0, 10);
  const department = body.department === undefined ? null : text(body.department, 'Department', { optional: false, max: 100 });
  if (body.active !== undefined && typeof body.active !== 'boolean') throw fail(400, 'Active must be true or false');
  const saved = await one(`UPDATE users SET joining_date=COALESCE($3,joining_date),
      profile=CASE WHEN $4::text IS NULL THEN profile ELSE jsonb_set(profile,'{department}',to_jsonb($4::text),true) END,
      active=COALESCE($5,active)
    WHERE id=$1 AND org_id=$2 AND role<>'customer'
    RETURNING id,name,role,joining_date::text AS joining_date,profile->>'department' AS department,active`,
  [req.params.id, req.user.org, joiningDate, department, body.active ?? null]);
  if (!saved) throw fail(404, 'Staff member not found');
  res.json(saved);
}));

r.get('/hr/appraisals/:id', allowModule('hr'), h(async (req, res) => {
  uuid(req.params.id, 'Staff ID');
  if (!await one(`SELECT id FROM users WHERE id=$1 AND org_id=$2 AND role<>'customer'`, [req.params.id, req.user.org])) throw fail(404, 'Staff member not found');
  res.json(await many(`SELECT id,appraisal_date::text AS appraisal_date,old_salary,new_salary,
      new_salary-old_salary AS increase_amount,
      CASE WHEN old_salary=0 THEN NULL ELSE round((new_salary-old_salary)*100/old_salary,2) END AS increase_percent,
      changed_by_name,created_at FROM hr_appraisals WHERE org_id=$1 AND user_id=$2
      ORDER BY appraisal_date DESC,created_at DESC`, [req.user.org, req.params.id]));
}));

r.post('/hr/appraisals/:id', allow('admin'), h(async (req, res) => {
  uuid(req.params.id, 'Staff ID');
  const body = req.body || {};
  if (Object.keys(body).some(key => !['appraisal_date', 'new_salary'].includes(key))) throw fail(400, 'Unsupported appraisal field');
  const appraisalDate = date(body.appraisal_date, 'Appraisal date', { optional: false }).slice(0, 10);
  if (appraisalDate > today()) throw fail(400, 'Appraisal date cannot be in the future');
  const newSalary = number(body.new_salary, 'New salary', { min: 0, max: 100_000_000, optional: false });
  const result = await tx(async t => {
    const staff = await t.one(`SELECT id,profile,joining_date::text FROM users
      WHERE id=$1 AND org_id=$2 AND role<>'customer' FOR UPDATE`, [req.params.id, req.user.org]);
    if (!staff) throw fail(404, 'Staff member not found');
    if (appraisalDate < staff.joining_date) throw fail(400, 'Appraisal date is before joining date');
    const latest = await t.one(`SELECT max(appraisal_date)::text AS day FROM hr_appraisals WHERE org_id=$1 AND user_id=$2`, [req.user.org,staff.id]);
    if (latest?.day && appraisalDate < latest.day) throw fail(409, 'Appraisal date must follow the latest appraisal');
    const oldSalary = Number(staff.profile?.salary || 0);
    if (oldSalary === newSalary) throw fail(400, 'New salary must differ from current salary');
    const appraisal = await t.one(`INSERT INTO hr_appraisals
      (org_id,user_id,appraisal_date,old_salary,new_salary,changed_by,changed_by_name)
      VALUES ($1,$2,$3,$4,$5,$6,$7)
      RETURNING id,appraisal_date::text AS appraisal_date,old_salary,new_salary,
        new_salary-old_salary AS increase_amount,
        CASE WHEN old_salary=0 THEN NULL ELSE round((new_salary-old_salary)*100/old_salary,2) END AS increase_percent,
        changed_by_name,created_at`,
    [req.user.org,staff.id,appraisalDate,oldSalary,newSalary,req.user.id,req.user.name]);
    await t.q(`UPDATE users SET profile=jsonb_set(profile,'{salary}',to_jsonb($2::numeric),true) WHERE id=$1`, [staff.id,newSalary]);
    await t.q(`INSERT INTO team_member_history (org_id,user_id,field,old_value,new_value,changed_by,changed_by_name)
      VALUES ($1,$2,'salary',$3::jsonb,$4::jsonb,$5,$6)`,
    [req.user.org,staff.id,JSON.stringify(oldSalary),JSON.stringify(newSalary),req.user.id,req.user.name]);
    return appraisal;
  });
  res.status(201).json(result);
}));

export default r;
