import { tx } from '../db.js';

/** Serialize visit scheduling for a lead so concurrent sources cannot create the same slot twice. */
export async function lockLeadVisits(db, leadId) {
  await db.q(`SELECT pg_advisory_xact_lock(hashtext($1))`, [leadId]);
}

/** Reuse an already scheduled visit for the exact same lead and time. */
export async function scheduleVisitOnce({
  orgId,
  leadId,
  projectId,
  agentId,
  scheduledAt,
  visitorsCount = 1,
  transport = 'Self',
  pickupAddress = null,
  source = 'employee',
  scheduledBy = null,
  chatId = null,
  confirmationNote = null,
}) {
  return tx(async (db) => {
    await lockLeadVisits(db, leadId);
    const existing = await db.one(
      `SELECT id FROM site_visits
      WHERE lead_id = $1 AND scheduled_at = $2 AND status IN ('scheduled','confirmed')
      ORDER BY created_at LIMIT 1 FOR UPDATE`,
      [leadId, scheduledAt],
    );
    if (existing) {
      const visit = await db.one(
        `UPDATE site_visits SET project_id = COALESCE($2, project_id),
        agent_id = COALESCE($3, agent_id), visitors_count = $4, transport = $5, pickup_address = $6,
        source = $7, scheduled_by = COALESCE($8, scheduled_by), chat_id = COALESCE($9, chat_id),
        confirmation_note = COALESCE($10, confirmation_note)
        WHERE id = $1 RETURNING *`,
        [
          existing.id,
          projectId,
          agentId,
          visitorsCount,
          transport,
          pickupAddress,
          source,
          scheduledBy,
          chatId,
          confirmationNote,
        ],
      );
      return { visit, created: false };
    }
    const conversationVisit =
      chatId &&
      (await db.one(
        `SELECT id FROM site_visits WHERE lead_id = $1 AND chat_id = $2
      AND status IN ('scheduled','confirmed') ORDER BY scheduled_at NULLS LAST LIMIT 1 FOR UPDATE`,
        [leadId, chatId],
      ));
    if (conversationVisit) {
      const visit = await db.one(
        `UPDATE site_visits SET project_id = COALESCE($2, project_id), agent_id = COALESCE($3, agent_id),
        scheduled_at = $4, visitors_count = $5, transport = $6, pickup_address = $7, status = 'scheduled', source = $8,
        scheduled_by = COALESCE($9,scheduled_by), confirmation_note = COALESCE($10,confirmation_note)
        WHERE id = $1 RETURNING *`,
        [
          conversationVisit.id,
          projectId,
          agentId,
          scheduledAt,
          visitorsCount,
          transport,
          pickupAddress,
          source,
          scheduledBy,
          confirmationNote,
        ],
      );
      return { visit, created: false };
    }
    const pending = await db.one(
      `SELECT id FROM site_visits WHERE lead_id = $1 AND status = 'to_confirm'
      AND ($2::uuid IS NULL OR chat_id = $2 OR chat_id IS NULL) ORDER BY created_at LIMIT 1 FOR UPDATE`,
      [leadId, chatId],
    );
    if (pending) {
      const visit = await db.one(
        `UPDATE site_visits SET project_id = COALESCE($2, project_id), agent_id = COALESCE($3,agent_id),
        scheduled_at = $4, status = 'scheduled', visitors_count = $5, transport = $6, pickup_address = $7,
        source = $8, scheduled_by = COALESCE($9, scheduled_by), chat_id = COALESCE($10, chat_id), confirmation_note = $11
        WHERE id = $1 RETURNING *`,
        [
          pending.id,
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
        ],
      );
      return { visit, created: false };
    }
    const visit = await db.one(
      `INSERT INTO site_visits
      (org_id, lead_id, project_id, agent_id, scheduled_at, visitors_count, transport, pickup_address, source, scheduled_by, chat_id, confirmation_note)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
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
      ],
    );
    return { visit, created: true };
  });
}

/** Create one visible review item while a customer wants a visit but no firm slot exists. */
export async function requestVisitConfirmation({
  orgId,
  leadId,
  projectId,
  agentId,
  scheduledBy = null,
  chatId = null,
  source = 'ai',
  confirmationNote = null,
}) {
  return tx(async (db) => {
    await lockLeadVisits(db, leadId);
    const current = await db.one(
      `SELECT id FROM site_visits WHERE lead_id = $1 AND status IN ('scheduled','confirmed') AND scheduled_at > now()
      ORDER BY scheduled_at LIMIT 1 FOR UPDATE`,
      [leadId],
    );
    if (current) return { visit: current, created: false, alreadyScheduled: true };
    const existing = await db.one(
      `SELECT id FROM site_visits WHERE lead_id = $1 AND status = 'to_confirm'
      AND ($2::uuid IS NULL OR chat_id = $2 OR chat_id IS NULL) ORDER BY created_at LIMIT 1 FOR UPDATE`,
      [leadId, chatId],
    );
    if (existing) {
      const visit = await db.one(
        `UPDATE site_visits SET project_id = COALESCE($2,project_id), agent_id = COALESCE($3,agent_id),
        source = $4, scheduled_by = COALESCE($5,scheduled_by), chat_id = COALESCE($6,chat_id), confirmation_note = COALESCE($7,confirmation_note)
        WHERE id = $1 RETURNING *`,
        [existing.id, projectId, agentId, source, scheduledBy, chatId, confirmationNote],
      );
      return { visit, created: false };
    }
    const visit = await db.one(
      `INSERT INTO site_visits (org_id,lead_id,project_id,agent_id,scheduled_at,status,source,scheduled_by,chat_id,confirmation_note)
      VALUES ($1,$2,$3,$4,NULL,'to_confirm',$5,$6,$7,$8) RETURNING *`,
      [orgId, leadId, projectId, agentId, source, scheduledBy, chatId, confirmationNote],
    );
    return { visit, created: true };
  });
}
