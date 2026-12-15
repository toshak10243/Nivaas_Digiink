// Background jobs, every minute: AI twin take-overs, lead re-routing, expired holds, ticket SLA alerts.
import { many, one, q, runWithTenant, tenantStorage } from '../db.js';
import { getActivePool } from '../lib/tenant-db.js';
import {
  catalogWorkspaces,
  forWorkspaceBatches,
  workspaceCanAutomate,
} from '../lib/tenant-catalog.js';
import { reply } from './twin.js';
import { reassignStale } from './routing.js';
import { notify } from './notify.js';
import { settingsOf } from '../settings.js';
import { sendEmail } from './mailer.js';
import { config } from '../config.js';
import * as meta from './meta.js';
import { visitReminderTemplateValues } from './visit-reminder.js';

const paymentAlertsCheckedOn = new Map();
const escapeHtml = (value) =>
  String(value || '').replace(
    /[&<>"']/g,
    (character) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character],
  );

async function twinTakeovers() {
  const due =
    await many(`SELECT id FROM chats WHERE ai_enabled AND pending_ai_at IS NOT NULL AND pending_ai_at <= now()
                          AND (last_agent_at IS NULL OR last_agent_at < last_customer_at)`);
  for (const c of due) await reply(c.id).catch((e) => console.error('[twin]', e.message));
}

async function expireHolds() {
  const rows =
    await many(`UPDATE units SET status = 'available', hold_by = NULL, hold_until = NULL, updated_at = now()
                           WHERE status = 'hold' AND hold_until < now() RETURNING unit_no, hold_by, project_id`);
  for (const u of rows)
    if (u.hold_by) {
      const p = (await many(`SELECT org_id FROM projects WHERE id = $1`, [u.project_id]))[0];
      await notify(
        p.org_id,
        u.hold_by,
        'inventory',
        `Your hold on ${u.unit_no} expired. The unit is available again.`,
        '/inventory',
      );
    }
}

async function ticketSla() {
  const late =
    await many(`UPDATE tickets SET sla_alerted = true WHERE status IN ('open','in_progress') AND sla_due_at < now() AND NOT sla_alerted
                           RETURNING id, org_id, number, title, assigned_to`);
  for (const t of late) {
    await notify(
      t.org_id,
      null,
      'ticket',
      `SLA missed: ticket #${t.number} "${t.title}"`,
      `/tickets/${t.id}`,
    );
    if (t.assigned_to)
      await notify(
        t.org_id,
        t.assigned_to,
        'ticket',
        `Overdue: ticket #${t.number} "${t.title}"`,
        `/tickets/${t.id}`,
      );
  }
}

export async function financeEmiReminders() {
  const rows =
    await many(`SELECT fi.id AS installment_id,fi.due_date::text AS due_date,fi.amount_due,
      f.id AS loan_id,f.org_id,f.customer_id,f.applicant_name,f.applicant_phone,f.whatsapp_consent,
      customer.email AS customer_email,customer.active AS customer_active,
      u.unit_no,
      CASE WHEN fi.due_date < (now() at time zone 'Asia/Kolkata')::date THEN 'overdue'
           WHEN fi.due_date = (now() at time zone 'Asia/Kolkata')::date + 1 THEN 'before_1'
           ELSE 'before_3' END AS kind
    FROM finance_installments fi JOIN finance_loans f ON f.id=fi.loan_id
    JOIN bookings b ON b.id=f.booking_id JOIN units u ON u.id=b.unit_id
    JOIN users customer ON customer.id=f.customer_id
    LEFT JOIN LATERAL (SELECT sum(a.principal_amount+a.interest_amount) AS paid
      FROM finance_allocations a WHERE a.installment_id=fi.id
        AND NOT EXISTS (SELECT 1 FROM finance_receipt_reversals rv WHERE rv.receipt_id=a.receipt_id)) allocations ON true
    LEFT JOIN LATERAL (SELECT sum(w.interest_amount) AS waived
      FROM finance_waiver_allocations w WHERE w.installment_id=fi.id
        AND NOT EXISTS (SELECT 1 FROM finance_receipt_reversals rv WHERE rv.closure_id=w.closure_id)) waivers ON true
    WHERE f.status='active' AND fi.amount_due-COALESCE(allocations.paid,0)-COALESCE(waivers.waived,0)>0 AND
      (fi.due_date < (now() at time zone 'Asia/Kolkata')::date OR
       fi.due_date IN ((now() at time zone 'Asia/Kolkata')::date+1,(now() at time zone 'Asia/Kolkata')::date+3))
    ORDER BY fi.due_date,fi.id LIMIT 300`);
  for (const item of rows) {
    const inApp = await one(
      `INSERT INTO finance_reminder_deliveries (org_id,installment_id,kind,channel,status)
      VALUES ($1,$2,$3,'in_app','sent') ON CONFLICT (installment_id,kind,channel) DO NOTHING RETURNING id`,
      [item.org_id, item.installment_id, item.kind],
    );
    if (inApp) {
      if (item.kind === 'overdue')
        await notify(
          item.org_id,
          null,
          'payment',
          `Overdue EMI: ${item.applicant_name} · ${item.unit_no} · ₹${Number(item.amount_due).toLocaleString('en-IN')}`,
          `/finance/${item.loan_id}`,
        );
      await notify(
        item.org_id,
        item.customer_id,
        'payment',
        `${item.kind === 'overdue' ? 'Overdue' : 'Upcoming'} EMI for ${item.unit_no}: ₹${Number(item.amount_due).toLocaleString('en-IN')} due ${item.due_date}.`,
        '/finance-portal',
      );
    }
    const emailReservation = await one(
      `INSERT INTO finance_reminder_deliveries (org_id,installment_id,kind,channel,status)
      VALUES ($1,$2,$3,'email','sending') ON CONFLICT (installment_id,kind,channel)
      DO UPDATE SET status='sending',error=NULL,updated_at=now()
      WHERE finance_reminder_deliveries.status='failed'
        AND finance_reminder_deliveries.updated_at < now()-interval '1 hour' RETURNING id`,
      [item.org_id, item.installment_id, item.kind],
    );
    if (emailReservation) {
      try {
        if (!item.customer_active || !item.customer_email) {
          await q(
            `UPDATE finance_reminder_deliveries SET status='skipped',error=$2,updated_at=now() WHERE id=$1`,
            [
              emailReservation.id,
              !item.customer_active ? 'Customer login is inactive' : 'No customer email',
            ],
          );
        } else {
          if (!config.smtp.host || !config.smtp.user || !config.smtp.pass)
            throw new Error('SMTP is not configured for EMI reminders');
          const amount = `INR ${Number(item.amount_due).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
          const subject =
            item.kind === 'overdue'
              ? `Overdue EMI for ${item.unit_no}`
              : `EMI reminder for ${item.unit_no}`;
          const timing = item.kind === 'overdue' ? 'is overdue' : `is due on ${item.due_date}`;
          const sent = await sendEmail({
            to: item.customer_email,
            subject,
            text: `Hello ${item.applicant_name},\n\nYour EMI of ${amount} for flat ${item.unit_no} ${timing}. Sign in to Nivaas and open My EMIs for your schedule and receipts.${item.kind === 'overdue' ? ' A late fee may apply.' : ''}\n\nNivaas`,
          });
          if (!sent?.ok || sent.simulated)
            throw new Error(sent?.error || 'SMTP did not send the EMI reminder');
          await q(
            `UPDATE finance_reminder_deliveries SET status='sent',external_id=$2,updated_at=now() WHERE id=$1`,
            [emailReservation.id, sent.messageId || null],
          );
        }
      } catch (error) {
        await q(
          `UPDATE finance_reminder_deliveries SET status='failed',error=$2,updated_at=now() WHERE id=$1`,
          [emailReservation.id, String(error.message).slice(0, 1000)],
        );
        await notify(
          item.org_id,
          null,
          'payment',
          `EMI email reminder failed for ${item.unit_no}: ${String(error.message).slice(0, 220)}`,
          `/finance/${item.loan_id}`,
        );
      }
    }
    const reservation = await one(
      `INSERT INTO finance_reminder_deliveries (org_id,installment_id,kind,channel,status)
      VALUES ($1,$2,$3,'whatsapp','sending') ON CONFLICT (installment_id,kind,channel)
      DO UPDATE SET status='sending',error=NULL,updated_at=now()
      WHERE finance_reminder_deliveries.status='failed'
        AND finance_reminder_deliveries.updated_at < now()-interval '1 hour' RETURNING id`,
      [item.org_id, item.installment_id, item.kind],
    );
    if (!reservation) continue;
    try {
      if (!item.whatsapp_consent || !item.applicant_phone) {
        await q(
          `UPDATE finance_reminder_deliveries SET status='skipped',error=$2,updated_at=now() WHERE id=$1`,
          [
            reservation.id,
            !item.whatsapp_consent
              ? 'Customer has not opted in to WhatsApp reminders'
              : 'No customer phone',
          ],
        );
        continue;
      }
      const templateName =
        item.kind === 'overdue' ? config.meta.emiOverdueTemplate : config.meta.emiReminderTemplate;
      if (!templateName)
        throw new Error(
          'Configure an approved WA_EMI_REMINDER_TEMPLATE and WA_EMI_OVERDUE_TEMPLATE',
        );
      const waNumber = await one(
        `SELECT * FROM wa_numbers WHERE org_id=$1 ORDER BY created_at,id LIMIT 1`,
        [item.org_id],
      );
      if (!waNumber) throw new Error('No WhatsApp number is configured');
      const templates = await meta.listTemplates(waNumber);
      const approved = templates.find(
        (row) =>
          row.name === templateName &&
          row.language === config.meta.emiTemplateLang &&
          String(row.status).toUpperCase() === 'APPROVED',
      );
      if (!approved) throw new Error('The EMI reminder template is not approved for this language');
      const response = await meta.sendApprovedTemplate(
        waNumber,
        meta.normPhone(item.applicant_phone),
        approved.name,
        approved.language,
        [item.applicant_name, item.unit_no, item.due_date, Number(item.amount_due).toFixed(2)],
      );
      await q(
        `UPDATE finance_reminder_deliveries SET status='sent',external_id=$2,updated_at=now() WHERE id=$1`,
        [reservation.id, response?.messages?.[0]?.id || null],
      );
    } catch (error) {
      await q(
        `UPDATE finance_reminder_deliveries SET status='failed',error=$2,updated_at=now() WHERE id=$1`,
        [reservation.id, String(error.message).slice(0, 1000)],
      );
      await notify(
        item.org_id,
        null,
        'payment',
        `EMI WhatsApp reminder failed for ${item.unit_no}: ${String(error.message).slice(0, 220)}`,
        `/finance/${item.loan_id}`,
      );
    }
  }
}

async function buyerPaymentDeadlines() {
  const workspace = tenantStorage.getStore()?.tenant?.id || 'standalone';
  const todayRow = await one(`SELECT CURRENT_DATE::text AS today`);
  if (paymentAlertsCheckedOn.get(workspace) === todayRow.today) return;
  const today = new Date(`${todayRow.today}T00:00:00.000Z`);
  const bookings = await many(`SELECT b.id, b.org_id, b.customer_id, b.schedule,
      u.unit_no, p.name AS project_name,
      COALESCE((SELECT sum(pay.amount) FROM payments pay WHERE pay.booking_id = b.id), 0) AS amount_paid
    FROM bookings b JOIN units u ON u.id = b.unit_id JOIN projects p ON p.id = u.project_id
    WHERE b.status <> 'cancelled' AND b.customer_id IS NOT NULL`);
  for (const booking of bookings) {
    const schedule = Array.isArray(booking.schedule) ? booking.schedule : [];
    let remainingPaid = Number(booking.amount_paid || 0);
    for (const installment of schedule) {
      const amount = Number(installment.amount || 0);
      const received = Math.min(amount, Math.max(remainingPaid, 0));
      remainingPaid -= received;
      const balance = Math.max(0, amount - received);
      const dueOn = typeof installment.due === 'string' ? installment.due.trim() : '';
      if (!booking.customer_id || balance <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(dueOn)) continue;
      const dueDate = new Date(`${dueOn}T00:00:00.000Z`);
      if (Number.isNaN(dueDate.getTime()) || dueDate.toISOString().slice(0, 10) !== dueOn) continue;
      const daysUntilDue = Math.round((dueDate - today) / 86400000);
      if (daysUntilDue > 3) continue;
      const dueLabel = dueDate.toLocaleDateString('en-IN', {
        timeZone: 'Asia/Kolkata',
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      });
      const timing =
        daysUntilDue < 0
          ? 'is overdue'
          : daysUntilDue === 0
            ? 'is due today'
            : `is due in ${daysUntilDue} day${daysUntilDue === 1 ? '' : 's'}`;
      const body = `${installment.milestone || 'Payment installment'} for ${booking.unit_no} (${booking.project_name}) ${timing}: ₹${Math.round(balance).toLocaleString('en-IN')} · due ${dueLabel}.`;
      const alreadySent = await one(
        `SELECT id FROM notifications WHERE org_id = $1 AND user_id = $2 AND kind = 'payment' AND body = $3 AND link = '/portal' LIMIT 1`,
        [booking.org_id, booking.customer_id, body],
      );
      if (!alreadySent)
        await notify(booking.org_id, booking.customer_id, 'payment', body, '/portal');
    }
  }
  paymentAlertsCheckedOn.set(workspace, todayRow.today);
}

export async function siteVisitReminders(now = Date.now()) {
  const visits = await many(
    `SELECT v.id, v.org_id, v.lead_id, v.agent_id, v.scheduled_at, v.status,
      l.name AS customer_name, l.phone, l.whatsapp_consent, p.name AS project_name, p.location AS project_address, p.map_url, o.settings,
      (SELECT b.customer_id FROM bookings b WHERE b.org_id = v.org_id AND b.lead_id = v.lead_id
        AND b.status <> 'cancelled' AND b.customer_id IS NOT NULL ORDER BY b.created_at DESC LIMIT 1) AS customer_id
    FROM site_visits v JOIN leads l ON l.id = v.lead_id JOIN orgs o ON o.id = v.org_id
    LEFT JOIN projects p ON p.id = v.project_id
    WHERE v.status IN ('scheduled','confirmed') AND v.scheduled_at > $1::timestamptz
      AND v.scheduled_at <= $1::timestamptz + interval '8 days'`,
    [new Date(now)],
  );
  for (const visit of visits) {
    const hours = settingsOf({ settings: visit.settings }).visits.reminder_hours || [];
    const scheduled = new Date(visit.scheduled_at).getTime();
    for (const hoursBefore of hours) {
      const dueAt = scheduled - Number(hoursBefore) * 60 * 60 * 1000;
      if (dueAt > now || dueAt <= now - 2 * 60 * 1000) continue;
      const when = new Date(visit.scheduled_at).toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata',
        dateStyle: 'medium',
        timeStyle: 'short',
      });
      const period =
        hoursBefore >= 24
          ? `${hoursBefore / 24} day${hoursBefore === 24 ? '' : 's'}`
          : `${hoursBefore} hours`;
      const link = '/visits';
      const staffBody = `Site visit reminder (${period}): ${visit.customer_name || 'Client'} · ${visit.project_name || 'Project'} · ${when}.`;
      const staff = visit.agent_id
        ? [visit.agent_id]
        : (
            await many(`SELECT id FROM users WHERE org_id = $1 AND role = 'admin' AND active`, [
              visit.org_id,
            ])
          ).map((row) => row.id);
      for (const userId of staff) {
        const exists = await one(
          `SELECT id FROM notifications WHERE org_id = $1 AND user_id = $2 AND kind = 'visit' AND body = $3 AND link = $4 LIMIT 1`,
          [visit.org_id, userId, staffBody, link],
        );
        if (!exists) await notify(visit.org_id, userId, 'visit', staffBody, link);
      }
      if (visit.customer_id) {
        const address =
          visit.project_address || 'Please contact the sales team for the site address';
        const map =
          visit.map_url ||
          (visit.project_address
            ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(visit.project_address)}`
            : 'Please contact the sales team for directions');
        const buyerBody = `Reminder: your site visit${visit.project_name ? ` to ${visit.project_name}` : ''} is in ${period}, on ${when}. Address: ${address}. Map: ${map}`;
        const exists = await one(
          `SELECT id FROM notifications WHERE org_id = $1 AND user_id = $2 AND kind = 'visit' AND body = $3 AND link = '/portal' LIMIT 1`,
          [visit.org_id, visit.customer_id, buyerBody],
        );
        if (!exists) await notify(visit.org_id, visit.customer_id, 'visit', buyerBody, '/portal');
      }
      await sendVisitReminderWhatsApp(visit, hoursBefore, when, period, now);
    }
  }
}

async function sendVisitReminderWhatsApp(visit, hoursBefore, when, period, now) {
  const reservation = await one(
    `INSERT INTO visit_reminder_deliveries (org_id,visit_id,hours_before,channel,status)
    VALUES ($1,$2,$3,'whatsapp','sending') ON CONFLICT (visit_id,hours_before,channel) DO NOTHING RETURNING id`,
    [visit.org_id, visit.id, Number(hoursBefore)],
  );
  if (!reservation) return;
  const finish = async (status, error = null, externalId = null) =>
    one(
      `UPDATE visit_reminder_deliveries SET status=$2,error=$3,external_id=$4,updated_at=now() WHERE id=$1 RETURNING id`,
      [reservation.id, status, error ? String(error).slice(0, 1000) : null, externalId],
    );
  try {
    if (!visit.phone || visit.whatsapp_consent !== 'opted_in') {
      await finish(
        'skipped',
        !visit.phone ? 'Lead has no phone number.' : 'Customer WhatsApp consent is not opted in.',
      );
      return;
    }
    const number = await one(
      `SELECT * FROM wa_numbers WHERE org_id=$1 AND (user_id=$2 OR user_id IS NULL)
      ORDER BY (user_id=$2) DESC NULLS LAST, created_at, id LIMIT 1`,
      [visit.org_id, visit.agent_id],
    );
    if (!number)
      throw new Error('No WhatsApp number is configured for this organization or assigned agent.');
    const chat = await one(
      `INSERT INTO chats (org_id,lead_id,wa_number_id,agent_id,last_customer_at)
      VALUES ($1,$2,$3,$4,NULL) ON CONFLICT (lead_id,wa_number_id) DO UPDATE SET agent_id=COALESCE(chats.agent_id,EXCLUDED.agent_id) RETURNING *`,
      [visit.org_id, visit.lead_id, number.id, visit.agent_id],
    );
    const address = visit.project_address || 'Please contact the sales team for the site address';
    const mapLink =
      visit.map_url ||
      (visit.project_address
        ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(visit.project_address)}`
        : 'Please contact the sales team for directions');
    const body = `Reminder: your site visit${visit.project_name ? ` at ${visit.project_name}` : ''} is in ${period}, on ${when}. Address: ${address}. Map: ${mapLink}`;
    const age = chat.last_customer_at ? now - new Date(chat.last_customer_at) : Infinity;
    const withinWindow = age >= 0 && age <= 24 * 3600e3;
    let response;
    let storedBody = body;
    if (withinWindow) {
      response = await meta.sendText(number, meta.normPhone(visit.phone), body);
    } else {
      if (!config.meta.visitReminderTemplate)
        throw new Error(
          'Set WA_VISIT_REMINDER_TEMPLATE to an approved reminder template before sending outside the 24-hour customer-service window.',
        );
      const templates = await meta.listTemplates(number);
      const template = templates.find(
        (item) =>
          item.name === config.meta.visitReminderTemplate &&
          item.language === config.meta.visitReminderTemplateLang &&
          String(item.status).toUpperCase() === 'APPROVED',
      );
      if (!template)
        throw new Error(
          'The configured site visit reminder template is not approved for the selected language.',
        );
      const templateBody =
        (template.components || []).find(
          (component) => String(component.type).toUpperCase() === 'BODY',
        )?.text || '';
      const values = [
        visit.customer_name || 'Customer',
        visit.project_name || 'property',
        when,
        address,
        mapLink,
      ];
      const rendered = visitReminderTemplateValues(templateBody, values);
      response = await meta.sendApprovedTemplate(
        number,
        meta.normPhone(visit.phone),
        template.name,
        template.language,
        rendered.parameters,
      );
      storedBody = `[Template: ${template.name}] ${rendered.preview}`;
    }
    const externalId = response?.messages?.[0]?.id || null;
    await one(
      `INSERT INTO chat_messages (chat_id,sender,body,ext_id,delivery_status,status_updated_at)
      VALUES ($1,'agent',$2,$3,'accepted',now()) ON CONFLICT (ext_id) WHERE ext_id IS NOT NULL DO NOTHING RETURNING id`,
      [chat.id, storedBody, externalId],
    );
    await q(`UPDATE chats SET last_agent_at=now(),pending_ai_at=NULL WHERE id=$1`, [chat.id]);
    await finish('accepted', null, externalId);
  } catch (error) {
    await finish('failed', error.message);
    await notify(
      visit.org_id,
      visit.agent_id || null,
      'visit',
      `WhatsApp reminder failed for ${visit.customer_name || 'a customer'}: ${String(error.message).slice(0, 300)}`,
      '/visits',
    );
    console.error(`[visit reminder] ${visit.id}: ${error.message}`);
  }
}

async function previousMonthAdminReports() {
  if (!config.smtp.host || !config.smtp.user) return;
  const day = await one(`SELECT CURRENT_DATE::text AS today`);
  if (day.today.slice(-2) !== '01') return;
  const reportMonth = new Date(`${day.today}T00:00:00Z`);
  reportMonth.setUTCMonth(reportMonth.getUTCMonth() - 1);
  const monthStart = reportMonth.toISOString().slice(0, 7) + '-01';
  const monthEnd = day.today;
  const orgs = await many(`SELECT id,name FROM orgs ORDER BY name`);
  for (const org of orgs) {
    const admins = await many(
      `SELECT id,name,email FROM users WHERE org_id=$1 AND role='admin' AND active AND email IS NOT NULL`,
      [org.id],
    );
    if (!admins.length) continue;
    const [leads, visits, sales, collections, topSource] = await Promise.all([
      one(
        `SELECT count(*)::int AS total FROM leads WHERE org_id=$1 AND created_at >= $2::date AND created_at < $3::date`,
        [org.id, monthStart, monthEnd],
      ),
      one(
        `SELECT count(*) FILTER (WHERE status IN ('scheduled','confirmed','done'))::int AS scheduled,count(*) FILTER (WHERE status='done')::int AS completed FROM site_visits WHERE org_id=$1 AND scheduled_at >= $2::date AND scheduled_at < $3::date`,
        [org.id, monthStart, monthEnd],
      ),
      one(
        `SELECT count(*)::int AS units,coalesce(sum(deal_value),0) AS value FROM bookings WHERE org_id=$1 AND status<>'cancelled' AND booking_date >= $2::date AND booking_date < $3::date`,
        [org.id, monthStart, monthEnd],
      ),
      one(
        `SELECT coalesce(sum(p.amount),0) AS value FROM payments p JOIN bookings b ON b.id=p.booking_id WHERE b.org_id=$1 AND b.status<>'cancelled' AND p.paid_on >= $2::date AND p.paid_on < $3::date`,
        [org.id, monthStart, monthEnd],
      ),
      one(
        `SELECT source,count(*)::int AS leads FROM leads WHERE org_id=$1 AND created_at >= $2::date AND created_at < $3::date GROUP BY source ORDER BY leads DESC LIMIT 1`,
        [org.id, monthStart, monthEnd],
      ),
    ]);
    const monthLabel = reportMonth.toLocaleDateString('en-IN', {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    });
    for (const admin of admins) {
      const reserved = await one(
        `INSERT INTO monthly_report_deliveries (org_id,report_month,admin_id,status)
        VALUES ($1,$2::date,$3,'sending') ON CONFLICT (org_id,report_month,admin_id) DO UPDATE SET status='sending',updated_at=now()
        WHERE monthly_report_deliveries.status='sending' AND monthly_report_deliveries.updated_at < now() - interval '15 minutes' RETURNING admin_id`,
        [org.id, monthStart, admin.id],
      );
      if (!reserved) continue;
      const html = `<h2>${escapeHtml(org.name)} — ${monthLabel} performance report</h2><p>Hi ${escapeHtml(admin.name || 'Admin')}, here is your previous-month summary.</p>
        <table cellpadding="8" cellspacing="0" border="1" style="border-collapse:collapse"><tr><th>Metric</th><th>Result</th></tr>
        <tr><td>New leads</td><td>${leads.total}</td></tr><tr><td>Site visits scheduled</td><td>${visits.scheduled}</td></tr>
        <tr><td>Visits completed</td><td>${visits.completed}</td></tr><tr><td>Sales</td><td>${sales.units} units · ₹${Number(sales.value).toLocaleString('en-IN')}</td></tr>
        <tr><td>Collections</td><td>₹${Number(collections.value).toLocaleString('en-IN')}</td></tr><tr><td>Top lead source</td><td>${escapeHtml(topSource?.source || 'No leads')}${topSource ? ` (${topSource.leads})` : ''}</td></tr></table>`;
      const sent = await sendEmail({
        to: admin.email,
        subject: `${org.name}: ${monthLabel} CRM report`,
        html,
      });
      if (sent.ok && !sent.simulated)
        await q(
          `UPDATE monthly_report_deliveries SET status='sent',sent_at=now(),updated_at=now() WHERE org_id=$1 AND report_month=$2::date AND admin_id=$3`,
          [org.id, monthStart, admin.id],
        );
      else {
        await q(
          `DELETE FROM monthly_report_deliveries WHERE org_id=$1 AND report_month=$2::date AND admin_id=$3`,
          [org.id, monthStart, admin.id],
        );
        console.error(
          `[monthly report] Delivery to ${admin.email} for ${org.name} was not confirmed${sent.error ? `: ${sent.error}` : ''}`,
        );
      }
    }
  }
}

async function runWorkspaceJobs(tenant) {
  return runWithTenant(tenant, async () => {
    const client = await getActivePool().connect();
    let locked = false;
    let releaseError;
    try {
      const result = await client.query(
        "SELECT pg_try_advisory_lock(hashtext('nivaas:scheduled-jobs')) AS locked",
      );
      locked = result.rows[0].locked;
      if (!locked) return;
      for (const job of [
        twinTakeovers,
        reassignStale,
        expireHolds,
        ticketSla,
        buyerPaymentDeadlines,
        financeEmiReminders,
        siteVisitReminders,
        previousMonthAdminReports,
      ]) {
        try {
          await job();
        } catch (error) {
          console.error('[job]', tenant?.slug || 'standalone', job.name, error.message);
        }
      }
    } finally {
      if (locked) {
        try {
          await client.query("SELECT pg_advisory_unlock(hashtext('nivaas:scheduled-jobs'))");
        } catch (error) {
          releaseError = error;
        }
      }
      client.release(releaseError);
    }
  });
}

export async function runScheduledJobs() {
  const workspaces = config.saasMode
    ? (await catalogWorkspaces()).filter(workspaceCanAutomate)
    : [null];
  const active = new Set(workspaces.map((tenant) => tenant?.id || 'standalone'));
  for (const key of paymentAlertsCheckedOn.keys())
    if (!active.has(key)) paymentAlertsCheckedOn.delete(key);
  await forWorkspaceBatches(workspaces, async (tenant) => {
    try {
      await runWorkspaceJobs(tenant);
    } catch (error) {
      console.error(
        '[job] Workspace scheduler failed:',
        tenant?.slug || 'standalone',
        error.message,
      );
    }
  });
}

export function startJobs() {
  let stopped = false;
  let running = false;
  const run = async () => {
    if (stopped || running) return;
    running = true;
    try {
      await runScheduledJobs();
    } catch (error) {
      console.error('[job] Could not load the workspace catalog:', error.message);
    } finally {
      running = false;
    }
  };
  const interval = setInterval(run, 60 * 1000);
  const initial = setTimeout(run, 5000);
  return () => {
    stopped = true;
    clearInterval(interval);
    clearTimeout(initial);
  };
}
