// Who am I, dashboard numbers, notifications, team & settings (admin)
import { Router } from 'express';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { one, many, q, tx } from '../db.js';
import { h, allow, fail } from '../lib/auth.js';
import { settingsOf, merge, validateSettings } from '../settings.js';
import { config } from '../config.js';
import { workspacePublicUrl } from '../lib/tenant-catalog.js';
import { maskPhoneRows } from '../lib/privacy.js';
import { avatarUpload, privateFileKey, verifyUploadedFiles } from './projects.js';
import { privateFileUrl } from './private-files.js';
import {
  email as validEmail,
  phone as validPhone,
  text,
  number,
  oneOf,
  record,
  uuid,
  date as validDate,
  month as validMonth,
} from '../lib/validate.js';
import { normPhone } from '../services/meta.js';

const r = Router();
const USER_COLS =
  'id, role, team_id, name, email, phone, active, profile, last_login, must_change_password, created_at';

function withPrivateAvatar(user, viewer) {
  if (!user) return user;
  const profile = { ...(user.profile || {}) };
  if (profile.avatar_path) profile.avatar_url = privateFileUrl('avatars', user.id, viewer);
  delete profile.avatar_path;
  return { ...user, profile };
}

async function assertOrgUser(id, org, roles) {
  const user = await one(`SELECT id, role, active FROM users WHERE id = $1 AND org_id = $2`, [
    id,
    org,
  ]);
  if (!user || !user.active || (roles && !roles.includes(user.role)))
    throw fail(400, 'Selected team member must be active and belong to this organization');
}

r.get(
  '/me',
  h(async (req, res) => {
    const user = await one(`SELECT ${USER_COLS} FROM users WHERE id = $1`, [req.user.id]);
    const org = await one(
      `SELECT id, name, logo_url, phone, email, address, rera_promoter, settings FROM orgs WHERE id = $1`,
      [req.user.org],
    );
    org.settings = settingsOf(org);
    if (req.user.role !== 'admin') delete org.settings.payment;
    const wa = await one(`SELECT id, display FROM wa_numbers WHERE user_id = $1`, [req.user.id]);
    res.json({
      user: { ...withPrivateAvatar(user, req.user), whatsapp: wa },
      org,
      publicUrl: workspacePublicUrl(),
    });
  }),
);

/** Sales agents set their own availability and AI twin. */
r.patch(
  '/me/profile',
  h(async (req, res) => {
    const { availability, ai_twin } = req.body || {};
    const body = req.body || {};
    const allowed = ['name', 'email', 'phone', 'availability', 'ai_twin'];
    if (Object.keys(body).some((k) => !allowed.includes(k)))
      throw fail(400, 'Unsupported profile field');
    const name =
      body.name === undefined ? null : text(body.name, 'Name', { optional: false, max: 160 });
    const email =
      body.email === undefined ? null : validEmail(body.email, 'Email', { optional: false });
    const phone = body.phone === undefined ? null : validPhone(body.phone, 'Phone');
    if (availability !== undefined)
      oneOf(availability, 'Availability', ['available', 'busy', 'away'], { optional: false });
    const safeAiTwin = ai_twin === undefined ? undefined : validateAiTwin(ai_twin);
    const u = await one(`SELECT profile FROM users WHERE id = $1`, [req.user.id]);
    if (email) {
      const duplicate = await one(
        `SELECT id FROM users WHERE org_id = $1 AND lower(email) = $2 AND id <> $3`,
        [req.user.org, email, req.user.id],
      );
      if (duplicate)
        throw fail(409, 'That email address is already used by another account in this company');
    }
    const profile = { ...u.profile };
    if (availability) profile.availability = availability;
    if (safeAiTwin) profile.ai_twin = { ...(profile.ai_twin || {}), ...safeAiTwin };
    const row = await one(
      `UPDATE users SET profile = $2, name = COALESCE($3, name), email = COALESCE($4, email), phone = COALESCE($5, phone) WHERE id = $1 RETURNING ${USER_COLS}`,
      [req.user.id, profile, name || null, email || null, phone || null],
    );
    res.json(withPrivateAvatar(row, req.user));
  }),
);

r.post(
  '/me/avatar',
  avatarUpload.array('files', 1),
  verifyUploadedFiles,
  h(async (req, res) => {
    const file = req.files?.[0];
    if (!file) throw fail(400, 'Choose a profile picture to upload');
    const u = await one(`SELECT profile FROM users WHERE id = $1`, [req.user.id]);
    const profile = { ...u.profile, avatar_path: privateFileKey(req, file) };
    delete profile.avatar_url;
    const row = await one(`UPDATE users SET profile = $2 WHERE id = $1 RETURNING ${USER_COLS}`, [
      req.user.id,
      profile,
    ]);
    const user = withPrivateAvatar(row, req.user);
    res.json({ avatar_url: user.profile.avatar_url, profile: user.profile });
  }),
);

// ---------- Dashboard ----------
r.get(
  '/dashboard',
  h(async (req, res) => {
    const { org, id, role } = req.user;
    const { month: qMonth, from: qFrom, to: qTo } = req.query;
    const dateOffset = ['sales', 'broker'].includes(role) ? 3 : 2;
    let startExpr = `date_trunc('month', now())`;
    let endExpr = `date_trunc('month', now()) + interval '1 month'`;
    const dateParams = [];
    if (qFrom !== undefined || qTo !== undefined) {
      if (!qFrom || !qTo) throw fail(400, 'Choose both start and end dates');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(qFrom) || !/^\d{4}-\d{2}-\d{2}$/.test(qTo)) {
        throw fail(400, 'Dashboard dates must be YYYY-MM-DD');
      }
      validDate(qFrom, 'Start date', { optional: false });
      validDate(qTo, 'End date', { optional: false });
      if (qFrom > qTo) throw fail(400, 'Start date must be on or before end date');
      dateParams.push(qFrom, qTo);
      startExpr = `$${dateOffset}::date`;
      endExpr = `($${dateOffset + 1}::date + interval '1 day')`;
    } else if (qMonth !== undefined) {
      dateParams.push(`${validMonth(qMonth, 'Dashboard month', { optional: false })}-01`);
      startExpr = `date_trunc('month', $${dateOffset}::date)`;
      endExpr = `date_trunc('month', $${dateOffset}::date) + interval '1 month'`;
    }
    if (role === 'admin') {
      const inv = await many(
        `SELECT u.status, count(*)::int AS n FROM units u JOIN projects p ON p.id = u.project_id WHERE p.org_id = $1 GROUP BY 1`,
        [org],
      );
      const sales = await one(
        `SELECT count(*)::int AS units, coalesce(sum(deal_value),0) AS value FROM bookings WHERE org_id = $1 AND status <> 'cancelled' AND booking_origin = 'sale' AND booking_date >= ${startExpr} AND booking_date < ${endExpr}`,
        [org, ...dateParams],
      );
      const collected = await one(
        `SELECT coalesce(sum(p.amount),0) AS amount FROM payments p JOIN bookings b ON b.id = p.booking_id WHERE b.org_id = $1 AND p.paid_on >= ${startExpr} AND p.paid_on < ${endExpr}`,
        [org, ...dateParams],
      );
      const pipeline = await many(
        `SELECT stage, count(*)::int AS n FROM leads WHERE org_id = $1 GROUP BY 1`,
        [org],
      );
      const visitScope = `v.org_id = $1 AND v.status IN ('scheduled','confirmed') AND v.scheduled_at > now() - interval '4 hours'`;
      const visits = await many(
        `SELECT v.id, v.lead_id, v.scheduled_at, v.status, v.visitors_count, v.transport, l.name, l.phone, u.name AS agent FROM site_visits v JOIN leads l ON l.id = v.lead_id LEFT JOIN users u ON u.id = v.agent_id
                               WHERE ${visitScope} ORDER BY v.scheduled_at LIMIT 8`,
        [org],
      );
      const visitStats = await one(
        `SELECT count(*)::int AS total,
        count(*) FILTER (WHERE v.scheduled_at >= now() AND v.scheduled_at <= now() + interval '7 days')::int AS next_7_days
      FROM site_visits v WHERE ${visitScope}`,
        [org],
      );
      const followups = await many(
        `SELECT l.id, l.name, l.phone, l.stage, l.temperature, l.followup_at, l.followup_type, l.followup_note, u.name AS agent
                                  FROM leads l LEFT JOIN users u ON u.id = l.assigned_to
                                  WHERE l.org_id = $1 AND l.followup_at IS NOT NULL AND l.stage NOT IN ('booked', 'lost')
                                  ORDER BY l.followup_at ASC LIMIT 8`,
        [org],
      );
      const tickets = await one(
        `SELECT count(*) FILTER (WHERE status IN ('open','in_progress'))::int AS open, count(*) FILTER (WHERE status IN ('open','in_progress') AND sla_due_at < now())::int AS late FROM tickets WHERE org_id = $1`,
        [org],
      );
      const board = await many(
        `SELECT u.id, u.name, u.role, count(b.id)::int AS units, coalesce(sum(b.deal_value),0) AS value
                              FROM users u LEFT JOIN bookings b ON (b.sold_by = u.id OR b.broker_id = u.id) AND b.status <> 'cancelled' AND b.booking_origin = 'sale' AND b.booking_date >= ${startExpr} AND b.booking_date < ${endExpr}
                              WHERE u.org_id = $1 AND u.role IN ('sales','broker') AND u.active GROUP BY u.id ORDER BY units DESC, value DESC LIMIT 8`,
        [org, ...dateParams],
      );
      const trend = await many(
        `SELECT to_char(d, 'YYYY-MM') AS month, coalesce(sum(b.deal_value),0) AS value, count(b.id)::int AS units
                              FROM generate_series(date_trunc('month', now()) - interval '5 months', date_trunc('month', now()), interval '1 month') d
                              LEFT JOIN bookings b ON b.org_id = $1 AND b.status <> 'cancelled' AND b.booking_origin = 'sale' AND date_trunc('month', b.booking_date) = d GROUP BY 1 ORDER BY 1`,
        [org],
      );
      return res.json({
        role,
        inventory: inv,
        sales,
        collected: collected.amount,
        pipeline,
        visits,
        visits_count: visitStats.total,
        visits_next_7_days_count: visitStats.next_7_days,
        followups,
        tickets,
        leaderboard: board,
        trend,
      });
    }
    if (role === 'sales' || role === 'broker') {
      const mine = role === 'sales' ? 'assigned_to = $2' : '(assigned_to = $2 OR broker_id = $2)';
      const pipeline = await many(
        `SELECT stage, count(*)::int AS n FROM leads WHERE org_id = $1 AND ${mine} GROUP BY 1`,
        [org, id],
      );
      const visitScope =
        role === 'sales' ? 'l.assigned_to = $2' : '(l.assigned_to = $2 OR l.broker_id = $2)';
      const visits = await many(
        `SELECT v.id, v.scheduled_at, v.status, v.visitors_count, v.transport, l.name, l.phone, l.id AS lead_id FROM site_visits v JOIN leads l ON l.id = v.lead_id
                               WHERE v.org_id = $1 AND ${visitScope} AND v.status IN ('scheduled','confirmed') AND v.scheduled_at > now() - interval '4 hours' ORDER BY v.scheduled_at LIMIT 8`,
        [org, id],
      );
      const visitStats = await one(
        `SELECT count(*)::int AS total FROM site_visits v JOIN leads l ON l.id = v.lead_id
      WHERE v.org_id = $1 AND ${visitScope} AND v.status IN ('scheduled','confirmed') AND v.scheduled_at > now() - interval '4 hours'`,
        [org, id],
      );
      const followups = await many(
        `SELECT l.id, l.name, l.phone, l.stage, l.temperature, l.followup_at, l.followup_type, l.followup_note
                                  FROM leads l
                                  WHERE l.org_id = $1 AND ${mine} AND l.followup_at IS NOT NULL AND l.stage NOT IN ('booked', 'lost')
                                  ORDER BY l.followup_at ASC LIMIT 8`,
        [org, id],
      );
      const sold = await one(
        `SELECT count(*)::int AS units, coalesce(sum(deal_value),0) AS value FROM bookings WHERE org_id = $1 AND (sold_by = $2 OR broker_id = $2) AND status <> 'cancelled' AND booking_origin = 'sale' AND booking_date >= ${startExpr} AND booking_date < ${endExpr}`,
        [org, id, ...dateParams],
      );
      const earn = await one(
        `SELECT coalesce(sum(amount) FILTER (WHERE status IN ('pending','approved')),0) AS pending, coalesce(sum(amount) FILTER (WHERE status = 'paid'),0) AS paid,
                              coalesce(sum(amount) FILTER (WHERE created_at >= ${startExpr} AND created_at < ${endExpr} AND status <> 'void'),0) AS month FROM commissions WHERE org_id = $1 AND user_id = $2`,
        [org, id, ...dateParams],
      );
      const waiting = await many(
        `SELECT c.id, l.name, l.phone, c.last_customer_at FROM chats c JOIN leads l ON l.id = c.lead_id
                                WHERE c.agent_id = $1 AND c.last_customer_at IS NOT NULL AND (c.last_agent_at IS NULL OR c.last_agent_at < c.last_customer_at)
                                AND NOT EXISTS (SELECT 1 FROM chat_messages m WHERE m.chat_id = c.id AND m.sender = 'ai' AND m.created_at > c.last_customer_at) ORDER BY c.last_customer_at DESC LIMIT 6`,
        [id],
      );
      const me = await one(`SELECT profile FROM users WHERE id = $1`, [id]);
      return res.json({
        role,
        pipeline,
        visits_count: visitStats.total,
        visits: maskPhoneRows(visits, 'phone', role),
        followups: maskPhoneRows(followups, 'phone', role),
        sold,
        earnings: earn,
        waiting: maskPhoneRows(waiting, 'phone', role),
        target: me.profile?.target_units || 0,
      });
    }
    if (role === 'maintenance') {
      const t = await one(
        `SELECT count(*) FILTER (WHERE status IN ('open','in_progress'))::int AS open, count(*) FILTER (WHERE status IN ('open','in_progress') AND assigned_to = $2)::int AS mine,
                           count(*) FILTER (WHERE status IN ('open','in_progress') AND sla_due_at < now())::int AS late,
                           count(*) FILTER (WHERE status IN ('resolved','closed') AND resolved_at > now() - interval '7 days')::int AS resolved_week FROM tickets WHERE org_id = $1`,
        [org, id],
      );
      return res.json({ role, tickets: t });
    }
    res.json({ role });
  }),
);

r.get(
  '/dashboard/analytics',
  allow('admin'),
  h(async (req, res) => {
    const months = number(
      req.query.months === undefined ? 6 : req.query.months,
      'Dashboard period',
      { min: 6, max: 12, integer: true, optional: false },
    );
    if (![6, 12].includes(months)) throw fail(400, 'Dashboard period must be 6 or 12 months');
    const rows = await many(
      `WITH month_grid AS (
      SELECT generate_series(date_trunc('month',now()) - (($2::int - 1) * interval '1 month'),date_trunc('month',now()),interval '1 month') AS month
    ), lead_counts AS (
      SELECT date_trunc('month',created_at) AS month,count(*)::int AS leads FROM leads WHERE org_id=$1 AND created_at >= (SELECT min(month) FROM month_grid) GROUP BY 1
    ), visit_counts AS (
      SELECT date_trunc('month',scheduled_at) AS month,count(*) FILTER (WHERE status IN ('scheduled','confirmed','done'))::int AS scheduled,
        count(*) FILTER (WHERE status='done')::int AS completed FROM site_visits WHERE org_id=$1 AND scheduled_at >= (SELECT min(month) FROM month_grid) GROUP BY 1
    ), booking_counts AS (
      SELECT date_trunc('month',booking_date) AS month,count(*)::int AS units,coalesce(sum(deal_value),0) AS sales
      FROM bookings WHERE org_id=$1 AND status<>'cancelled' AND booking_origin = 'sale' AND booking_date >= (SELECT min(month)::date FROM month_grid) GROUP BY 1
    ), collection_counts AS (
      SELECT date_trunc('month',pay.paid_on) AS month,coalesce(sum(pay.amount),0) AS collected FROM payments pay JOIN bookings b ON b.id=pay.booking_id
      WHERE b.org_id=$1 AND b.status<>'cancelled' AND b.booking_origin = 'sale' AND pay.paid_on >= (SELECT min(month)::date FROM month_grid) GROUP BY 1
    ) SELECT to_char(g.month,'YYYY-MM') AS month,coalesce(l.leads,0)::int AS leads,coalesce(v.scheduled,0)::int AS visits_scheduled,
      coalesce(v.completed,0)::int AS visits_completed,coalesce(b.units,0)::int AS units,coalesce(b.sales,0) AS sales_value,coalesce(c.collected,0) AS collections
      FROM month_grid g LEFT JOIN lead_counts l USING(month) LEFT JOIN visit_counts v USING(month) LEFT JOIN booking_counts b USING(month) LEFT JOIN collection_counts c USING(month) ORDER BY g.month`,
      [req.user.org, months],
    );
    const sources = await many(
      `SELECT source,count(*)::int AS leads FROM leads WHERE org_id=$1 AND created_at >= date_trunc('month',now()) - (($2::int - 1) * interval '1 month') GROUP BY source ORDER BY leads DESC`,
      [req.user.org, months],
    );
    res.json({ months, rows, sources });
  }),
);

// ---------- Lead source, project conversion, and stalled-pipeline reports ----------
r.get(
  '/reports/conversions',
  allow('admin'),
  h(async (req, res) => {
    const rawDays = req.query.days === undefined ? 90 : Number(req.query.days);
    if (![30, 90, 180, 365].includes(rawDays))
      throw fail(400, 'Report period must be 30, 90, 180, or 365 days');
    const since = new Date(Date.now() - rawDays * 86400000).toISOString().slice(0, 10);
    const cohort = `
    WITH cohort AS (
      SELECT l.id, l.org_id, l.project_id, l.source, l.source_ref, l.stage, l.created_at, l.updated_at,
             p.name AS project_name, br.name AS broker_name, creator.name AS share_owner,
             CASE WHEN l.source = 'share_link' THEN 'Shared kit'
                  WHEN l.source = 'leadsathi' THEN 'LeadSathi'
                  WHEN l.source = 'walk_in' THEN 'Walk-in'
                  WHEN l.source = 'whatsapp' THEN 'WhatsApp'
                  WHEN l.source = 'broker' THEN 'Broker referral'
                  ELSE initcap(replace(l.source, '_', ' ')) END AS source_label,
             CASE WHEN l.source = 'share_link' THEN concat_ws(' · ', 'Shared kit', p.name, creator.name)
                  WHEN l.source = 'broker' THEN concat_ws(' · ', 'Broker referral', br.name)
                  WHEN l.source = 'leadsathi' THEN 'LeadSathi'
                  ELSE initcap(replace(l.source, '_', ' ')) END AS campaign_label,
             (SELECT count(*)::int FROM site_visits v WHERE v.lead_id = l.id AND v.status IN ('scheduled','confirmed','done')) AS visit_count,
             (SELECT count(*)::int FROM bookings b WHERE b.lead_id = l.id AND b.status <> 'cancelled' AND b.booking_origin = 'sale') AS booking_count,
             (SELECT coalesce(sum(b.deal_value),0) FROM bookings b WHERE b.lead_id = l.id AND b.status <> 'cancelled' AND b.booking_origin = 'sale') AS booked_value
      FROM leads l
      LEFT JOIN projects p ON p.id = l.project_id
      LEFT JOIN users br ON br.id = l.broker_id
      LEFT JOIN share_links sh ON sh.token = l.source_ref AND l.source = 'share_link'
      LEFT JOIN users creator ON creator.id = sh.created_by
      WHERE l.org_id = $1 AND l.created_at >= $2::date
    )`;
    const sources = await many(
      `${cohort}
    SELECT source_label AS source, campaign_label AS campaign, coalesce(project_name, 'Unassigned') AS project,
           count(*)::int AS leads,
           count(*) FILTER (WHERE visit_count > 0)::int AS visited,
           count(*) FILTER (WHERE booking_count > 0)::int AS booked,
           coalesce(sum(booked_value),0) AS booked_value
    FROM cohort GROUP BY source_label, campaign_label, project_name
    ORDER BY booked DESC, visited DESC, leads DESC, source_label, campaign_label`,
      [req.user.org, since],
    );
    const projects = await many(
      `${cohort}
    SELECT coalesce(project_name, 'Unassigned') AS project,
           count(*)::int AS leads,
           count(*) FILTER (WHERE visit_count > 0)::int AS visited,
           count(*) FILTER (WHERE booking_count > 0)::int AS booked,
           coalesce(sum(booked_value),0) AS booked_value
    FROM cohort GROUP BY project_name ORDER BY booked DESC, visited DESC, leads DESC, project`,
      [req.user.org, since],
    );
    const stuck = await many(
      `SELECT stage, count(*)::int AS leads,
      round(avg(extract(epoch FROM (now() - updated_at)) / 86400))::int AS avg_days_stuck,
      round(max(extract(epoch FROM (now() - updated_at)) / 86400))::int AS oldest_days_stuck
    FROM leads WHERE org_id = $1 AND created_at >= $2::date AND stage NOT IN ('booked','lost')
      AND updated_at < now() - interval '7 days'
    GROUP BY stage ORDER BY leads DESC, oldest_days_stuck DESC`,
      [req.user.org, since],
    );
    const totals = await one(
      `${cohort}
    SELECT count(*)::int AS leads, count(*) FILTER (WHERE visit_count > 0)::int AS visited,
           count(*) FILTER (WHERE booking_count > 0)::int AS booked,
           coalesce(sum(booked_value),0) AS booked_value,
           count(*) FILTER (WHERE stage NOT IN ('booked','lost') AND updated_at < now() - interval '7 days')::int AS stuck
    FROM cohort`,
      [req.user.org, since],
    );
    res.json({ days: rawDays, since, totals, sources, projects, stuck });
  }),
);

function reportRange(query) {
  const period = query.period || (query.from || query.to ? 'custom' : 'month');
  const today = new Date();
  let start, end, endExclusive;
  if (period === 'custom') {
    if (!query.from || !query.to) throw fail(400, 'Custom reports require from and to dates');
    start = validDate(query.from, 'Start date', { optional: false }).slice(0, 10);
    end = validDate(query.to, 'End date', { optional: false }).slice(0, 10);
    endExclusive = new Date(new Date(`${end}T00:00:00Z`).getTime() + 86400000)
      .toISOString()
      .slice(0, 10);
  } else {
    const year =
      query.year === undefined
        ? today.getFullYear()
        : number(query.year, 'Year', { min: 2000, max: 2200, integer: true, optional: false });
    if (period === 'month') {
      const month =
        query.month === undefined
          ? today.getMonth() + 1
          : number(query.month, 'Month', { min: 1, max: 12, integer: true, optional: false });
      start = `${year}-${String(month).padStart(2, '0')}-01`;
      endExclusive = new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10);
    } else if (period === 'quarter') {
      const quarter = number(query.quarter, 'Quarter', {
        min: 1,
        max: 4,
        integer: true,
        optional: false,
      });
      const month = (quarter - 1) * 3;
      start = new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10);
      endExclusive = new Date(Date.UTC(year, month + 3, 1)).toISOString().slice(0, 10);
    } else if (period === 'year') {
      start = `${year}-01-01`;
      endExclusive = `${year + 1}-01-01`;
    } else throw fail(400, 'Period must be month, quarter, year, or custom');
  }
  if (period === 'custom' && end < start)
    throw fail(400, 'End date must be on or after the start date');
  if (period !== 'custom')
    end = new Date(new Date(`${endExclusive}T00:00:00Z`).getTime() - 86400000)
      .toISOString()
      .slice(0, 10);
  const startDate = new Date(`${start}T00:00:00Z`),
    endDate = new Date(`${endExclusive}T00:00:00Z`);
  const previousStart = new Date(
    Date.UTC(startDate.getUTCFullYear() - 1, startDate.getUTCMonth(), startDate.getUTCDate()),
  )
    .toISOString()
    .slice(0, 10);
  const previousEndExclusive = new Date(
    Date.UTC(endDate.getUTCFullYear() - 1, endDate.getUTCMonth(), endDate.getUTCDate()),
  )
    .toISOString()
    .slice(0, 10);
  const previousEnd = new Date(new Date(`${previousEndExclusive}T00:00:00Z`).getTime() - 86400000)
    .toISOString()
    .slice(0, 10);
  return { period, start, end, endExclusive, previousStart, previousEnd, previousEndExclusive };
}

function reportFilters(query, values) {
  const filters = {};
  for (const [key, column] of [
    ['project', 'project_id'],
    ['salesperson', 'salesperson_id'],
    ['broker', 'broker_id'],
  ]) {
    if (query[key]) filters[key] = uuid(query[key], `${key} filter`);
  }
  if (query.source) filters.source = text(query.source, 'Source', { optional: false, max: 100 });
  if (query.campaign)
    filters.campaign = text(query.campaign, 'Campaign', { optional: false, max: 200 });
  const binds = {};
  const n = (key, value) => {
    values.push(value);
    binds[key] = `$${values.length}`;
    return binds[key];
  };
  const lead = [],
    visitLead = [],
    booking = [];
  if (filters.project) {
    const p = n('project', filters.project);
    lead.push(`l.project_id = ${p}`);
    visitLead.push(`vl.project_id = ${p}`);
    booking.push(`un.project_id = ${p}`);
  }
  if (filters.salesperson) {
    const s = n('salesperson', filters.salesperson);
    lead.push(`l.assigned_to = ${s}`);
    visitLead.push(`(v.agent_id = ${s} OR vl.assigned_to = ${s})`);
    booking.push(`b.sold_by = ${s}`);
  }
  if (filters.broker) {
    const b = n('broker', filters.broker);
    lead.push(`l.broker_id = ${b}`);
    visitLead.push(`vl.broker_id = ${b}`);
    booking.push(`b.broker_id = ${b}`);
  }
  if (filters.source) {
    const s = n('source', filters.source);
    lead.push(`l.source = ${s}`);
    visitLead.push(`vl.source = ${s}`);
    booking.push(`bl.source = ${s}`);
  }
  if (filters.campaign) {
    const c = n('campaign', filters.campaign);
    lead.push(`l.source_ref = ${c}`);
    visitLead.push(`vl.source_ref = ${c}`);
    booking.push(`bl.source_ref = ${c}`);
  }
  const and = (list) => (list.length ? ` AND ${list.join(' AND ')}` : '');
  return { filters, binds, lead: and(lead), visit: and(visitLead), booking: and(booking) };
}

r.get(
  '/reports/options',
  allow('admin'),
  h(async (req, res) => {
    const [projects, salespeople, brokers, sources, campaigns] = await Promise.all([
      many(`SELECT id, name FROM projects WHERE org_id = $1 ORDER BY name`, [req.user.org]),
      many(
        `SELECT id, name FROM users WHERE org_id = $1 AND role = 'sales' AND active ORDER BY name`,
        [req.user.org],
      ),
      many(
        `SELECT id, name FROM users WHERE org_id = $1 AND role = 'broker' AND active ORDER BY name`,
        [req.user.org],
      ),
      many(`SELECT DISTINCT source FROM leads WHERE org_id = $1 ORDER BY source`, [req.user.org]),
      many(
        `SELECT DISTINCT source_ref AS value, COALESCE(NULLIF(source_ref,''),'Unattributed') AS label FROM leads WHERE org_id = $1 AND source_ref IS NOT NULL ORDER BY label LIMIT 200`,
        [req.user.org],
      ),
    ]);
    res.json({
      projects,
      salespeople,
      brokers,
      sources: sources.map((row) => row.source),
      campaigns,
    });
  }),
);

r.get(
  '/reports/analytics',
  allow('admin'),
  h(async (req, res) => {
    const range = reportRange(req.query);
    const values = [req.user.org, range.start, range.endExclusive];
    const filters = reportFilters(req.query, values);
    const previousStartParam = `$${values.length + 1}`;
    const previousEndParam = `$${values.length + 2}`;
    const totalsValues = [...values, range.previousStart, range.previousEndExclusive];
    const totals = await one(
      `SELECT
    (SELECT count(*)::int FROM leads l WHERE l.org_id=$1 AND l.created_at >= $2::date AND l.created_at < $3::date${filters.lead}) AS leads,
    (SELECT count(*)::int FROM leads l WHERE l.org_id=$1 AND l.created_at >= ${previousStartParam}::date AND l.created_at < ${previousEndParam}::date${filters.lead}) AS leads_prev,
    (SELECT count(*)::int FROM site_visits v JOIN leads vl ON vl.id=v.lead_id WHERE v.org_id=$1 AND v.scheduled_at >= $2::date AND v.scheduled_at < $3::date AND v.status IN ('scheduled','confirmed','done')${filters.visit}) AS visits_scheduled,
    (SELECT count(*)::int FROM site_visits v JOIN leads vl ON vl.id=v.lead_id WHERE v.org_id=$1 AND v.scheduled_at >= ${previousStartParam}::date AND v.scheduled_at < ${previousEndParam}::date AND v.status IN ('scheduled','confirmed','done')${filters.visit}) AS visits_scheduled_prev,
    (SELECT count(*)::int FROM site_visits v JOIN leads vl ON vl.id=v.lead_id WHERE v.org_id=$1 AND v.scheduled_at >= $2::date AND v.scheduled_at < $3::date AND v.status='done'${filters.visit}) AS visits_completed,
    (SELECT count(*)::int FROM site_visits v JOIN leads vl ON vl.id=v.lead_id WHERE v.org_id=$1 AND v.scheduled_at >= ${previousStartParam}::date AND v.scheduled_at < ${previousEndParam}::date AND v.status='done'${filters.visit}) AS visits_completed_prev,
    (SELECT count(*)::int FROM bookings b JOIN units un ON un.id=b.unit_id LEFT JOIN leads bl ON bl.id=b.lead_id WHERE b.org_id=$1 AND b.status<>'cancelled' AND b.booking_origin = 'sale' AND b.booking_date >= $2::date AND b.booking_date < $3::date${filters.booking}) AS sales_units,
    (SELECT count(*)::int FROM bookings b JOIN units un ON un.id=b.unit_id LEFT JOIN leads bl ON bl.id=b.lead_id WHERE b.org_id=$1 AND b.status<>'cancelled' AND b.booking_origin = 'sale' AND b.booking_date >= ${previousStartParam}::date AND b.booking_date < ${previousEndParam}::date${filters.booking}) AS sales_units_prev,
    (SELECT coalesce(sum(b.deal_value),0) FROM bookings b JOIN units un ON un.id=b.unit_id LEFT JOIN leads bl ON bl.id=b.lead_id WHERE b.org_id=$1 AND b.status<>'cancelled' AND b.booking_origin = 'sale' AND b.booking_date >= $2::date AND b.booking_date < $3::date${filters.booking}) AS sales_value,
    (SELECT coalesce(sum(b.deal_value),0) FROM bookings b JOIN units un ON un.id=b.unit_id LEFT JOIN leads bl ON bl.id=b.lead_id WHERE b.org_id=$1 AND b.status<>'cancelled' AND b.booking_origin = 'sale' AND b.booking_date >= ${previousStartParam}::date AND b.booking_date < ${previousEndParam}::date${filters.booking}) AS sales_value_prev,
    (SELECT coalesce(sum(p.amount),0) FROM payments p JOIN bookings b ON b.id=p.booking_id JOIN units un ON un.id=b.unit_id LEFT JOIN leads bl ON bl.id=b.lead_id WHERE b.org_id=$1 AND b.status<>'cancelled' AND b.booking_origin = 'sale' AND p.paid_on >= $2::date AND p.paid_on < $3::date${filters.booking}) AS collections,
    (SELECT coalesce(sum(p.amount),0) FROM payments p JOIN bookings b ON b.id=p.booking_id JOIN units un ON un.id=b.unit_id LEFT JOIN leads bl ON bl.id=b.lead_id WHERE b.org_id=$1 AND b.status<>'cancelled' AND b.booking_origin = 'sale' AND p.paid_on >= ${previousStartParam}::date AND p.paid_on < ${previousEndParam}::date${filters.booking}) AS collections_prev`,
      totalsValues,
    );

    const [
      sources,
      campaigns,
      projects,
      brokers,
      lostReasons,
      collections,
      leadsByMonth,
      visitsByMonth,
      salesByMonth,
      collectionsByMonth,
      team,
    ] = await Promise.all([
      many(
        `SELECT l.source, count(*)::int AS leads FROM leads l WHERE l.org_id=$1 AND l.created_at >= $2::date AND l.created_at < $3::date${filters.lead} GROUP BY l.source ORDER BY leads DESC`,
        values,
      ),
      many(
        `SELECT l.source_ref AS campaign, l.source, count(*)::int AS leads FROM leads l WHERE l.org_id=$1 AND l.created_at >= $2::date AND l.created_at < $3::date AND l.source_ref IS NOT NULL${filters.lead} GROUP BY l.source_ref,l.source ORDER BY leads DESC LIMIT 100`,
        values,
      ),
      many(
        `SELECT p.name AS project,
      (SELECT count(*)::int FROM leads l WHERE l.project_id=p.id AND l.org_id=$1 AND l.created_at >= $2::date AND l.created_at < $3::date${filters.lead}) AS leads,
      (SELECT count(*)::int FROM site_visits v JOIN leads vl ON vl.id=v.lead_id WHERE v.org_id=$1 AND vl.project_id=p.id AND v.scheduled_at >= $2::date AND v.scheduled_at < $3::date AND v.status IN ('scheduled','confirmed','done')${filters.visit}) AS visits,
      (SELECT count(*)::int FROM bookings b JOIN units un ON un.id=b.unit_id LEFT JOIN leads bl ON bl.id=b.lead_id WHERE b.org_id=$1 AND un.project_id=p.id AND b.status<>'cancelled' AND b.booking_origin = 'sale' AND b.booking_date >= $2::date AND b.booking_date < $3::date${filters.booking}) AS bookings,
      (SELECT coalesce(sum(b.deal_value),0) FROM bookings b JOIN units un ON un.id=b.unit_id LEFT JOIN leads bl ON bl.id=b.lead_id WHERE b.org_id=$1 AND un.project_id=p.id AND b.status<>'cancelled' AND b.booking_origin = 'sale' AND b.booking_date >= $2::date AND b.booking_date < $3::date${filters.booking}) AS sales_value
      FROM projects p WHERE p.org_id=$1 ${filters.filters.project ? `AND p.id=${filters.binds.project}` : ''} ORDER BY sales_value DESC,leads DESC`,
        values,
      ),
      many(
        `SELECT u.id AS broker_id,u.name AS broker,
      (SELECT count(*)::int FROM bookings b JOIN units un ON un.id=b.unit_id LEFT JOIN leads bl ON bl.id=b.lead_id WHERE b.org_id=$1 AND b.broker_id=u.id AND b.status<>'cancelled' AND b.booking_origin = 'sale' AND b.booking_date >= $2::date AND b.booking_date < $3::date${filters.booking}) AS bookings,
      (SELECT coalesce(sum(b.deal_value),0) FROM bookings b JOIN units un ON un.id=b.unit_id LEFT JOIN leads bl ON bl.id=b.lead_id WHERE b.org_id=$1 AND b.broker_id=u.id AND b.status<>'cancelled' AND b.booking_origin = 'sale' AND b.booking_date >= $2::date AND b.booking_date < $3::date${filters.booking}) AS sales_value,
      (SELECT coalesce(sum(c.amount),0) FROM commissions c JOIN bookings b ON b.id=c.booking_id JOIN units un ON un.id=b.unit_id LEFT JOIN leads bl ON bl.id=b.lead_id WHERE c.user_id=u.id AND c.kind='broker_commission' AND c.status<>'void' AND b.org_id=$1 AND b.booking_date >= $2::date AND b.booking_date < $3::date${filters.booking}) AS commission
      FROM users u WHERE u.org_id=$1 AND u.role='broker' ${filters.filters.broker ? `AND u.id=${filters.binds.broker}` : ''} ORDER BY sales_value DESC`,
        values,
      ),
      many(
        `SELECT COALESCE(NULLIF(l.lost_reason,''),'Not specified') AS reason,count(*)::int AS leads FROM leads l WHERE l.org_id=$1 AND l.stage='lost' AND l.updated_at >= $2::date AND l.updated_at < $3::date${filters.lead} GROUP BY 1 ORDER BY leads DESC`,
        values,
      ),
      many(
        `SELECT p.name AS project,coalesce(sum(pay.amount),0) AS collected FROM payments pay JOIN bookings b ON b.id=pay.booking_id JOIN units un ON un.id=b.unit_id JOIN projects p ON p.id=un.project_id LEFT JOIN leads bl ON bl.id=b.lead_id
      WHERE b.org_id=$1 AND b.status<>'cancelled' AND b.booking_origin = 'sale' AND pay.paid_on >= $2::date AND pay.paid_on < $3::date${filters.booking} GROUP BY p.name ORDER BY collected DESC`,
        values,
      ),
      many(
        `SELECT to_char(date_trunc('month',l.created_at),'YYYY-MM') AS month,count(*)::int AS leads FROM leads l WHERE l.org_id=$1 AND l.created_at >= $2::date AND l.created_at < $3::date${filters.lead} GROUP BY 1 ORDER BY 1`,
        values,
      ),
      many(
        `SELECT to_char(date_trunc('month',v.scheduled_at),'YYYY-MM') AS month,count(*) FILTER (WHERE v.status IN ('scheduled','confirmed','done'))::int AS scheduled,count(*) FILTER (WHERE v.status='done')::int AS completed FROM site_visits v JOIN leads vl ON vl.id=v.lead_id WHERE v.org_id=$1 AND v.scheduled_at >= $2::date AND v.scheduled_at < $3::date${filters.visit} GROUP BY 1 ORDER BY 1`,
        values,
      ),
      many(
        `SELECT to_char(date_trunc('month',b.booking_date),'YYYY-MM') AS month,count(*)::int AS units,coalesce(sum(b.deal_value),0) AS sales_value
      FROM bookings b JOIN units un ON un.id=b.unit_id LEFT JOIN leads bl ON bl.id=b.lead_id WHERE b.org_id=$1 AND b.status<>'cancelled' AND b.booking_origin = 'sale' AND b.booking_date >= $2::date AND b.booking_date < $3::date${filters.booking} GROUP BY 1 ORDER BY 1`,
        values,
      ),
      many(
        `SELECT to_char(date_trunc('month',pay.paid_on),'YYYY-MM') AS month,coalesce(sum(pay.amount),0) AS collections
      FROM payments pay JOIN bookings b ON b.id=pay.booking_id JOIN units un ON un.id=b.unit_id LEFT JOIN leads bl ON bl.id=b.lead_id
      WHERE b.org_id=$1 AND b.status<>'cancelled' AND b.booking_origin = 'sale' AND pay.paid_on >= $2::date AND pay.paid_on < $3::date${filters.booking} GROUP BY 1 ORDER BY 1`,
        values,
      ),
      many(
        `SELECT u.id,u.name,u.profile->>'target_units' AS target_units,
      (SELECT count(*)::int FROM leads l WHERE l.org_id=$1 AND l.assigned_to=u.id AND l.created_at >= $2::date AND l.created_at < $3::date${filters.lead}) AS leads,
      (SELECT count(*)::int FROM leads l WHERE l.org_id=$1 AND l.assigned_to=u.id AND l.created_at >= $2::date AND l.created_at < $3::date AND l.first_touch_at IS NOT NULL${filters.lead}) AS contacted,
      (SELECT count(*)::int FROM site_visits v JOIN leads vl ON vl.id=v.lead_id WHERE v.org_id=$1 AND (v.agent_id=u.id OR vl.assigned_to=u.id) AND v.scheduled_at >= $2::date AND v.scheduled_at < $3::date AND v.status IN ('scheduled','confirmed','done')${filters.visit}) AS visits,
      (SELECT count(*)::int FROM bookings b JOIN units un ON un.id=b.unit_id LEFT JOIN leads bl ON bl.id=b.lead_id WHERE b.org_id=$1 AND b.sold_by=u.id AND b.status<>'cancelled' AND b.booking_origin = 'sale' AND b.booking_date >= $2::date AND b.booking_date < $3::date${filters.booking}) AS bookings,
      (SELECT coalesce(sum(b.deal_value),0) FROM bookings b JOIN units un ON un.id=b.unit_id LEFT JOIN leads bl ON bl.id=b.lead_id WHERE b.org_id=$1 AND b.sold_by=u.id AND b.status<>'cancelled' AND b.booking_origin = 'sale' AND b.booking_date >= $2::date AND b.booking_date < $3::date${filters.booking}) AS sales_value,
      (SELECT round(avg(extract(epoch FROM (l.first_touch_at-l.created_at))/60))::int FROM leads l WHERE l.org_id=$1 AND l.assigned_to=u.id AND l.created_at >= $2::date AND l.created_at < $3::date AND l.first_touch_at IS NOT NULL AND l.first_touch_at >= l.created_at${filters.lead}) AS first_response_minutes
      FROM users u WHERE u.org_id=$1 AND u.role='sales' AND u.active ${filters.filters.salesperson ? `AND u.id=$${values.indexOf(filters.filters.salesperson) + 1}` : ''} ORDER BY sales_value DESC,leads DESC`,
        values,
      ),
    ]);
    const normalizedTeam = team.map((row) => ({
      ...row,
      conversion_pct: row.leads ? Math.round((Number(row.bookings) / Number(row.leads)) * 100) : 0,
      contact_rate_pct: row.leads
        ? Math.round((Number(row.contacted) / Number(row.leads)) * 100)
        : 0,
      target_achievement_pct: Number(row.target_units)
        ? Math.round(
            (Number(row.bookings) /
              (Number(row.target_units) *
                Math.max(
                  1,
                  (new Date(range.end).getFullYear() - new Date(range.start).getFullYear()) * 12 +
                    new Date(range.end).getMonth() -
                    new Date(range.start).getMonth() +
                    1,
                ))) *
              100,
          )
        : 0,
    }));
    const salespersonLeads = filters.filters.salesperson
      ? await many(
          `SELECT l.id,l.name,l.stage,l.source,l.source_ref AS campaign,p.name AS project,l.created_at,l.first_touch_at,l.lost_reason
    FROM leads l LEFT JOIN projects p ON p.id=l.project_id WHERE l.org_id=$1 AND l.assigned_to=$4
    AND l.created_at >= $2::date AND l.created_at < $3::date ORDER BY l.created_at DESC LIMIT 200`,
          [req.user.org, range.start, range.endExclusive, filters.filters.salesperson],
        )
      : [];
    res.json({
      ...range,
      filters: filters.filters,
      totals,
      sources,
      campaigns,
      projects,
      brokers,
      lostReasons,
      collections,
      leadsByMonth,
      visitsByMonth,
      salesByMonth,
      collectionsByMonth,
      salespeople: normalizedTeam,
      salespersonLeads,
    });
  }),
);

// ---------- Notifications ----------
r.get(
  '/notifications',
  h(async (req, res) => {
    res.json(
      await many(
        `SELECT * FROM notifications WHERE org_id = $1 AND user_id = $2 ORDER BY created_at DESC LIMIT 60`,
        [req.user.org, req.user.id],
      ),
    );
  }),
);
r.post(
  '/notifications/read',
  h(async (req, res) => {
    await q(`UPDATE notifications SET read = true WHERE user_id = $1`, [req.user.id]);
    res.sendStatus(204);
  }),
);

// ---------- Team (admin) ----------
r.get(
  '/teams',
  allow('admin'),
  h(async (req, res) => {
    res.json(
      await many(
        `SELECT t.id, t.role, t.name, t.created_at, count(u.id)::int AS member_count
    FROM teams t LEFT JOIN users u ON u.team_id = t.id
    WHERE t.org_id = $1 GROUP BY t.id ORDER BY t.role, t.name`,
        [req.user.org],
      ),
    );
  }),
);

r.post(
  '/teams',
  allow('admin'),
  h(async (req, res) => {
    const { name, role } = req.body || {};
    if (!['admin', 'sales', 'broker', 'maintenance', 'staff'].includes(role))
      throw fail(400, 'Pick a team role');
    const cleanName = text(name, 'Team name', { optional: false, max: 160 });
    const existing = await one(
      `SELECT id FROM teams WHERE org_id = $1 AND role = $2 AND lower(name) = lower($3)`,
      [req.user.org, role, cleanName],
    );
    if (existing) throw fail(409, 'A team with this name already exists for this role');
    const team = await one(
      `INSERT INTO teams (org_id, role, name, created_by) VALUES ($1,$2,$3,$4)
    RETURNING id, role, name, created_at`,
      [req.user.org, role, cleanName, req.user.id],
    );
    res.status(201).json({ ...team, member_count: 0 });
  }),
);

r.get(
  '/team/:id/history',
  allow('admin'),
  h(async (req, res) => {
    uuid(req.params.id, 'Team member ID');
    const member = await one(`SELECT id FROM users WHERE id = $1 AND org_id = $2`, [
      req.params.id,
      req.user.org,
    ]);
    if (!member) throw fail(404, 'Team member not found');
    res.json(
      await many(
        `SELECT id, field, old_value, new_value, changed_by_name, changed_at
    FROM team_member_history WHERE org_id = $1 AND user_id = $2 ORDER BY changed_at DESC, id DESC`,
        [req.user.org, req.params.id],
      ),
    );
  }),
);

r.get(
  '/team',
  h(async (req, res) => {
    const role = req.query.role;
    if (
      role !== undefined &&
      !['admin', 'sales', 'broker', 'maintenance', 'staff', 'customer'].includes(role)
    )
      throw fail(400, 'Unknown team role');
    if (req.user.role !== 'admin' && role !== 'sales') throw fail(403, 'Admins only');
    const rows = await many(
      `SELECT ${USER_COLS.split(', ')
        .map((c) => 'u.' + c)
        .join(', ')}, w.display AS whatsapp,
       (SELECT count(*)::int FROM leads l WHERE l.assigned_to = u.id AND l.stage NOT IN ('booked','lost')) AS open_leads,
       (SELECT count(*)::int FROM bookings b WHERE (b.sold_by = u.id OR b.broker_id = u.id) AND b.status <> 'cancelled') AS units_sold,
       CASE WHEN u.role = 'customer' THEN COALESCE((SELECT jsonb_agg(jsonb_build_object(
         'booking_id', b.id, 'project_id', p.id, 'project_name', p.name, 'unit_id', un.id,
         'unit_no', un.unit_no, 'possession_date', b.possession_date, 'lead_number', l.lead_number,
         'booking_origin', b.booking_origin) ORDER BY b.created_at DESC)
         FROM bookings b JOIN units un ON un.id = b.unit_id JOIN projects p ON p.id = un.project_id
         JOIN leads l ON l.id = b.lead_id WHERE b.org_id = u.org_id AND b.customer_id = u.id AND b.status <> 'cancelled'), '[]'::jsonb)
       ELSE '[]'::jsonb END AS properties
     FROM users u LEFT JOIN wa_numbers w ON w.user_id = u.id
     WHERE u.org_id = $1 ${role ? 'AND u.role = $2' : ''} ORDER BY u.role, u.name`,
      role ? [req.user.org, role] : [req.user.org],
    );
    const visibleRows =
      req.user.role === 'admin'
        ? rows
        : rows.map(({ profile, ...u }) => ({
            ...u,
            profile: { availability: profile.availability },
          }));
    res.json(visibleRows.map((user) => withPrivateAvatar(user, req.user)));
  }),
);

r.post(
  '/team',
  allow('admin'),
  h(async (req, res) => {
    const { role, team_id, name, email, phone, profile = {} } = req.body || {};
    if (!['admin', 'sales', 'broker', 'maintenance', 'staff'].includes(role))
      throw fail(400, 'Pick a staff role');
    uuid(team_id, 'Team ID');
    const team = await one(`SELECT id FROM teams WHERE id = $1 AND org_id = $2 AND role = $3`, [
      team_id,
      req.user.org,
      role,
    ]);
    if (!team) throw fail(400, 'Choose a team for this person');
    const cleanName = text(name, 'Name', { optional: false, max: 160 });
    const cleanEmail = validEmail(email, 'Email', { optional: false });
    const cleanPhone = validPhone(phone, 'Phone');
    const cleanProfile = validateTeamProfile(role, profile);
    const duplicate = await one(`SELECT id FROM users WHERE org_id = $1 AND lower(email) = $2`, [
      req.user.org,
      cleanEmail,
    ]);
    if (duplicate) throw fail(409, 'An account with this email already exists in your company');
    const temp =
      req.body.password === undefined
        ? crypto.randomBytes(9).toString('base64url')
        : req.body.password;
    if (typeof temp !== 'string' || temp.length < 8 || temp.length > 1024)
      throw fail(400, 'Password must be 8 to 1024 characters');
    const u = await one(
      `INSERT INTO users (org_id, role, team_id, name, email, phone, password_hash, profile, must_change_password) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,true) RETURNING ${USER_COLS}`,
      [
        req.user.org,
        role,
        team_id,
        cleanName,
        cleanEmail,
        cleanPhone || null,
        await bcrypt.hash(temp, 10),
        defaultsFor(role, cleanProfile),
      ],
    );
    res.json({ ...withPrivateAvatar(u, req.user), temp_password: temp });
  }),
);

r.patch(
  '/team/:id',
  allow('admin'),
  h(async (req, res) => {
    const { name, email, phone, active, profile, team_id } = req.body || {};
    uuid(req.params.id, 'Team member ID');
    if (
      Object.keys(req.body || {}).some(
        (key) => !['name', 'email', 'phone', 'active', 'profile', 'team_id'].includes(key),
      )
    )
      throw fail(400, 'Unsupported team member field');
    const cleanName = name === undefined ? null : text(name, 'Name', { optional: false, max: 160 });
    const cleanEmail = email === undefined ? null : validEmail(email, 'Email', { optional: false });
    const cleanPhone = phone === undefined ? null : validPhone(phone, 'Phone') || null;
    if (active !== undefined && typeof active !== 'boolean')
      throw fail(400, 'Active must be true or false');
    if (team_id !== undefined) uuid(team_id, 'Team ID');
    const u = await tx(async (t) => {
      const cur = await t.one(`SELECT * FROM users WHERE id = $1 AND org_id = $2 FOR UPDATE`, [
        req.params.id,
        req.user.org,
      ]);
      if (!cur) throw fail(404, 'Not found');
      if (team_id !== undefined) {
        if (cur.role === 'customer') throw fail(400, 'Buyer accounts do not belong to staff teams');
        const team = await t.one(
          `SELECT id FROM teams WHERE id = $1 AND org_id = $2 AND role = $3`,
          [team_id, req.user.org, cur.role],
        );
        if (!team) throw fail(400, 'Choose a team matching this person’s role');
      }
      if (cleanEmail) {
        const duplicate = await t.one(
          `SELECT id FROM users WHERE org_id = $1 AND lower(email) = $2 AND id <> $3`,
          [req.user.org, cleanEmail, cur.id],
        );
        if (duplicate) throw fail(409, 'An account with this email already exists in your company');
      }
      const safeProfile =
        profile === undefined
          ? cur.profile
          : merge(cur.profile, validateTeamProfile(cur.role, profile));
      const updated = await t.one(
        `UPDATE users SET name = COALESCE($2,name), email = COALESCE($3,email), phone = COALESCE($4,phone), active = COALESCE($5,active), profile = $6, team_id = COALESCE($7,team_id)
      WHERE id = $1 RETURNING ${USER_COLS}`,
        [cur.id, cleanName, cleanEmail, cleanPhone, active, safeProfile, team_id ?? null],
      );
      for (const field of ['salary', 'incentive', 'commission', 'target_units']) {
        const oldValue = cur.profile?.[field] ?? null;
        const newValue = safeProfile?.[field] ?? null;
        if (JSON.stringify(oldValue) === JSON.stringify(newValue)) continue;
        await t.q(
          `INSERT INTO team_member_history (org_id, user_id, field, old_value, new_value, changed_by, changed_by_name)
        VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,$6,$7)`,
          [
            req.user.org,
            cur.id,
            field,
            JSON.stringify(oldValue),
            JSON.stringify(newValue),
            req.user.id,
            req.user.name,
          ],
        );
        if (field === 'salary' && cur.role !== 'customer') {
          await t.q(
            `INSERT INTO hr_appraisals (org_id,user_id,appraisal_date,old_salary,new_salary,changed_by,changed_by_name)
          VALUES ($1,$2,current_date,$3,$4,$5,$6)`,
            [
              req.user.org,
              cur.id,
              Number(oldValue || 0),
              Number(newValue || 0),
              req.user.id,
              req.user.name,
            ],
          );
        }
      }
      return updated;
    });
    res.json(withPrivateAvatar(u, req.user));
  }),
);

r.post(
  '/team/:id/reset-password',
  allow('admin'),
  h(async (req, res) => {
    uuid(req.params.id, 'Team member ID');
    const temp = crypto.randomBytes(9).toString('base64url');
    const u = await one(
      `UPDATE users SET password_hash = $3, must_change_password = true WHERE id = $1 AND org_id = $2 RETURNING id`,
      [req.params.id, req.user.org, await bcrypt.hash(temp, 10)],
    );
    if (!u) throw fail(404, 'Not found');
    res.json({ temp_password: temp });
  }),
);

r.patch(
  '/team/:id/module-access',
  allow('admin'),
  h(async (req, res) => {
    uuid(req.params.id, 'Team member ID');
    const body = req.body || {};
    if (
      Object.keys(body).some((key) => !['hr', 'finance'].includes(key)) ||
      Object.values(body).some((value) => typeof value !== 'boolean')
    )
      throw fail(400, 'Choose valid HR and Finance access');
    const current = await one(`SELECT id,role FROM users WHERE id=$1 AND org_id=$2`, [
      req.params.id,
      req.user.org,
    ]);
    if (!current || current.role === 'customer') throw fail(404, 'Staff member not found');
    const updated = await one(
      `UPDATE users SET profile=jsonb_set(profile,'{module_access}',
      COALESCE(profile->'module_access','{}'::jsonb) || $3::jsonb,true)
    WHERE id=$1 AND org_id=$2 RETURNING id,profile->'module_access' AS module_access`,
      [current.id, req.user.org, JSON.stringify(body)],
    );
    res.json(updated);
  }),
);

/** Attach a home owner login to a flat and its original lead history. */
r.post(
  '/homeowners',
  allow('admin'),
  h(async (req, res) => {
    const body = req.body || {};
    if (
      Object.keys(body).some(
        (key) =>
          ![
            'name',
            'phone',
            'email',
            'project_id',
            'unit_id',
            'possession_date',
            'lead_number',
          ].includes(key),
      )
    )
      throw fail(400, 'Unsupported home owner field');
    const name = text(body.name, 'Name', { optional: false, max: 160 });
    const email = validEmail(body.email, 'Email', { optional: false });
    const rawPhone = validPhone(body.phone, 'Phone', { optional: false });
    const phone = normPhone(rawPhone);
    if (phone.length < 10 || phone.length > 15) throw fail(400, 'Enter a valid phone number');
    uuid(body.project_id, 'Project ID');
    uuid(body.unit_id, 'Unit ID');
    const possessionDate = validDate(body.possession_date, 'Possession date', {
      optional: false,
    }).slice(0, 10);
    const leadNumber = body.lead_number
      ? text(body.lead_number, 'Lead Number', { max: 40 }).toUpperCase()
      : null;
    if (leadNumber && !/^NIV-L-\d{6,}$/.test(leadNumber))
      throw fail(400, 'Enter a valid Lead Number');
    const tempPassword = crypto.randomBytes(9).toString('base64url');

    const result = await tx(async (t) => {
      const unit = await t.one(
        `SELECT un.id, un.unit_no, un.project_id, un.status FROM units un
      JOIN projects p ON p.id = un.project_id WHERE un.id = $1 AND un.project_id = $2 AND p.org_id = $3
      FOR UPDATE OF un`,
        [body.unit_id, body.project_id, req.user.org],
      );
      if (!unit) throw fail(400, 'Choose a unit in this project');
      if (unit.status === 'hold')
        throw fail(409, 'Release the unit hold before adding a home owner');
      const booking = await t.one(
        `SELECT id, lead_id, customer_id, booking_origin FROM bookings
      WHERE org_id = $1 AND unit_id = $2 AND status <> 'cancelled' FOR UPDATE`,
        [req.user.org, unit.id],
      );
      if (booking?.customer_id)
        throw fail(409, 'This flat already has a home owner. Edit that account instead.');
      await t.q(`SELECT pg_advisory_xact_lock(hashtext($1)::bigint)`, [`${req.user.org}:${phone}`]);

      let lead = booking
        ? await t.one(`SELECT * FROM leads WHERE id = $1 AND org_id = $2`, [
            booking.lead_id,
            req.user.org,
          ])
        : null;
      if (booking && leadNumber && lead?.lead_number !== leadNumber)
        throw fail(409, 'The flat is already linked to a different Lead Number');
      if (
        booking &&
        !leadNumber &&
        lead?.phone &&
        lead.phone !== phone &&
        lead.email?.toLowerCase() !== email
      ) {
        throw fail(409, 'Enter the booking Lead Number to confirm this owner');
      }
      if (!lead && leadNumber) {
        lead = await t.one(`SELECT * FROM leads WHERE org_id = $1 AND lead_number = $2`, [
          req.user.org,
          leadNumber,
        ]);
        if (!lead) throw fail(404, 'Lead Number not found');
      }
      if (lead?.project_id && lead.project_id !== unit.project_id)
        throw fail(400, 'Lead Number belongs to another project');
      if (!lead) {
        const matches = await t.many(
          `SELECT * FROM leads WHERE org_id = $1 AND phone = $2
        AND (project_id = $3 OR project_id IS NULL) ORDER BY created_at DESC LIMIT 2`,
          [req.user.org, phone, unit.project_id],
        );
        if (matches.length > 1)
          throw fail(409, 'More than one lead has this phone. Enter the correct Lead Number');
        if (
          matches[0] &&
          matches[0].email?.toLowerCase() !== email &&
          matches[0].name?.trim().toLowerCase() !== name.toLowerCase()
        ) {
          throw fail(
            409,
            'This phone belongs to another lead. Enter the Lead Number to confirm the match.',
          );
        }
        lead = matches[0] || null;
      }
      if (!lead) {
        if (
          await t.one(`SELECT 1 FROM leads WHERE org_id = $1 AND phone = $2 AND stage <> 'lost'`, [
            req.user.org,
            phone,
          ])
        ) {
          throw fail(
            409,
            'A lead has this phone in another project. Enter its Lead Number or review the lead first.',
          );
        }
        lead = await t.one(
          `INSERT INTO leads (org_id, project_id, unit_id, name, phone, email, source, stage)
        VALUES ($1,$2,$3,$4,$5,$6,'walk_in','booked') RETURNING *`,
          [req.user.org, unit.project_id, unit.id, name, phone, email],
        );
      }
      if (
        lead.stage === 'lost' &&
        lead.phone &&
        (await t.one(
          `SELECT 1 FROM leads WHERE org_id = $1 AND phone = $2 AND stage <> 'lost' AND id <> $3`,
          [req.user.org, lead.phone, lead.id],
        ))
      ) {
        throw fail(
          409,
          'Another active lead has this phone. Review the Lead Number before adding the owner.',
        );
      }

      let owner = await t.one(
        `SELECT id, role, active FROM users WHERE org_id = $1 AND lower(email) = $2 FOR UPDATE`,
        [req.user.org, email],
      );
      let newLogin = false;
      if (owner && owner.role !== 'customer')
        throw fail(409, 'This email belongs to a staff account');
      if (owner) {
        owner = await t.one(
          `UPDATE users SET name = $2, phone = $3, active = true WHERE id = $1 RETURNING id, name, email, phone, active`,
          [owner.id, name, phone],
        );
      } else {
        owner = await t.one(
          `INSERT INTO users (org_id, role, name, email, phone, password_hash, must_change_password)
        VALUES ($1,'customer',$2,$3,$4,$5,true) RETURNING id, name, email, phone, active`,
          [req.user.org, name, email, phone, await bcrypt.hash(tempPassword, 10)],
        );
        newLogin = true;
      }
      const linkedBooking = booking
        ? await t.one(
            `UPDATE bookings SET customer_id = $2, possession_date = $3, updated_at = now() WHERE id = $1 RETURNING id, booking_origin`,
            [booking.id, owner.id, possessionDate],
          )
        : await t.one(
            `INSERT INTO bookings (org_id, unit_id, lead_id, customer_id, deal_value, status, schedule, booking_date, possession_date, booking_origin, notes)
          VALUES ($1,$2,$3,$4,0, CASE WHEN $5::date <= current_date THEN 'possession' ELSE 'booked' END,
            '[]'::jsonb,$5,$5,'home_owner','Imported home ownership; sale amount not recorded')
          RETURNING id, booking_origin, status`,
            [req.user.org, unit.id, lead.id, owner.id, possessionDate],
          );
      if (!booking)
        await t.q(
          `UPDATE units SET status = $2, hold_by = NULL, hold_until = NULL, updated_at = now() WHERE id = $1`,
          [unit.id, linkedBooking.status === 'possession' ? 'sold' : 'booked'],
        );
      await t.q(
        `UPDATE leads SET stage = 'booked', project_id = COALESCE(project_id, $2), unit_id = $3, updated_at = now() WHERE id = $1`,
        [lead.id, unit.project_id, unit.id],
      );
      await t.q(
        `INSERT INTO lead_events (lead_id, actor_id, kind, body) VALUES ($1,$2,'stage',$3)`,
        [lead.id, req.user.id, `Home owner ${name} linked to ${unit.unit_no}`],
      );
      return {
        ...owner,
        project_id: unit.project_id,
        unit_id: unit.id,
        unit_no: unit.unit_no,
        possession_date: possessionDate,
        booking_id: linkedBooking.id,
        booking_origin: linkedBooking.booking_origin,
        lead_number: lead.lead_number,
        temp_password: newLogin ? tempPassword : null,
      };
    });
    res.status(201).json(result);
  }),
);

r.patch(
  '/homeowners/:id',
  allow('admin'),
  h(async (req, res) => {
    uuid(req.params.id, 'Home owner ID');
    const body = req.body || {};
    if (
      Object.keys(body).some(
        (key) =>
          ![
            'name',
            'phone',
            'email',
            'active',
            'booking_id',
            'possession_date',
            'project_id',
            'unit_id',
          ].includes(key),
      )
    )
      throw fail(400, 'Unsupported home owner field');
    const name =
      body.name === undefined ? null : text(body.name, 'Name', { optional: false, max: 160 });
    const email =
      body.email === undefined ? null : validEmail(body.email, 'Email', { optional: false });
    const phone =
      body.phone === undefined
        ? null
        : normPhone(validPhone(body.phone, 'Phone', { optional: false }));
    if (phone && (phone.length < 10 || phone.length > 15))
      throw fail(400, 'Enter a valid phone number');
    if (body.active !== undefined && typeof body.active !== 'boolean')
      throw fail(400, 'Active must be true or false');
    if (body.booking_id) uuid(body.booking_id, 'Booking ID');
    if (body.project_id || body.unit_id) {
      if (!body.booking_id || !body.project_id || !body.unit_id)
        throw fail(400, 'Select the property, project and flat to update');
      uuid(body.project_id, 'Project ID');
      uuid(body.unit_id, 'Unit ID');
    }
    const possessionDate =
      body.possession_date === undefined
        ? undefined
        : validDate(body.possession_date, 'Possession date', { optional: false }).slice(0, 10);
    const result = await tx(async (t) => {
      const current = await t.one(
        `SELECT id FROM users WHERE id = $1 AND org_id = $2 AND role = 'customer' FOR UPDATE`,
        [req.params.id, req.user.org],
      );
      if (!current) throw fail(404, 'Home owner not found');
      if (
        email &&
        (await t.one(`SELECT 1 FROM users WHERE org_id = $1 AND lower(email) = $2 AND id <> $3`, [
          req.user.org,
          email,
          current.id,
        ]))
      ) {
        throw fail(409, 'An account with this email already exists');
      }
      if (possessionDate !== undefined || body.unit_id) {
        if (!body.booking_id) throw fail(400, 'Select a property to update');
        const property = await t.one(
          `SELECT b.id, b.unit_id, b.lead_id, b.status, b.booking_origin, un.project_id
        FROM bookings b JOIN units un ON un.id = b.unit_id
        WHERE b.id = $1 AND b.org_id = $2 AND b.customer_id = $3 AND b.status <> 'cancelled' FOR UPDATE OF b`,
          [body.booking_id, req.user.org, current.id],
        );
        if (!property) throw fail(404, 'Home owner property not found');
        if (body.unit_id === property.unit_id && body.project_id !== property.project_id)
          throw fail(400, 'Choose a unit in this project');
        if (body.unit_id && body.unit_id !== property.unit_id) {
          if (property.booking_origin !== 'home_owner')
            throw fail(409, 'Recorded sales cannot be moved from the home owner form');
          const nextUnit = await t.one(
            `SELECT un.id, un.status FROM units un JOIN projects p ON p.id = un.project_id
          WHERE un.id = $1 AND un.project_id = $2 AND p.org_id = $3 FOR UPDATE OF un`,
            [body.unit_id, body.project_id, req.user.org],
          );
          if (!nextUnit) throw fail(400, 'Choose a unit in this project');
          if (nextUnit.status === 'hold')
            throw fail(409, 'Release the unit hold before moving a home owner');
          if (
            await t.one(
              `SELECT 1 FROM bookings WHERE org_id = $1 AND unit_id = $2 AND status <> 'cancelled'`,
              [req.user.org, nextUnit.id],
            )
          ) {
            throw fail(409, 'This flat already has a home owner or booking');
          }
          await t.q(`UPDATE bookings SET unit_id = $2 WHERE id = $1`, [property.id, nextUnit.id]);
          await t.q(`UPDATE units SET status = 'available', updated_at = now() WHERE id = $1`, [
            property.unit_id,
          ]);
          await t.q(
            `UPDATE units SET status = $2, hold_by = NULL, hold_until = NULL, updated_at = now() WHERE id = $1`,
            [nextUnit.id, property.status === 'possession' ? 'sold' : 'booked'],
          );
          if (
            !(await t.one(
              `SELECT 1 FROM bookings WHERE lead_id = $1 AND id <> $2 AND status <> 'cancelled'`,
              [property.lead_id, property.id],
            ))
          ) {
            await t.q(
              `UPDATE leads SET project_id = $2, unit_id = $3, updated_at = now() WHERE id = $1`,
              [property.lead_id, body.project_id, nextUnit.id],
            );
          }
        }
        if (possessionDate !== undefined)
          await t.q(`UPDATE bookings SET possession_date = $2, updated_at = now() WHERE id = $1`, [
            property.id,
            possessionDate,
          ]);
      }
      return t.one(
        `UPDATE users SET name = COALESCE($2,name), email = COALESCE($3,email),
      phone = COALESCE($4,phone), active = COALESCE($5,active)
      WHERE id = $1 RETURNING id, name, email, phone, active`,
        [current.id, name, email, phone, body.active ?? null],
      );
    });
    res.json(result);
  }),
);

function defaultsFor(role, p) {
  if (role === 'sales')
    return {
      salary: 25000,
      incentive: { type: 'percent', value: 0.25 },
      target_units: 2,
      availability: 'available',
      ai_twin: { mode: 'away', reply_after_min: 5 },
      ...p,
    };
  if (role === 'broker')
    return { commission: { type: 'percent', value: 2 }, firm: '', rera_agent_no: '', ...p };
  return p;
}

function validateAiTwin(value) {
  record(value, 'AI twin settings');
  const allowed = ['mode', 'reply_after_min'];
  if (Object.keys(value).some((k) => !allowed.includes(k)))
    throw fail(400, 'Unsupported AI twin setting');
  const out = {};
  if (value.mode !== undefined)
    out.mode = oneOf(value.mode, 'AI twin mode', ['off', 'away', 'always'], { optional: false });
  if (value.reply_after_min !== undefined)
    out.reply_after_min = number(value.reply_after_min, 'AI reply delay', {
      min: 0,
      max: 1440,
      integer: true,
      optional: false,
    });
  return out;
}

function validateTeamProfile(role, profile) {
  record(profile, 'Team profile');
  const keys = {
    sales: ['salary', 'target_units', 'incentive', 'availability', 'ai_twin'],
    broker: ['firm', 'rera_agent_no', 'commission', 'salary'],
    maintenance: ['skills', 'salary'],
    admin: ['salary'],
    staff: ['salary', 'department'],
    customer: [],
  }[role];
  if (Object.keys(profile).some((k) => !keys.includes(k)))
    throw fail(400, 'Unsupported field in team profile');
  const out = {};
  if (role !== 'customer' && profile.salary !== undefined)
    out.salary = number(profile.salary, 'Monthly salary', {
      min: 0,
      max: 100_000_000,
      optional: false,
    });
  if (role === 'staff' && profile.department !== undefined)
    out.department = text(profile.department, 'Department', { optional: false, max: 100 });
  if (role === 'sales') {
    if (profile.target_units !== undefined)
      out.target_units = number(profile.target_units, 'Monthly target', {
        min: 0,
        max: 1000,
        integer: true,
        optional: false,
      });
    if (profile.incentive !== undefined)
      out.incentive = validateRate(profile.incentive, 'Incentive');
    if (profile.availability !== undefined)
      out.availability = oneOf(
        profile.availability,
        'Availability',
        ['available', 'busy', 'away'],
        { optional: false },
      );
    if (profile.ai_twin !== undefined) out.ai_twin = validateAiTwin(profile.ai_twin);
  }
  if (role === 'broker') {
    if (profile.firm !== undefined) out.firm = text(profile.firm, 'Firm name', { max: 160 });
    if (profile.rera_agent_no !== undefined)
      out.rera_agent_no = text(profile.rera_agent_no, 'RERA agent number', { max: 100 });
    if (profile.commission !== undefined)
      out.commission = validateRate(profile.commission, 'Commission');
  }
  if (role === 'maintenance' && profile.skills !== undefined) {
    if (!Array.isArray(profile.skills) || profile.skills.length > 30)
      throw fail(400, 'Skills must be a list of at most 30 items');
    out.skills = profile.skills.map((skill, i) =>
      text(skill, `Skill ${i + 1}`, { optional: false, max: 80 }),
    );
  }
  return out;
}

function validateRate(value, label) {
  record(value, label);
  if (Object.keys(value).some((k) => !['type', 'value'].includes(k)))
    throw fail(400, `Unsupported ${label.toLowerCase()} field`);
  return {
    type: oneOf(value.type, `${label} type`, ['percent', 'flat'], { optional: false }),
    value: number(value.value, `${label} value`, {
      min: 0,
      max: value.type === 'flat' ? 1_000_000_000 : 100,
      optional: false,
    }),
  };
}

// ---------- Org settings (admin) ----------
r.put(
  '/org',
  allow('admin'),
  h(async (req, res) => {
    const { name, phone, email, address, rera_promoter, logo_url, settings } = req.body || {};
    const allowed = ['name', 'phone', 'email', 'address', 'rera_promoter', 'logo_url', 'settings'];
    if (Object.keys(req.body || {}).some((k) => !allowed.includes(k)))
      throw fail(400, 'Unsupported organization field');
    const cleanName =
      name === undefined ? null : text(name, 'Company name', { optional: false, max: 160 });
    const cleanPhone = phone === undefined ? null : validPhone(phone, 'Office phone') || null;
    const cleanEmail =
      email === undefined ? null : validEmail(email, 'Office email', { optional: false });
    const cleanAddress = address === undefined ? null : text(address, 'Address', { max: 1000 });
    const cleanRera =
      rera_promoter === undefined
        ? null
        : text(rera_promoter, 'Promoter RERA number', { max: 100 });
    const cleanLogo = logo_url === undefined ? null : text(logo_url, 'Logo URL', { max: 2048 });
    if (cleanLogo) {
      let url;
      try {
        url = new URL(cleanLogo);
      } catch {
        throw fail(400, 'Logo URL must be a valid HTTP or HTTPS URL');
      }
      if (!['http:', 'https:'].includes(url.protocol))
        throw fail(400, 'Logo URL must be a valid HTTP or HTTPS URL');
    }
    const cleanSettings = settings === undefined ? undefined : validateSettings(settings);
    const cur = await one(`SELECT settings FROM orgs WHERE id = $1`, [req.user.org]);
    const o = await one(
      `UPDATE orgs SET name = COALESCE($2,name), phone = COALESCE($3,phone), email = COALESCE($4,email), address = COALESCE($5,address),
                         rera_promoter = COALESCE($6,rera_promoter), logo_url = COALESCE($7,logo_url), settings = $8 WHERE id = $1
                       RETURNING id, name, logo_url, phone, email, address, rera_promoter, settings`,
      [
        req.user.org,
        cleanName,
        cleanPhone,
        cleanEmail,
        cleanAddress,
        cleanRera,
        cleanLogo,
        merge(cur.settings, cleanSettings || {}),
      ],
    );
    o.settings = settingsOf(o);
    res.json(o);
  }),
);

// ---------- Integrations (admin) ----------
r.get(
  '/integrations',
  allow('admin'),
  h(async (req, res) => {
    const org = await one(`SELECT id, bridge_secret FROM orgs WHERE id = $1`, [req.user.org]);
    const numbers = await many(
      `SELECT w.id, w.display, w.phone_number_id, w.waba_id, w.user_id, u.name AS agent FROM wa_numbers w LEFT JOIN users u ON u.id = w.user_id WHERE w.org_id = $1 ORDER BY w.user_id NULLS FIRST`,
      [req.user.org],
    );
    const pages = await many(
      `SELECT id, page_id, page_name, instagram_account_id, (access_token <> '') AS token_configured FROM meta_pages WHERE org_id = $1 ORDER BY page_name, page_id`,
      [req.user.org],
    );
    const origin = workspacePublicUrl();
    const sharedOrigin = config.saasMode ? `https://${config.baseDomain}` : null;
    res.json({
      leadsathi: {
        webhook_url: `${origin}/bridge/leadsathi/${org.id}?secret=${encodeURIComponent(org.bridge_secret)}`,
      },
      whatsapp: {
        webhook_url: `${origin}/webhooks/whatsapp`,
        shared_webhook_url: sharedOrigin && `${sharedOrigin}/webhooks/whatsapp`,
        verify_token: config.meta.verifyToken,
        webhook_enabled: config.meta.whatsappWebhookEnabled,
        numbers,
      },
      meta: {
        webhook_url: `${origin}/webhooks/meta`,
        shared_webhook_url: sharedOrigin && `${sharedOrigin}/webhooks/meta`,
        verify_token: config.meta.verifyToken,
        app_secret_configured: Boolean(config.meta.appSecret),
        pages,
        visit_reminder_template_configured: Boolean(config.meta.visitReminderTemplate),
        visit_reminder_template: config.meta.visitReminderTemplate || null,
        visit_reminder_template_language: config.meta.visitReminderTemplateLang,
      },
    });
  }),
);

/** Connect a Facebook Page for Lead Ads. The page token is write-only after saving. */
r.post(
  '/integrations/meta-pages',
  allow('admin'),
  h(async (req, res) => {
    const pageId = text(req.body?.page_id, 'Facebook Page ID', { optional: false, max: 100 });
    const pageName = req.body?.page_name
      ? text(req.body.page_name, 'Page name', { max: 160 })
      : null;
    const instagramAccountId = req.body?.instagram_account_id
      ? text(req.body.instagram_account_id, 'Instagram account ID', { max: 100 })
      : null;
    const accessToken = text(req.body?.access_token, 'Page access token', {
      optional: false,
      max: 4096,
    });
    const row = await one(
      `INSERT INTO meta_pages (org_id, page_id, page_name, instagram_account_id, access_token)
    VALUES ($1,$2,$3,$4,$5) ON CONFLICT (page_id) DO UPDATE SET org_id=EXCLUDED.org_id, page_name=EXCLUDED.page_name,
    instagram_account_id=EXCLUDED.instagram_account_id, access_token=EXCLUDED.access_token
    WHERE meta_pages.org_id = EXCLUDED.org_id RETURNING id, page_id, page_name, instagram_account_id`,
      [req.user.org, pageId, pageName, instagramAccountId, accessToken],
    );
    if (!row) throw fail(409, 'This Facebook Page is already connected to another company.');
    res.json(row);
  }),
);
r.delete(
  '/integrations/meta-pages/:id',
  allow('admin'),
  h(async (req, res) => {
    uuid(req.params.id, 'Meta Page connection ID');
    await q(`DELETE FROM meta_pages WHERE id=$1 AND org_id=$2`, [req.params.id, req.user.org]);
    res.sendStatus(204);
  }),
);

/** Register a WhatsApp number (from Meta → WhatsApp Manager → Phone numbers). user_id empty = builder's main number. */
r.post(
  '/integrations/whatsapp',
  allow('admin'),
  h(async (req, res) => {
    const { phone_number_id, access_token, display, user_id, waba_id } = req.body || {};
    const phoneNumberId = text(phone_number_id, 'WhatsApp phone number ID', {
      optional: false,
      max: 160,
    });
    const accessToken = text(access_token, 'WhatsApp access token', { optional: false, max: 4096 });
    const cleanDisplay =
      display === undefined || display === null || display === ''
        ? null
        : text(display, 'WhatsApp display name', { max: 160 });
    const cleanWaba =
      waba_id === undefined || waba_id === null || waba_id === ''
        ? null
        : text(waba_id, 'WhatsApp Business account ID', { max: 160 });
    if (user_id) {
      uuid(user_id, 'Team member ID');
      await assertOrgUser(user_id, req.user.org, ['sales']);
    }
    const row = await one(
      `INSERT INTO wa_numbers (org_id, user_id, phone_number_id, waba_id, display, access_token) VALUES ($1,$2,$3,$4,$5,$6)
                         ON CONFLICT (phone_number_id) DO UPDATE SET user_id = EXCLUDED.user_id, waba_id = EXCLUDED.waba_id, display = EXCLUDED.display, access_token = EXCLUDED.access_token
                         WHERE wa_numbers.org_id = EXCLUDED.org_id
                         RETURNING id, display, phone_number_id, user_id`,
      [req.user.org, user_id || null, phoneNumberId, cleanWaba, cleanDisplay, accessToken],
    );
    if (!row)
      throw fail(409, 'This WhatsApp number is already registered to another organization.');
    res.json(row);
  }),
);
r.delete(
  '/integrations/whatsapp/:id',
  allow('admin'),
  h(async (req, res) => {
    uuid(req.params.id, 'WhatsApp number ID');
    await q(`DELETE FROM wa_numbers WHERE id = $1 AND org_id = $2`, [req.params.id, req.user.org]);
    res.sendStatus(204);
  }),
);
r.post(
  '/integrations/rotate-secret',
  allow('admin'),
  h(async (req, res) => {
    await q(`UPDATE orgs SET bridge_secret = encode(gen_random_bytes(18), 'hex') WHERE id = $1`, [
      req.user.org,
    ]);
    res.sendStatus(204);
  }),
);

export default r;
