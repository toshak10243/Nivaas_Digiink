import { many, one } from '../db.js';

const item = (id, kind, label, detail, at, actor = null, bookingId = null) => ({
  id,
  kind,
  label,
  detail,
  at,
  actor,
  booking_id: bookingId,
});

/** One chronological record for the lead and every booking tied to its Lead Number. */
export async function buyerTimeline(
  orgId,
  leadId,
  { customer = false, limited = false, customerId = null, salesId = null, brokerId = null } = {},
) {
  if (!leadId) return [];
  const lead = await one(`SELECT id,lead_number,created_at FROM leads WHERE id=$1 AND org_id=$2`, [
    leadId,
    orgId,
  ]);
  if (!lead) return [];
  const bookings = await many(
    `SELECT b.id,b.status,b.handover_status,b.booking_origin,b.created_at,b.updated_at,u.unit_no
    FROM bookings b JOIN units u ON u.id=b.unit_id WHERE b.org_id=$1 AND b.lead_id=$2
      AND ($3::uuid IS NULL OR b.customer_id=$3) AND ($4::uuid IS NULL OR b.sold_by=$4)
      AND ($5::uuid IS NULL OR b.broker_id=$5)`,
    [orgId, leadId, customerId, salesId, brokerId],
  );
  const bookingIds = bookings.map((row) => row.id);
  const [transitions, payments, bookingDocuments, receipts, closures, reversals] =
    await Promise.all([
      many(
        `SELECT e.id,e.booking_id,e.kind,e.detail,e.created_at,u.name AS actor
      FROM booking_events e LEFT JOIN users u ON u.id=e.actor_id
      WHERE e.booking_id=ANY($1::uuid[])`,
        [bookingIds],
      ),
      many(
        `SELECT p.id,p.booking_id,p.amount,p.milestone,p.mode,p.paid_on,p.created_at,u.unit_no
      FROM payments p JOIN bookings b ON b.id=p.booking_id JOIN units u ON u.id=b.unit_id
      WHERE p.booking_id=ANY($1::uuid[])`,
        [bookingIds],
      ),
      many(
        `SELECT d.id,d.booking_id,d.title,d.category,d.created_at
      FROM booking_documents d WHERE d.booking_id=ANY($1::uuid[])`,
        [bookingIds],
      ),
      many(
        `SELECT r.id,r.loan_id,r.amount,r.late_fee_amount,r.paid_on,r.created_at,f.booking_id,u.unit_no
      FROM finance_receipts r JOIN finance_loans f ON f.id=r.loan_id
      JOIN bookings b ON b.id=f.booking_id JOIN units u ON u.id=b.unit_id
      WHERE f.booking_id=ANY($1::uuid[])`,
        [bookingIds],
      ),
      many(
        `SELECT c.id,c.loan_id,c.reason,c.waived_interest,c.waived_late_fee,c.closed_on,c.created_at,
      f.booking_id,u.unit_no FROM finance_loan_closures c JOIN finance_loans f ON f.id=c.loan_id
      JOIN bookings b ON b.id=f.booking_id JOIN units u ON u.id=b.unit_id
      WHERE f.booking_id=ANY($1::uuid[])`,
        [bookingIds],
      ),
      many(
        `SELECT rv.id,rv.receipt_id,rv.amount,rv.reason,rv.reversed_at,rv.closure_id,
      f.booking_id,u.unit_no,actor.name AS actor FROM finance_receipt_reversals rv
      JOIN finance_loans f ON f.id=rv.loan_id JOIN bookings b ON b.id=f.booking_id
      JOIN units u ON u.id=b.unit_id LEFT JOIN users actor ON actor.id=rv.reversed_by
      WHERE f.booking_id=ANY($1::uuid[])`,
        [bookingIds],
      ),
    ]);
  const rows = [item(`lead-${lead.id}`, 'lead', 'Lead created', lead.lead_number, lead.created_at)];
  for (const b of bookings) {
    rows.push(
      item(`booking-${b.id}`, 'booking', 'Flat booked', b.unit_no, b.created_at, null, b.id),
    );
    if (
      b.status !== 'booked' &&
      !transitions.some((e) => e.booking_id === b.id && e.kind === 'status')
    )
      rows.push(
        item(
          `booking-current-${b.id}`,
          'handover',
          'Current booking status',
          `${b.unit_no}: ${b.status}`,
          b.updated_at,
          null,
          b.id,
        ),
      );
    if (
      b.handover_status !== 'pending' &&
      !transitions.some((e) => e.booking_id === b.id && e.kind === 'handover')
    )
      rows.push(
        item(
          `handover-current-${b.id}`,
          'handover',
          'Current handover status',
          `${b.unit_no}: ${b.handover_status}`,
          b.updated_at,
          null,
          b.id,
        ),
      );
  }
  for (const e of transitions)
    rows.push(
      item(
        e.id,
        e.kind,
        e.kind === 'handover'
          ? 'Handover updated'
          : e.kind === 'status'
            ? 'Booking status changed'
            : 'Buyer record updated',
        e.detail,
        e.created_at,
        e.actor,
        e.booking_id,
      ),
    );
  for (const p of payments)
    rows.push(
      item(
        p.id,
        'payment',
        'Payment received',
        `${p.unit_no}: INR ${Number(p.amount).toLocaleString('en-IN')}${p.milestone ? ` · ${p.milestone}` : ''}`,
        p.created_at,
        null,
        p.booking_id,
      ),
    );
  for (const d of bookingDocuments)
    rows.push(
      item(d.id, 'document', 'Buyer document added', d.title, d.created_at, null, d.booking_id),
    );
  for (const r of receipts)
    rows.push(
      item(
        r.id,
        'emi',
        'EMI payment received',
        `${r.unit_no}: INR ${Number(r.amount).toLocaleString('en-IN')}`,
        r.created_at,
        null,
        r.booking_id,
      ),
    );
  for (const c of closures)
    rows.push(
      item(
        `closure-${c.id}`,
        'handover',
        'Finance closed',
        `${c.unit_no}: ${c.reason}`,
        c.created_at,
        null,
        c.booking_id,
      ),
    );
  for (const rv of reversals)
    rows.push(
      item(
        rv.id,
        'emi',
        rv.closure_id ? 'Finance reopened; receipt reversed' : 'EMI receipt reversed',
        `${rv.unit_no}: INR ${Number(rv.amount).toLocaleString('en-IN')} · ${rv.reason}`,
        rv.reversed_at,
        rv.actor,
        rv.booking_id,
      ),
    );
  if (!customer) {
    const [events, visits, messages, leadDocuments] = await Promise.all([
      many(
        `SELECT e.id,e.kind,e.body,e.created_at,u.name AS actor FROM lead_events e
        LEFT JOIN users u ON u.id=e.actor_id WHERE e.lead_id=$1`,
        [leadId],
      ),
      many(
        `SELECT v.id,v.scheduled_at,v.status,p.name AS project_name FROM site_visits v
        LEFT JOIN projects p ON p.id=v.project_id WHERE v.org_id=$1 AND v.lead_id=$2`,
        [orgId, leadId],
      ),
      many(
        `SELECT m.id,m.sender,m.body,m.created_at FROM chat_messages m JOIN chats c ON c.id=m.chat_id
        WHERE c.org_id=$1 AND c.lead_id=$2`,
        [orgId, leadId],
      ),
      many(`SELECT id,title,created_at FROM lead_documents WHERE org_id=$1 AND lead_id=$2`, [
        orgId,
        leadId,
      ]),
    ]);
    for (const e of events)
      rows.push(
        item(
          e.id,
          e.kind,
          e.kind === 'call' ? 'Call' : e.kind === 'note' ? 'Note' : 'Lead activity',
          e.body,
          e.created_at,
          e.actor,
        ),
      );
    for (const v of visits)
      rows.push(
        item(
          v.id,
          'visit',
          'Site visit',
          `${v.project_name || 'Project'} · ${v.status}`,
          v.scheduled_at,
        ),
      );
    if (!limited) {
      for (const m of messages)
        rows.push(
          item(
            m.id,
            'message',
            m.sender === 'customer' ? 'WhatsApp from client' : 'WhatsApp message',
            m.body,
            m.created_at,
          ),
        );
      for (const d of leadDocuments)
        rows.push(item(d.id, 'document', 'Lead document added', d.title, d.created_at));
    }
  }
  return rows.sort(
    (a, b) => new Date(b.at) - new Date(a.at) || String(b.id).localeCompare(String(a.id)),
  );
}
