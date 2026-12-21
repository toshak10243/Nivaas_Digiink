import { many, one, q, tx } from '../db.js';
import { config } from '../config.js';
import { notify } from './notify.js';
import { sendEmail } from './mailer.js';
import * as meta from './meta.js';

async function claim(item, channel) {
  return one(
    `INSERT INTO finance_reminder_deliveries
    (org_id,installment_id,kind,channel,status,attempt_id)
    VALUES ($1,$2,$3,$4,'reserved',gen_random_uuid())
    ON CONFLICT (installment_id,kind,channel) DO UPDATE
      SET status='reserved',error=NULL,attempt_id=gen_random_uuid(),updated_at=now()
    WHERE (finance_reminder_deliveries.status='failed'
        AND finance_reminder_deliveries.updated_at < now()-interval '1 hour')
      OR (finance_reminder_deliveries.status='reserved'
        AND finance_reminder_deliveries.updated_at < now()-interval '15 minutes')
    RETURNING id,attempt_id`,
    [item.org_id, item.installment_id, item.kind, channel],
  );
}

async function finish(reservation, status, error = null, externalId = null) {
  await q(
    `UPDATE finance_reminder_deliveries SET status=$3,error=$4,external_id=$5,updated_at=now()
    WHERE id=$1 AND attempt_id=$2`,
    [reservation.id, reservation.attempt_id, status, error, externalId],
  );
}

async function startSend(reservation) {
  const row = await one(
    `UPDATE finance_reminder_deliveries SET status='sending',updated_at=now()
    WHERE id=$1 AND attempt_id=$2 AND status='reserved' RETURNING id`,
    [reservation.id, reservation.attempt_id],
  );
  if (!row) throw new Error('Reminder reservation is no longer active');
}

/** A reserved attempt is safe to reclaim; a started send needs human reconciliation. */
export async function financeEmiReminders() {
  const abandoned = await many(`UPDATE finance_reminder_deliveries
    SET status='uncertain',error='Delivery interrupted. Check provider history before retrying.',updated_at=now()
    WHERE status='sending' AND updated_at < now()-interval '15 minutes' RETURNING org_id,channel`);
  for (const org of new Set(abandoned.map((item) => item.org_id)))
    await notify(
      org,
      null,
      'payment',
      'An EMI reminder has an uncertain delivery status. Review it in Finance before retrying.',
      '/finance',
    );

  // Filter actionable channels BEFORE limiting: completed older installments cannot starve later ones.
  const rows = await many(`WITH eligible AS (
    SELECT fi.id AS installment_id,fi.due_date::text AS due_date,
      fi.amount_due-COALESCE(allocations.paid,0)-COALESCE(waivers.waived,0) AS outstanding,
      f.id AS loan_id,f.org_id,f.customer_id,f.applicant_name,f.applicant_phone,f.whatsapp_consent,
      customer.email AS customer_email,customer.active AS customer_active,u.unit_no,
      CASE WHEN fi.due_date < (now() at time zone 'Asia/Kolkata')::date THEN 'overdue'
        WHEN fi.due_date = (now() at time zone 'Asia/Kolkata')::date+1 THEN 'before_1'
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
    WHERE f.status='active' AND b.status<>'cancelled'
      AND fi.amount_due-COALESCE(allocations.paid,0)-COALESCE(waivers.waived,0)>0
      AND (fi.due_date < (now() at time zone 'Asia/Kolkata')::date
        OR fi.due_date IN ((now() at time zone 'Asia/Kolkata')::date+1,(now() at time zone 'Asia/Kolkata')::date+3))
  ) SELECT e.* FROM eligible e WHERE EXISTS (
    SELECT 1 FROM (VALUES ('in_app'),('email'),('whatsapp')) channels(channel)
    LEFT JOIN finance_reminder_deliveries d ON d.installment_id=e.installment_id
      AND d.kind=e.kind AND d.channel=channels.channel
    WHERE d.id IS NULL OR (d.status='failed' AND d.updated_at<now()-interval '1 hour')
      OR (d.status='reserved' AND d.updated_at<now()-interval '15 minutes')
  ) ORDER BY e.due_date,e.installment_id LIMIT 300`);

  for (const item of rows) {
    await tx(async (t) => {
      const inserted = await t.one(
        `INSERT INTO finance_reminder_deliveries
        (org_id,installment_id,kind,channel,status) VALUES ($1,$2,$3,'in_app','sent')
        ON CONFLICT (installment_id,kind,channel) DO NOTHING RETURNING id`,
        [item.org_id, item.installment_id, item.kind],
      );
      if (!inserted) return;
      const amount = Number(item.outstanding).toLocaleString('en-IN', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      });
      if (item.kind === 'overdue')
        await t.q(
          `INSERT INTO notifications (org_id,user_id,kind,body,link)
        SELECT $1,id,'payment',$2,$3 FROM users WHERE org_id=$1 AND role='admin' AND active`,
          [
            item.org_id,
            `Overdue EMI: ${item.applicant_name} · ${item.unit_no} · ₹${amount}`,
            `/finance/${item.loan_id}`,
          ],
        );
      await t.q(
        `INSERT INTO notifications (org_id,user_id,kind,body,link) VALUES ($1,$2,'payment',$3,'/finance-portal')`,
        [
          item.org_id,
          item.customer_id,
          `${item.kind === 'overdue' ? 'Overdue' : 'Upcoming'} EMI for ${item.unit_no}: ₹${amount} outstanding, due ${item.due_date}.`,
        ],
      );
    });

    for (const channel of ['email', 'whatsapp']) {
      const reservation = await claim(item, channel);
      if (!reservation) continue;
      let started = false;
      try {
        if (channel === 'email') {
          if (!item.customer_active || !item.customer_email) {
            await finish(
              reservation,
              'skipped',
              !item.customer_active ? 'Customer login is inactive' : 'No customer email',
            );
            continue;
          }
          if (!config.smtp.host || !config.smtp.user || !config.smtp.pass)
            throw new Error('SMTP is not configured for EMI reminders');
          const amount = `INR ${Number(item.outstanding).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
          const timing = item.kind === 'overdue' ? 'is overdue' : `is due on ${item.due_date}`;
          await startSend(reservation);
          started = true;
          const sent = await sendEmail({
            to: item.customer_email,
            subject: `${item.kind === 'overdue' ? 'Overdue EMI' : 'EMI reminder'} for ${item.unit_no}`,
            text: `Hello ${item.applicant_name},\n\nYour outstanding EMI balance of ${amount} for flat ${item.unit_no} ${timing}. Sign in to Nivaas and open My EMIs for your schedule and receipts. A late fee may apply separately.\n\nNivaas`,
          });
          if (!sent?.ok || sent.simulated)
            throw new Error(sent?.error || 'SMTP did not send the EMI reminder');
          await finish(reservation, 'sent', null, sent.messageId || null);
        } else {
          if (!item.whatsapp_consent || !item.applicant_phone || !item.customer_active) {
            await finish(
              reservation,
              'skipped',
              !item.customer_active
                ? 'Customer login is inactive'
                : !item.whatsapp_consent
                  ? 'Customer has not opted in to WhatsApp reminders'
                  : 'No customer phone',
            );
            continue;
          }
          const templateName =
            item.kind === 'overdue'
              ? config.meta.emiOverdueTemplate
              : config.meta.emiReminderTemplate;
          if (!templateName)
            throw new Error(
              'Configure an approved WA_EMI_REMINDER_TEMPLATE and WA_EMI_OVERDUE_TEMPLATE',
            );
          const num = await one(
            'SELECT * FROM wa_numbers WHERE org_id=$1 ORDER BY created_at,id LIMIT 1',
            [item.org_id],
          );
          if (!num) throw new Error('No WhatsApp number is configured');
          const approved = (await meta.listTemplates(num)).find(
            (row) =>
              row.name === templateName &&
              row.language === config.meta.emiTemplateLang &&
              String(row.status).toUpperCase() === 'APPROVED',
          );
          if (!approved)
            throw new Error('The EMI reminder template is not approved for this language');
          await startSend(reservation);
          started = true;
          const response = await meta.sendApprovedTemplate(
            num,
            meta.normPhone(item.applicant_phone),
            approved.name,
            approved.language,
            [item.applicant_name, item.unit_no, item.due_date, Number(item.outstanding).toFixed(2)],
          );
          await finish(reservation, 'sent', null, response?.messages?.[0]?.id || null);
        }
      } catch (error) {
        const status = started ? 'uncertain' : 'failed';
        await finish(reservation, status, String(error.message).slice(0, 1000));
        await notify(
          item.org_id,
          null,
          'payment',
          `EMI ${channel} reminder ${status} for ${item.unit_no}: ${String(error.message).slice(0, 220)}`,
          `/finance`,
        );
      }
    }
  }
}
