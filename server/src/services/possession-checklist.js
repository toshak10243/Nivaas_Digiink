import { many, q } from '../db.js';

export const DEFAULT_POSSESSION_DOCUMENTS = [
  ['agreement', 'Sale agreement'],
  ['registry', 'Registered deed'],
  ['noc', 'No objection certificate'],
];

export async function possessionChecklist(orgId, bookingId, db = { many, q }) {
  await db.q(
    `INSERT INTO possession_requirements (booking_id,category,label)
    SELECT b.id,x.category,x.label FROM bookings b CROSS JOIN (VALUES
      ('agreement','Sale agreement'),('registry','Registered deed'),('noc','No objection certificate')) x(category,label)
    WHERE b.id=$1 AND b.org_id=$2 ON CONFLICT (booking_id,category) DO NOTHING`,
    [bookingId, orgId],
  );
  const [requirements, work] = await Promise.all([
    db.many(
      `SELECT r.id,r.category,r.label,r.waived_at,r.waiver_reason,
      d.id AS document_id,d.title AS document_title
      FROM possession_requirements r JOIN bookings b ON b.id=r.booking_id
      LEFT JOIN LATERAL (SELECT id,title FROM booking_documents
        WHERE booking_id=r.booking_id AND category=r.category ORDER BY created_at DESC LIMIT 1) d ON true
      WHERE b.org_id=$1 AND r.booking_id=$2 ORDER BY r.created_at,r.category`,
      [orgId, bookingId],
    ),
    db.many(
      `SELECT w.id,w.title,w.detail,w.status,w.resolution_note,w.resolved_at,w.created_at,
      u.name AS resolved_by_name FROM possession_work_items w JOIN bookings b ON b.id=w.booking_id
      LEFT JOIN users u ON u.id=w.resolved_by WHERE b.org_id=$1 AND w.booking_id=$2
      ORDER BY (w.status='open') DESC,w.created_at`,
      [orgId, bookingId],
    ),
  ]);
  const documents = requirements.map((row) => ({
    ...row,
    state: row.waived_at ? 'waived' : row.document_id ? 'received' : 'missing',
  }));
  const missingDocuments = documents
    .filter((row) => row.state === 'missing')
    .map((row) => row.label);
  const openWork = work.filter((row) => row.status === 'open').map((row) => row.title);
  return {
    documents,
    work,
    ready: !missingDocuments.length && !openWork.length,
    missing_documents: missingDocuments,
    open_work: openWork,
  };
}
