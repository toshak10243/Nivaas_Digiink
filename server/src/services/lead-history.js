import { many } from '../db.js';
import { signPrivateUrl } from '../routes/private-files.js';

export async function leadHistory(orgId, leadId) {
  if (!leadId) return { events: [], visits: [], messages: [], documents: [] };
  const [events, visits, messages, documents] = await Promise.all([
    many(
      `SELECT e.id, e.kind, e.body, e.created_at, u.name AS actor
      FROM lead_events e JOIN leads l ON l.id = e.lead_id
      LEFT JOIN users u ON u.id = e.actor_id
      WHERE l.org_id = $1 AND e.lead_id = $2 ORDER BY e.created_at DESC`,
      [orgId, leadId],
    ),
    many(
      `SELECT v.id, v.scheduled_at, v.status, v.feedback, v.rating, p.name AS project_name, u.name AS agent
      FROM site_visits v LEFT JOIN projects p ON p.id = v.project_id LEFT JOIN users u ON u.id = v.agent_id
      WHERE v.org_id = $1 AND v.lead_id = $2 ORDER BY v.scheduled_at DESC`,
      [orgId, leadId],
    ),
    many(
      `SELECT m.id, m.sender, m.body, m.created_at, m.delivery_status
      FROM chat_messages m JOIN chats c ON c.id = m.chat_id
      WHERE c.org_id = $1 AND c.lead_id = $2 ORDER BY m.created_at DESC`,
      [orgId, leadId],
    ),
    many(
      `SELECT id, title, file_name, mime_type, size_bytes, created_at FROM lead_documents
      WHERE org_id = $1 AND lead_id = $2 ORDER BY created_at DESC`,
      [orgId, leadId],
    ),
  ]);
  return {
    events,
    visits,
    messages,
    documents: documents.map((document) => ({
      ...document,
      url: signPrivateUrl('lead-documents', document.id, orgId, 3600),
    })),
  };
}
