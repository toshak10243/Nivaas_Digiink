import { pool } from '../src/db.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../src/config.js';

function legacyUploadFilename(url, orgId) {
  if (typeof url !== 'string') return null;
  const match =
    /^\/uploads\/([0-9a-f-]{36})\/([0-9a-f-]{36}\.(?:jpg|png|webp|gif|heic|mp4|mov|webm|pdf))$/i.exec(
      url,
    );
  return match && match[1] === orgId ? match[2] : null;
}

async function movePrivateFile(orgId, filename) {
  const from = path.join(config.uploadDir, orgId, filename);
  const toDir = path.join(config.uploadDir, 'private', orgId);
  const to = path.join(toDir, filename);
  await fs.mkdir(toDir, { recursive: true });
  try {
    await fs.rename(from, to);
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'EEXIST') throw error;
    if (error.code === 'EEXIST') await fs.unlink(from).catch(() => {});
  }
  return `private/${orgId}/${filename}`;
}

async function privatizeLegacyUploads(db) {
  const ticketFiles = await db.query(
    `SELECT f.id, f.url, t.org_id FROM ticket_files f JOIN tickets t ON t.id = f.ticket_id WHERE f.url LIKE '/uploads/%'`,
  );
  for (const row of ticketFiles.rows) {
    const filename = legacyUploadFilename(row.url, row.org_id);
    if (!filename) continue;
    const key = await movePrivateFile(row.org_id, filename);
    await db.query('UPDATE ticket_files SET url = $2 WHERE id = $1', [row.id, key]);
  }

  const users = await db.query(
    `SELECT id, org_id, profile FROM users WHERE profile ? 'avatar_url'`,
  );
  for (const user of users.rows) {
    const filename = legacyUploadFilename(user.profile?.avatar_url, user.org_id);
    if (!filename) continue;
    const avatarPath = await movePrivateFile(user.org_id, filename);
    const profile = { ...user.profile, avatar_path: avatarPath };
    delete profile.avatar_url;
    await db.query('UPDATE users SET profile = $2 WHERE id = $1', [
      user.id,
      JSON.stringify(profile),
    ]);
  }
}

export async function runMigrations(db = pool) {
  await db.query(`
    ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password boolean NOT NULL DEFAULT false;

    ALTER TABLE leads ADD COLUMN IF NOT EXISTS followup_at timestamptz;
    CREATE INDEX IF NOT EXISTS leads_followup ON leads(org_id, followup_at);
    ALTER TABLE leads ADD COLUMN IF NOT EXISTS followup_type text DEFAULT 'call';
    ALTER TABLE leads ADD COLUMN IF NOT EXISTS followup_note text;
    ALTER TABLE leads ADD COLUMN IF NOT EXISTS whatsapp_consent text NOT NULL DEFAULT 'unknown';
    ALTER TABLE leads ADD COLUMN IF NOT EXISTS whatsapp_consent_updated_at timestamptz;
    ALTER TABLE leads ADD COLUMN IF NOT EXISTS campaign_name text;
    ALTER TABLE leads ADD COLUMN IF NOT EXISTS meta_contact_id text;
    ALTER TABLE share_links ADD COLUMN IF NOT EXISTS expires_at timestamptz;
    ALTER TABLE share_links ALTER COLUMN expires_at SET DEFAULT (now() + interval '30 days');
    ALTER TABLE share_links ADD COLUMN IF NOT EXISTS disabled_at timestamptz;
    ALTER TABLE share_links ADD COLUMN IF NOT EXISTS disabled_by uuid REFERENCES users(id) ON DELETE SET NULL;
    CREATE INDEX IF NOT EXISTS share_links_org_lead ON share_links(org_id,lead_id,created_at DESC);
    CREATE TABLE IF NOT EXISTS share_link_opens (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      share_link_id uuid NOT NULL REFERENCES share_links(id) ON DELETE CASCADE,
      opened_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS share_link_opens_link_time ON share_link_opens(share_link_id,opened_at DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS leads_meta_contact_unique ON leads(org_id,source,meta_contact_id) WHERE meta_contact_id IS NOT NULL;
    ALTER TABLE leads ADD COLUMN IF NOT EXISTS adset_name text;
    ALTER TABLE leads ADD COLUMN IF NOT EXISTS ad_name text;
    CREATE TABLE IF NOT EXISTS meta_pages (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
      page_id text NOT NULL, page_name text, instagram_account_id text, access_token text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (page_id)
    );
    ALTER TABLE meta_pages ADD COLUMN IF NOT EXISTS instagram_account_id text;
    CREATE TABLE IF NOT EXISTS meta_conversations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
      meta_page_id uuid NOT NULL REFERENCES meta_pages(id) ON DELETE CASCADE, lead_id uuid NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      platform text NOT NULL CHECK (platform IN ('messenger','instagram')), contact_id text NOT NULL,
      last_customer_at timestamptz, last_agent_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (meta_page_id, platform, contact_id)
    );
    CREATE TABLE IF NOT EXISTS meta_messages (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), conversation_id uuid NOT NULL REFERENCES meta_conversations(id) ON DELETE CASCADE,
      sender text NOT NULL CHECK (sender IN ('customer','agent','system')), body text NOT NULL, external_id text UNIQUE,
      delivery_status text, delivery_error text, status_updated_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS meta_messages_conversation ON meta_messages(conversation_id, created_at);
    CREATE TABLE IF NOT EXISTS meta_lead_events (
      leadgen_id text PRIMARY KEY, org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
      lead_id uuid REFERENCES leads(id) ON DELETE SET NULL, received_at timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS delivery_status text;
    ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS delivery_error text;
    ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS status_updated_at timestamptz;
    CREATE TABLE IF NOT EXISTS visit_reminder_deliveries (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
      visit_id uuid NOT NULL REFERENCES site_visits(id) ON DELETE CASCADE, hours_before int NOT NULL,
      channel text NOT NULL CHECK (channel IN ('whatsapp')),
      status text NOT NULL CHECK (status IN ('sending','accepted','sent','delivered','read','failed','skipped')),
      external_id text UNIQUE, error text, updated_at timestamptz NOT NULL DEFAULT now(), created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (visit_id,hours_before,channel)
    );

    DO $$
    BEGIN
      IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'site_visits_status_check' AND conrelid='site_visits'::regclass) THEN
        ALTER TABLE site_visits DROP CONSTRAINT site_visits_status_check;
      END IF;
    END $$;

    ALTER TABLE site_visits ADD CONSTRAINT site_visits_status_check
      CHECK (status IN ('to_confirm','scheduled','confirmed','done','no_show','cancelled','rescheduled'));

    ALTER TABLE site_visits ALTER COLUMN scheduled_at DROP NOT NULL;

    ALTER TABLE site_visits ADD COLUMN IF NOT EXISTS visitors_count int DEFAULT 1;
    ALTER TABLE site_visits ADD COLUMN IF NOT EXISTS transport text;
    ALTER TABLE site_visits ADD COLUMN IF NOT EXISTS pickup_address text;
    ALTER TABLE site_visits ADD COLUMN IF NOT EXISTS interested_unit text;
    ALTER TABLE site_visits ADD COLUMN IF NOT EXISTS rating int;
    ALTER TABLE site_visits ADD COLUMN IF NOT EXISTS evidence_passport jsonb DEFAULT '{}'::jsonb;
    ALTER TABLE site_visits ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'employee';
    ALTER TABLE site_visits ADD COLUMN IF NOT EXISTS scheduled_by uuid REFERENCES users(id) ON DELETE SET NULL;
    ALTER TABLE site_visits ADD COLUMN IF NOT EXISTS chat_id uuid REFERENCES chats(id) ON DELETE SET NULL;
    ALTER TABLE site_visits ADD COLUMN IF NOT EXISTS confirmation_note text;
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'site_visits_chat_id_fkey' AND conrelid='site_visits'::regclass) THEN
        ALTER TABLE site_visits ADD CONSTRAINT site_visits_chat_id_fkey FOREIGN KEY (chat_id) REFERENCES chats(id) ON DELETE SET NULL;
      END IF;
    END $$;

    CREATE TABLE IF NOT EXISTS monthly_report_deliveries (
      org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
      report_month date NOT NULL,
      admin_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      status text NOT NULL DEFAULT 'sending' CHECK (status IN ('sending','sent')),
      sent_at timestamptz,
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (org_id, report_month, admin_id)
    );
    ALTER TABLE monthly_report_deliveries ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

    -- Customer Construction Progress Tracker
    ALTER TABLE project_updates ADD COLUMN IF NOT EXISTS tower_id text;
    ALTER TABLE project_updates ADD COLUMN IF NOT EXISTS stage_name text;
    ALTER TABLE project_updates ADD COLUMN IF NOT EXISTS progress_pct int DEFAULT 0;
    ALTER TABLE project_updates ADD COLUMN IF NOT EXISTS media_urls jsonb DEFAULT '[]'::jsonb;
    ALTER TABLE project_updates ADD COLUMN IF NOT EXISTS next_milestone text;
    ALTER TABLE project_updates ADD COLUMN IF NOT EXISTS next_milestone_date date;

    -- Digital Buyer Handover Room & AI Registry Day Manager
    ALTER TABLE bookings ADD COLUMN IF NOT EXISTS handover_status text DEFAULT 'pending';
    ALTER TABLE bookings ADD COLUMN IF NOT EXISTS handover_docs jsonb DEFAULT '{}'::jsonb;
    ALTER TABLE bookings ADD COLUMN IF NOT EXISTS registry_checklist jsonb DEFAULT '{"pan_verified":false,"aadhar_verified":false,"form_26qb_tds":false,"bank_noc":false,"signatory_assigned":false,"status":"pending"}'::jsonb;
    ALTER TABLE bookings ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

    CREATE TABLE IF NOT EXISTS price_quotes (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
      unit_id uuid NOT NULL REFERENCES units(id) ON DELETE CASCADE,
      lead_id uuid REFERENCES leads(id) ON DELETE SET NULL,
      created_by uuid NOT NULL REFERENCES users(id),
      list_price numeric NOT NULL CHECK (list_price >= 0),
      discount numeric NOT NULL CHECK (discount >= 0),
      proposed_price numeric NOT NULL CHECK (proposed_price >= 0),
      note text,
      status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','converted','expired')),
      expires_at timestamptz NOT NULL,
      decided_by uuid REFERENCES users(id) ON DELETE SET NULL,
      decided_at timestamptz,
      decision_note text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      CHECK (discount <= list_price),
      CHECK (proposed_price = list_price - discount)
    );
    CREATE INDEX IF NOT EXISTS price_quotes_org_status ON price_quotes(org_id, status, expires_at);
    CREATE INDEX IF NOT EXISTS price_quotes_unit_created ON price_quotes(unit_id, created_at DESC);
    ALTER TABLE bookings ADD COLUMN IF NOT EXISTS price_quote_id uuid REFERENCES price_quotes(id) ON DELETE SET NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS bookings_price_quote_unique ON bookings(price_quote_id) WHERE price_quote_id IS NOT NULL;

    CREATE TABLE IF NOT EXISTS booking_documents (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
      booking_id uuid NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
      title text NOT NULL,
      category text NOT NULL DEFAULT 'other' CHECK (category IN ('allotment','agreement','payment','noc','identity','registry','other')),
      file_name text NOT NULL,
      mime_type text NOT NULL,
      size_bytes bigint NOT NULL CHECK (size_bytes > 0),
      storage_key text NOT NULL,
      uploaded_by uuid REFERENCES users(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS booking_documents_booking ON booking_documents(booking_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS possession_requirements (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      booking_id uuid NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
      category text NOT NULL CHECK (category IN ('allotment','agreement','payment','noc','identity','registry','other')),
      label text NOT NULL,
      waived_at timestamptz,
      waived_by uuid REFERENCES users(id) ON DELETE SET NULL,
      waiver_reason text,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (booking_id,category)
    );
    CREATE TABLE IF NOT EXISTS possession_work_items (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      booking_id uuid NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
      title text NOT NULL,
      detail text,
      status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved')),
      resolution_note text,
      created_by uuid REFERENCES users(id) ON DELETE SET NULL,
      resolved_by uuid REFERENCES users(id) ON DELETE SET NULL,
      resolved_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS possession_work_booking ON possession_work_items(booking_id,status,created_at);
    INSERT INTO possession_requirements (booking_id,category,label)
      SELECT b.id,x.category,x.label FROM bookings b CROSS JOIN (VALUES
        ('agreement','Sale agreement'),('registry','Registered deed'),('noc','No objection certificate')) x(category,label)
      WHERE true
      ON CONFLICT (booking_id,category) DO NOTHING;

    -- AI Sales Handover Memory
    ALTER TABLE leads ADD COLUMN IF NOT EXISTS handover_summary jsonb DEFAULT '{}'::jsonb;

    -- Ticket-photo access and internal-comment attachment filtering.
    ALTER TABLE ticket_files ADD COLUMN IF NOT EXISTS comment_id uuid REFERENCES ticket_comments(id) ON DELETE CASCADE;
    CREATE INDEX IF NOT EXISTS ticket_files_comment ON ticket_files(comment_id);
  `);
  await db.query(`
    CREATE TABLE IF NOT EXISTS teams (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
      role text NOT NULL CHECK (role IN ('admin','sales','broker','maintenance')),
      name text NOT NULL CHECK (length(trim(name)) > 0),
      created_by uuid,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (org_id, role, name),
      UNIQUE (id, org_id, role)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS teams_org_role_name_ci ON teams(org_id, role, lower(name));
    ALTER TABLE users ADD COLUMN IF NOT EXISTS team_id uuid;
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_team_match') THEN
        ALTER TABLE users ADD CONSTRAINT users_team_match FOREIGN KEY (team_id, org_id, role) REFERENCES teams(id, org_id, role);
      END IF;
    END $$;
    CREATE INDEX IF NOT EXISTS users_team ON users(team_id);
    INSERT INTO teams (org_id, role, name)
      SELECT DISTINCT u.org_id, u.role, 'Existing ' || initcap(u.role) || ' Team'
      FROM users u WHERE u.role IN ('admin','sales','broker','maintenance') AND u.team_id IS NULL
      ON CONFLICT (org_id, role, name) DO NOTHING;
    UPDATE users u SET team_id = t.id FROM teams t
      WHERE u.team_id IS NULL AND u.org_id = t.org_id AND u.role = t.role
        AND t.name = 'Existing ' || initcap(u.role) || ' Team';
    CREATE TABLE IF NOT EXISTS team_member_history (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      field text NOT NULL CHECK (field IN ('salary','incentive','commission','target_units')),
      old_value jsonb NOT NULL,
      new_value jsonb NOT NULL,
      changed_by uuid REFERENCES users(id) ON DELETE SET NULL,
      changed_by_name text NOT NULL,
      changed_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS team_member_history_user_date ON team_member_history(user_id, changed_at DESC);
    CREATE OR REPLACE FUNCTION prevent_team_history_changes() RETURNS trigger AS $$
    BEGIN
      RAISE EXCEPTION 'Team member history is read-only';
    END;
    $$ LANGUAGE plpgsql;
    DROP TRIGGER IF EXISTS team_member_history_immutable ON team_member_history;
    CREATE TRIGGER team_member_history_immutable BEFORE UPDATE OR DELETE ON team_member_history
      FOR EACH ROW EXECUTE FUNCTION prevent_team_history_changes();
  `);
  await db.query(`
    ALTER TABLE media ADD COLUMN IF NOT EXISTS unit_id uuid REFERENCES units(id) ON DELETE CASCADE;
    CREATE INDEX IF NOT EXISTS media_unit ON media(unit_id) WHERE unit_id IS NOT NULL;
  `);
  await db.query(`
    CREATE SEQUENCE IF NOT EXISTS lead_number_seq;
    CREATE OR REPLACE FUNCTION allocate_lead_number() RETURNS text AS $$
    DECLARE n bigint;
    BEGIN
      n := nextval('lead_number_seq');
      RETURN 'NIV-L-' || lpad(n::text, GREATEST(6, length(n::text)), '0');
    END;
    $$ LANGUAGE plpgsql;
    ALTER TABLE leads ADD COLUMN IF NOT EXISTS lead_number text;
    DROP TRIGGER IF EXISTS leads_number_immutable ON leads;
    UPDATE leads SET lead_number = allocate_lead_number() WHERE lead_number IS NULL;
    ALTER TABLE leads ALTER COLUMN lead_number SET NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS leads_number_unique ON leads(lead_number);
    CREATE OR REPLACE FUNCTION preserve_lead_number() RETURNS trigger AS $$
    BEGIN
      IF TG_OP = 'INSERT' THEN
        NEW.lead_number := allocate_lead_number();
      ELSIF NEW.lead_number IS DISTINCT FROM OLD.lead_number THEN
        RAISE EXCEPTION 'Lead Number cannot be changed';
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
    DROP TRIGGER IF EXISTS leads_number_immutable ON leads;
    CREATE TRIGGER leads_number_immutable BEFORE INSERT OR UPDATE ON leads
      FOR EACH ROW EXECUTE FUNCTION preserve_lead_number();
  `);
  await db.query('DROP TRIGGER IF EXISTS bookings_lead_immutable ON bookings');
  const unlinked =
    await db.query(`SELECT b.id, b.org_id, b.unit_id, c.name, c.phone, c.email, u.project_id
    FROM bookings b JOIN units u ON u.id = b.unit_id LEFT JOIN users c ON c.id = b.customer_id
    WHERE b.lead_id IS NULL ORDER BY b.created_at, b.id`);
  for (const booking of unlinked.rows) {
    const linked = booking.phone
      ? await db.query(
          `SELECT id FROM leads
      WHERE org_id = $1 AND phone = $2 AND (project_id = $3 OR project_id IS NULL)
      ORDER BY CASE WHEN project_id = $3 THEN 0 ELSE 1 END, created_at LIMIT 1`,
          [booking.org_id, booking.phone, booking.project_id],
        )
      : { rows: [] };
    let leadId = linked.rows[0]?.id;
    if (!leadId) {
      const created = await db.query(
        `INSERT INTO leads (org_id, project_id, unit_id, name, phone, email, source, stage)
        VALUES ($1,$2,$3,$4,NULL,$5,'walk_in','booked') RETURNING id`,
        [
          booking.org_id,
          booking.project_id,
          booking.unit_id,
          booking.name || 'Buyer',
          booking.email,
        ],
      );
      leadId = created.rows[0].id;
    }
    await db.query(`UPDATE bookings SET lead_id = $2 WHERE id = $1 AND lead_id IS NULL`, [
      booking.id,
      leadId,
    ]);
  }
  await db.query(`
    ALTER TABLE bookings ALTER COLUMN lead_id SET NOT NULL;
    ALTER TABLE bookings ADD COLUMN IF NOT EXISTS possession_date date;
    ALTER TABLE bookings ADD COLUMN IF NOT EXISTS booking_origin text NOT NULL DEFAULT 'sale';
    CREATE TABLE IF NOT EXISTS booking_events (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      booking_id uuid NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
      actor_id uuid REFERENCES users(id) ON DELETE SET NULL,
      kind text NOT NULL CHECK (kind IN ('status','handover','registry')),
      detail text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS booking_events_booking ON booking_events(booking_id,created_at DESC);
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bookings_origin_valid') THEN
        ALTER TABLE bookings ADD CONSTRAINT bookings_origin_valid CHECK (booking_origin IN ('sale','home_owner'));
      END IF;
    END $$;
    CREATE OR REPLACE FUNCTION preserve_booking_lead() RETURNS trigger AS $$
    BEGIN
      IF TG_OP = 'UPDATE' AND NEW.lead_id IS DISTINCT FROM OLD.lead_id THEN
        RAISE EXCEPTION 'Booking Lead Number cannot be changed';
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
    DROP TRIGGER IF EXISTS bookings_lead_immutable ON bookings;
    CREATE TRIGGER bookings_lead_immutable BEFORE UPDATE ON bookings
      FOR EACH ROW EXECUTE FUNCTION preserve_booking_lead();
    CREATE OR REPLACE FUNCTION protect_booked_lead() RETURNS trigger AS $$
    BEGIN
      IF EXISTS (SELECT 1 FROM bookings WHERE lead_id = OLD.id) THEN
        RAISE EXCEPTION 'Booked leads cannot be deleted';
      END IF;
      RETURN OLD;
    END;
    $$ LANGUAGE plpgsql;
    DROP TRIGGER IF EXISTS leads_booked_delete_guard ON leads;
    CREATE TRIGGER leads_booked_delete_guard BEFORE DELETE ON leads
      FOR EACH ROW EXECUTE FUNCTION protect_booked_lead();
  `);
  await db.query(`
    CREATE TABLE IF NOT EXISTS lead_documents (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
      lead_id uuid NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      title text NOT NULL,
      file_name text NOT NULL,
      mime_type text NOT NULL,
      size_bytes bigint NOT NULL CHECK (size_bytes > 0),
      storage_key text NOT NULL,
      uploaded_by uuid REFERENCES users(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS lead_documents_lead ON lead_documents(lead_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS data_migration_markers (key text PRIMARY KEY);
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM data_migration_markers WHERE key = 'lead_notes_backfill_v1') THEN
        INSERT INTO lead_events (lead_id, kind, body, created_at)
          SELECT l.id, 'legacy_note', 'Note at migration: ' || l.notes, l.created_at
          FROM leads l WHERE NULLIF(trim(l.notes), '') IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM lead_events e WHERE e.lead_id = l.id AND e.kind = 'legacy_note');
        INSERT INTO data_migration_markers (key) VALUES ('lead_notes_backfill_v1');
      END IF;
    END $$;
    CREATE OR REPLACE FUNCTION record_lead_notes() RETURNS trigger AS $$
    BEGIN
      IF TG_OP = 'INSERT' AND NULLIF(trim(NEW.notes), '') IS NOT NULL THEN
        INSERT INTO lead_events (lead_id, kind, body) VALUES (NEW.id, 'note', 'Initial note: ' || NEW.notes);
      ELSIF TG_OP = 'UPDATE' AND NEW.notes IS DISTINCT FROM OLD.notes THEN
        INSERT INTO lead_events (lead_id, kind, body) VALUES (NEW.id, 'note',
          'Notes changed from "' || COALESCE(OLD.notes, '') || '" to "' || COALESCE(NEW.notes, '') || '"');
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
    DROP TRIGGER IF EXISTS leads_notes_history ON leads;
    CREATE TRIGGER leads_notes_history AFTER INSERT OR UPDATE OF notes ON leads
      FOR EACH ROW EXECUTE FUNCTION record_lead_notes();
  `);
  await db.query(`
    ALTER TABLE teams DROP CONSTRAINT IF EXISTS teams_role_check;
    ALTER TABLE teams ADD CONSTRAINT teams_role_check CHECK (role IN ('admin','sales','broker','maintenance','staff'));
    ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
    ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin','sales','broker','maintenance','staff','customer'));
    ALTER TABLE users ADD COLUMN IF NOT EXISTS joining_date date;
    UPDATE users SET joining_date = created_at::date WHERE joining_date IS NULL;
    ALTER TABLE users ALTER COLUMN joining_date SET DEFAULT current_date;
    ALTER TABLE users ALTER COLUMN joining_date SET NOT NULL;
    CREATE TABLE IF NOT EXISTS hr_leave_requests (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      start_day date NOT NULL,
      end_day date NOT NULL,
      leave_type text NOT NULL CHECK (leave_type IN ('annual','sick','casual','unpaid','other')),
      reason text NOT NULL,
      status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','cancelled')),
      decided_by uuid REFERENCES users(id) ON DELETE SET NULL,
      decided_at timestamptz,
      decision_note text,
      created_at timestamptz NOT NULL DEFAULT now(),
      CHECK (end_day >= start_day)
    );
    CREATE INDEX IF NOT EXISTS hr_leave_org_status ON hr_leave_requests(org_id,status,created_at DESC);
    CREATE INDEX IF NOT EXISTS hr_leave_user_dates ON hr_leave_requests(user_id,start_day,end_day);
    CREATE TABLE IF NOT EXISTS hr_attendance (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      day date NOT NULL,
      status text NOT NULL CHECK (status IN ('present','absent','half_day','leave')),
      marked_by uuid REFERENCES users(id) ON DELETE SET NULL,
      leave_request_id uuid REFERENCES hr_leave_requests(id) ON DELETE SET NULL,
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (org_id,user_id,day)
    );
    CREATE INDEX IF NOT EXISTS hr_attendance_org_day ON hr_attendance(org_id,day);
    ALTER TABLE hr_attendance ADD COLUMN IF NOT EXISTS leave_request_id uuid REFERENCES hr_leave_requests(id) ON DELETE SET NULL;
    CREATE TABLE IF NOT EXISTS hr_payroll_deductions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      month date NOT NULL CHECK (EXTRACT(DAY FROM month) = 1),
      pf numeric(14,2) NOT NULL DEFAULT 0 CHECK (pf >= 0),
      esi numeric(14,2) NOT NULL DEFAULT 0 CHECK (esi >= 0),
      professional_tax numeric(14,2) NOT NULL DEFAULT 0 CHECK (professional_tax >= 0),
      tds numeric(14,2) NOT NULL DEFAULT 0 CHECK (tds >= 0),
      other numeric(14,2) NOT NULL DEFAULT 0 CHECK (other >= 0),
      note text,
      changed_by uuid REFERENCES users(id) ON DELETE SET NULL,
      changed_by_name text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS hr_payroll_deductions_month ON hr_payroll_deductions(org_id,month,user_id,created_at DESC);
    DROP TRIGGER IF EXISTS hr_payroll_deductions_immutable ON hr_payroll_deductions;
    CREATE TRIGGER hr_payroll_deductions_immutable BEFORE UPDATE OR DELETE ON hr_payroll_deductions
      FOR EACH ROW EXECUTE FUNCTION prevent_team_history_changes();
    CREATE TABLE IF NOT EXISTS hr_appraisals (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
      user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      appraisal_date date NOT NULL,
      old_salary numeric(14,2) NOT NULL CHECK (old_salary >= 0),
      new_salary numeric(14,2) NOT NULL CHECK (new_salary >= 0),
      changed_by uuid REFERENCES users(id) ON DELETE SET NULL,
      changed_by_name text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS hr_appraisals_user_date ON hr_appraisals(user_id,appraisal_date DESC,created_at DESC);
    DROP TRIGGER IF EXISTS hr_appraisals_immutable ON hr_appraisals;
    CREATE TRIGGER hr_appraisals_immutable BEFORE UPDATE OR DELETE ON hr_appraisals
      FOR EACH ROW EXECUTE FUNCTION prevent_team_history_changes();
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM data_migration_markers WHERE key='hr_salary_history_backfill_v1') THEN
        INSERT INTO hr_appraisals (org_id,user_id,appraisal_date,old_salary,new_salary,changed_by,changed_by_name,created_at)
          SELECT h.org_id,h.user_id,h.changed_at::date,
            CASE WHEN jsonb_typeof(h.old_value)='number' THEN (h.old_value #>> '{}')::numeric ELSE 0 END,
            CASE WHEN jsonb_typeof(h.new_value)='number' THEN (h.new_value #>> '{}')::numeric ELSE 0 END,
            h.changed_by,h.changed_by_name,h.changed_at
          FROM team_member_history h WHERE h.field='salary';
        INSERT INTO data_migration_markers (key) VALUES ('hr_salary_history_backfill_v1');
      END IF;
    END $$;
  `);
  await db.query(`
    CREATE TABLE IF NOT EXISTS finance_plans (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
      name text NOT NULL,
      months int NOT NULL CHECK (months BETWEEN 1 AND 360),
      annual_rate numeric(7,3) NOT NULL CHECK (annual_rate BETWEEN 0 AND 100),
      down_payment_pct numeric(6,3) NOT NULL CHECK (down_payment_pct BETWEEN 0 AND 99.999),
      late_fee_flat numeric(14,2) NOT NULL DEFAULT 0 CHECK (late_fee_flat >= 0),
      active boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (org_id,name)
    );
    CREATE TABLE IF NOT EXISTS finance_loans (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
      booking_id uuid NOT NULL UNIQUE REFERENCES bookings(id) ON DELETE RESTRICT,
      customer_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      plan_id uuid NOT NULL REFERENCES finance_plans(id),
      applicant_name text NOT NULL,
      applicant_phone text NOT NULL,
      applicant_email text NOT NULL,
  whatsapp_consent boolean NOT NULL DEFAULT false,
      sensitive_data text NOT NULL,
      sale_value numeric(14,2) NOT NULL CHECK (sale_value > 0),
      down_payment numeric(14,2) NOT NULL CHECK (down_payment >= 0),
      principal numeric(14,2) NOT NULL CHECK (principal > 0),
      annual_rate numeric(7,3) NOT NULL CHECK (annual_rate BETWEEN 0 AND 100),
      months int NOT NULL CHECK (months BETWEEN 1 AND 360),
      total_interest numeric(14,2) NOT NULL CHECK (total_interest >= 0),
      total_due numeric(14,2) NOT NULL CHECK (total_due > 0),
      late_fee_flat numeric(14,2) NOT NULL DEFAULT 0,
      first_due_date date NOT NULL,
      status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','closed')),
      created_by uuid REFERENCES users(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS finance_loans_org_customer ON finance_loans(org_id,customer_id);
    ALTER TABLE finance_loans ADD COLUMN IF NOT EXISTS whatsapp_consent boolean NOT NULL DEFAULT false;
    CREATE TABLE IF NOT EXISTS finance_installments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      loan_id uuid NOT NULL REFERENCES finance_loans(id) ON DELETE CASCADE,
      installment_no int NOT NULL,
      due_date date NOT NULL,
      principal_due numeric(14,2) NOT NULL CHECK (principal_due >= 0),
      interest_due numeric(14,2) NOT NULL CHECK (interest_due >= 0),
      amount_due numeric(14,2) NOT NULL CHECK (amount_due > 0),
      UNIQUE (loan_id,installment_no)
    );
    CREATE INDEX IF NOT EXISTS finance_installments_due ON finance_installments(due_date);
    CREATE TABLE IF NOT EXISTS finance_payments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
      installment_id uuid NOT NULL UNIQUE REFERENCES finance_installments(id) ON DELETE RESTRICT,
      amount numeric(14,2) NOT NULL CHECK (amount > 0),
      late_fee numeric(14,2) NOT NULL DEFAULT 0 CHECK (late_fee >= 0),
      paid_on date NOT NULL,
      mode text NOT NULL,
      reference text,
      recorded_by uuid REFERENCES users(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS finance_receipts (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
      loan_id uuid NOT NULL REFERENCES finance_loans(id) ON DELETE RESTRICT,
      request_id uuid,
      kind text NOT NULL DEFAULT 'payment' CHECK (kind IN ('payment','settlement')),
      amount numeric(14,2) NOT NULL CHECK (amount > 0),
      late_fee_amount numeric(14,2) NOT NULL DEFAULT 0 CHECK (late_fee_amount >= 0 AND late_fee_amount <= amount),
      paid_on date NOT NULL,
      mode text NOT NULL,
      reference text,
      note text,
      recorded_by uuid REFERENCES users(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (org_id,request_id)
    );
    CREATE INDEX IF NOT EXISTS finance_receipts_loan ON finance_receipts(loan_id,created_at DESC);
    CREATE TABLE IF NOT EXISTS finance_allocations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      receipt_id uuid NOT NULL REFERENCES finance_receipts(id) ON DELETE RESTRICT,
      installment_id uuid NOT NULL REFERENCES finance_installments(id) ON DELETE RESTRICT,
      principal_amount numeric(14,2) NOT NULL DEFAULT 0 CHECK (principal_amount >= 0),
      interest_amount numeric(14,2) NOT NULL DEFAULT 0 CHECK (interest_amount >= 0),
      CHECK (principal_amount + interest_amount > 0),
      UNIQUE (receipt_id,installment_id)
    );
    CREATE INDEX IF NOT EXISTS finance_allocations_installment ON finance_allocations(installment_id);
    CREATE TABLE IF NOT EXISTS finance_loan_closures (
      loan_id uuid PRIMARY KEY REFERENCES finance_loans(id) ON DELETE RESTRICT,
      org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
      final_receipt_id uuid REFERENCES finance_receipts(id) ON DELETE RESTRICT,
      waived_interest numeric(14,2) NOT NULL DEFAULT 0 CHECK (waived_interest >= 0),
      late_fee_due numeric(14,2) NOT NULL DEFAULT 0 CHECK (late_fee_due >= 0),
      waived_late_fee numeric(14,2) NOT NULL DEFAULT 0 CHECK (waived_late_fee >= 0),
      reason text NOT NULL,
      closed_on date NOT NULL,
      closed_by uuid REFERENCES users(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS finance_waiver_allocations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      loan_id uuid NOT NULL REFERENCES finance_loan_closures(loan_id) ON DELETE RESTRICT,
      installment_id uuid NOT NULL REFERENCES finance_installments(id) ON DELETE RESTRICT,
      interest_amount numeric(14,2) NOT NULL CHECK (interest_amount > 0),
      UNIQUE (loan_id,installment_id)
    );
    ALTER TABLE finance_loan_closures ADD COLUMN IF NOT EXISTS late_fee_due numeric(14,2) NOT NULL DEFAULT 0;
    CREATE TABLE IF NOT EXISTS finance_documents (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
      loan_id uuid NOT NULL REFERENCES finance_loans(id) ON DELETE CASCADE,
      payment_id uuid REFERENCES finance_payments(id) ON DELETE SET NULL,
      receipt_id uuid REFERENCES finance_receipts(id) ON DELETE RESTRICT,
      category text NOT NULL CHECK (category IN ('identity','agreement','cheque','bank','receipt','other')),
      title text NOT NULL,
      file_name text NOT NULL,
      mime_type text NOT NULL,
      size_bytes bigint NOT NULL CHECK (size_bytes > 0),
      storage_key text NOT NULL,
      uploaded_by uuid REFERENCES users(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS finance_documents_loan ON finance_documents(loan_id,created_at DESC);
    ALTER TABLE finance_documents ADD COLUMN IF NOT EXISTS receipt_id uuid REFERENCES finance_receipts(id) ON DELETE RESTRICT;
    INSERT INTO finance_receipts (id,org_id,loan_id,kind,amount,late_fee_amount,paid_on,mode,reference,recorded_by,created_at)
      SELECT fp.id,fp.org_id,fi.loan_id,'payment',fp.amount,fp.late_fee,fp.paid_on,fp.mode,fp.reference,fp.recorded_by,fp.created_at
      FROM finance_payments fp JOIN finance_installments fi ON fi.id=fp.installment_id
      ON CONFLICT (id) DO NOTHING;
    INSERT INTO finance_allocations (receipt_id,installment_id,principal_amount,interest_amount)
      SELECT fp.id,fp.installment_id,
        LEAST(fi.principal_due,GREATEST(0,fp.amount-fp.late_fee-LEAST(fi.interest_due,fp.amount-fp.late_fee))),
        LEAST(fi.interest_due,fp.amount-fp.late_fee)
      FROM finance_payments fp JOIN finance_installments fi ON fi.id=fp.installment_id
      WHERE fp.amount > fp.late_fee
      ON CONFLICT (receipt_id,installment_id) DO NOTHING;
    UPDATE finance_documents SET receipt_id=payment_id WHERE payment_id IS NOT NULL AND receipt_id IS NULL;
    INSERT INTO finance_loan_closures (loan_id,org_id,final_receipt_id,reason,closed_on,closed_by)
      SELECT f.id,f.org_id,last_receipt.id,'Migrated closed loan: scheduled EMIs paid',
        COALESCE(last_receipt.paid_on,CURRENT_DATE),last_receipt.recorded_by
      FROM finance_loans f
      LEFT JOIN LATERAL (SELECT id,paid_on,recorded_by FROM finance_receipts
        WHERE loan_id=f.id ORDER BY paid_on DESC,created_at DESC,id DESC LIMIT 1) last_receipt ON true
      WHERE f.status='closed' AND NOT EXISTS (SELECT 1 FROM finance_loan_closures c WHERE c.loan_id=f.id)
      ON CONFLICT DO NOTHING;
    -- Legacy closure and waiver rows are immutable in normal operation. The upgrade must
    -- backfill their new IDs before restoring the protection at the end of this transaction.
    DROP TRIGGER IF EXISTS finance_ledger_immutable ON finance_loan_closures;
    DROP TRIGGER IF EXISTS finance_ledger_immutable ON finance_waiver_allocations;
    ALTER TABLE finance_loan_closures ADD COLUMN IF NOT EXISTS id uuid DEFAULT gen_random_uuid();
    UPDATE finance_loan_closures SET id=gen_random_uuid() WHERE id IS NULL;
    ALTER TABLE finance_loan_closures ALTER COLUMN id SET NOT NULL;
    ALTER TABLE finance_waiver_allocations ADD COLUMN IF NOT EXISTS closure_id uuid;
    UPDATE finance_waiver_allocations w SET closure_id=c.id FROM finance_loan_closures c
      WHERE w.closure_id IS NULL AND w.loan_id=c.loan_id;
    DO $$
    BEGIN
      IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='finance_waiver_allocations'::regclass
        AND conname='finance_waiver_allocations_loan_id_fkey'
        AND confrelid='finance_loan_closures'::regclass) THEN
        ALTER TABLE finance_waiver_allocations DROP CONSTRAINT finance_waiver_allocations_loan_id_fkey;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='finance_waiver_allocations'::regclass
        AND conname='finance_waiver_allocations_loan_id_fkey') THEN
        ALTER TABLE finance_waiver_allocations ADD CONSTRAINT finance_waiver_allocations_loan_id_fkey
          FOREIGN KEY (loan_id) REFERENCES finance_loans(id) ON DELETE RESTRICT;
      END IF;
      IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='finance_loan_closures'::regclass
        AND conname='finance_loan_closures_pkey' AND pg_get_constraintdef(oid)='PRIMARY KEY (loan_id)') THEN
        ALTER TABLE finance_loan_closures DROP CONSTRAINT finance_loan_closures_pkey;
        ALTER TABLE finance_loan_closures ADD CONSTRAINT finance_loan_closures_pkey PRIMARY KEY (id);
      END IF;
    END $$;
    CREATE INDEX IF NOT EXISTS finance_loan_closures_loan ON finance_loan_closures(loan_id,created_at DESC);
    ALTER TABLE finance_waiver_allocations DROP CONSTRAINT IF EXISTS finance_waiver_allocations_loan_id_installment_id_key;
    ALTER TABLE finance_waiver_allocations ALTER COLUMN closure_id SET NOT NULL;
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='finance_waiver_allocations'::regclass
        AND conname='finance_waiver_allocations_closure_id_fkey') THEN
        ALTER TABLE finance_waiver_allocations ADD CONSTRAINT finance_waiver_allocations_closure_id_fkey
          FOREIGN KEY (closure_id) REFERENCES finance_loan_closures(id) ON DELETE RESTRICT;
      END IF;
    END $$;
    CREATE UNIQUE INDEX IF NOT EXISTS finance_waiver_allocations_closure_installment
      ON finance_waiver_allocations(closure_id,installment_id);
    CREATE TABLE IF NOT EXISTS finance_receipt_reversals (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
      loan_id uuid NOT NULL REFERENCES finance_loans(id) ON DELETE RESTRICT,
      receipt_id uuid NOT NULL UNIQUE REFERENCES finance_receipts(id) ON DELETE RESTRICT,
      closure_id uuid UNIQUE,
      amount numeric(14,2) NOT NULL CHECK (amount > 0),
      late_fee_amount numeric(14,2) NOT NULL DEFAULT 0 CHECK (late_fee_amount >= 0),
      reason text NOT NULL CHECK (length(btrim(reason)) > 0),
      reversed_by uuid REFERENCES users(id) ON DELETE SET NULL,
      reversed_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS finance_reversals_loan ON finance_receipt_reversals(loan_id,reversed_at DESC);
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='finance_receipt_reversals'::regclass
        AND conname='finance_receipt_reversals_closure_id_fkey') THEN
        ALTER TABLE finance_receipt_reversals ADD CONSTRAINT finance_receipt_reversals_closure_id_fkey
          FOREIGN KEY (closure_id) REFERENCES finance_loan_closures(id) ON DELETE RESTRICT;
      END IF;
    END $$;
    CREATE OR REPLACE FUNCTION reject_finance_ledger_change() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      RAISE EXCEPTION 'Finance ledger entries cannot be changed or deleted';
    END $$;
    DO $$
    DECLARE table_name text;
    BEGIN
      FOREACH table_name IN ARRAY ARRAY['finance_payments','finance_receipts','finance_allocations','finance_loan_closures','finance_waiver_allocations','finance_receipt_reversals'] LOOP
        IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='finance_ledger_immutable' AND tgrelid=to_regclass(table_name)) THEN
          EXECUTE format('CREATE TRIGGER finance_ledger_immutable BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION reject_finance_ledger_change()', table_name);
        END IF;
      END LOOP;
    END $$;
    CREATE TABLE IF NOT EXISTS finance_reminder_deliveries (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
      installment_id uuid NOT NULL REFERENCES finance_installments(id) ON DELETE CASCADE,
      kind text NOT NULL CHECK (kind IN ('before_3','before_1','overdue')),
      channel text NOT NULL CHECK (channel IN ('whatsapp','sms','email','in_app')),
      status text NOT NULL CHECK (status IN ('sending','sent','failed','skipped')),
      error text,
      external_id text,
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (installment_id,kind,channel)
    );
    ALTER TABLE finance_reminder_deliveries DROP CONSTRAINT IF EXISTS finance_reminder_deliveries_channel_check;
    ALTER TABLE finance_reminder_deliveries ADD CONSTRAINT finance_reminder_deliveries_channel_check
      CHECK (channel IN ('whatsapp','sms','email','in_app'));
    ALTER TABLE finance_reminder_deliveries DROP CONSTRAINT IF EXISTS finance_reminder_deliveries_status_check;
    ALTER TABLE finance_reminder_deliveries ADD CONSTRAINT finance_reminder_deliveries_status_check
      CHECK (status IN ('reserved','sending','sent','failed','skipped','uncertain'));
    ALTER TABLE finance_reminder_deliveries ADD COLUMN IF NOT EXISTS attempt_id uuid;
    ALTER TABLE finance_reminder_deliveries ADD COLUMN IF NOT EXISTS review_note text;
    ALTER TABLE finance_reminder_deliveries ADD COLUMN IF NOT EXISTS reviewed_by uuid REFERENCES users(id) ON DELETE SET NULL;
    ALTER TABLE finance_reminder_deliveries ADD COLUMN IF NOT EXISTS reviewed_at timestamptz;
  `);
  await privatizeLegacyUploads(db);
  console.log('✓ Database migrations applied');
}

if (process.argv[1]?.endsWith('migrations.js')) {
  runMigrations()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('Migration error:', err.message);
      process.exit(1);
    });
}
