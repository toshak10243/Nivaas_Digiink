import { tx } from '../db.js';

/**
 * Acquire an advisory transaction lock scoped to a lead's site visits
 * to serialize concurrent visit scheduling / confirmations.
 */
export async function lockLeadVisits(db, leadId) {
  if (!leadId) return;
  await db.q("SELECT pg_advisory_xact_lock(hashtext('site_visits_' || $1::text))", [leadId]);
}

/**
 * Atomically schedule or update an active site visit for a lead.
 * If an active scheduled/confirmed or to_confirm visit exists, updates it.
 * Otherwise creates a new site visit with status = 'scheduled'.
 */
export async function scheduleVisitOnce({
  orgId,
  leadId,
  projectId = null,
  agentId = null,
  scheduledAt,
  visitorsCount = 1,
  transport = 'Self',
  pickupAddress = null,
  source = 'employee',
  scheduledBy = null,
  chatId = null,
  confirmationNote = null,
}) {
  return await tx(async db => {
    await lockLeadVisits(db, leadId);

    const existing = await db.one(
      `SELECT * FROM site_visits
       WHERE lead_id = $1
         AND (status IN ('scheduled', 'confirmed') OR (status = 'to_confirm' AND (chat_id = $2 OR chat_id IS NULL)))
       ORDER BY CASE WHEN status = 'to_confirm' THEN 1 ELSE 0 END, scheduled_at NULLS LAST
       LIMIT 1 FOR UPDATE`,
      [leadId, chatId]
    );

    if (existing) {
      const updated = await db.one(
        `UPDATE site_visits
         SET scheduled_at = $2,
             status = 'scheduled',
             project_id = COALESCE($3, project_id),
             agent_id = COALESCE($4, agent_id),
             visitors_count = COALESCE($5, visitors_count),
             transport = COALESCE($6, transport),
             pickup_address = COALESCE($7, pickup_address),
             source = COALESCE($8, source),
             scheduled_by = COALESCE($9, scheduled_by),
             chat_id = COALESCE($10, chat_id),
             confirmation_note = COALESCE($11, confirmation_note)
         WHERE id = $1
         RETURNING *`,
        [
          existing.id,
          scheduledAt,
          projectId,
          agentId,
          visitorsCount,
          transport,
          pickupAddress,
          source,
          scheduledBy,
          chatId,
          confirmationNote,
        ]
      );
      return { visit: updated, created: false };
    }

    const created = await db.one(
      `INSERT INTO site_visits (
         org_id, lead_id, project_id, agent_id, scheduled_at, status,
         visitors_count, transport, pickup_address, source, scheduled_by,
         chat_id, confirmation_note
       ) VALUES ($1, $2, $3, $4, $5, 'scheduled', $6, $7, $8, $9, $10, $11, $12)
       RETURNING *`,
      [
        orgId,
        leadId,
        projectId,
        agentId,
        scheduledAt,
        visitorsCount,
        transport,
        pickupAddress,
        source,
        scheduledBy,
        chatId,
        confirmationNote,
      ]
    );
    return { visit: created, created: true };
  });
}

/**
 * Atomically record an unconfirmed visit request queue entry (status = 'to_confirm')
 * if no active visit already exists for the lead.
 */
export async function requestVisitConfirmation({
  orgId,
  leadId,
  projectId = null,
  agentId = null,
  scheduledBy = null,
  chatId = null,
  source = 'ai',
  confirmationNote = null,
}) {
  return await tx(async db => {
    await lockLeadVisits(db, leadId);

    const existing = await db.one(
      `SELECT * FROM site_visits
       WHERE lead_id = $1
         AND status IN ('to_confirm', 'scheduled', 'confirmed')
       ORDER BY created_at DESC
       LIMIT 1 FOR UPDATE`,
      [leadId]
    );

    if (existing) {
      return { visit: existing, created: false };
    }

    const created = await db.one(
      `INSERT INTO site_visits (
         org_id, lead_id, project_id, agent_id, scheduled_at, status,
         source, scheduled_by, chat_id, confirmation_note
       ) VALUES ($1, $2, $3, $4, NULL, 'to_confirm', $5, $6, $7, $8)
       RETURNING *`,
      [
        orgId,
        leadId,
        projectId,
        agentId,
        source,
        scheduledBy,
        chatId,
        confirmationNote,
      ]
    );
    return { visit: created, created: true };
  });
}
