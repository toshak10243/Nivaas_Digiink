import { pool } from '../src/db.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../src/config.js';

function legacyUploadFilename(url, orgId) {
  if (typeof url !== 'string') return null;
  const match = /^\/uploads\/([0-9a-f-]{36})\/([0-9a-f-]{36}\.(?:jpg|png|webp|gif|heic|mp4|mov|webm|pdf))$/i.exec(url);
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
  const ticketFiles = await db.query(`SELECT f.id, f.url, t.org_id FROM ticket_files f JOIN tickets t ON t.id = f.ticket_id WHERE f.url LIKE '/uploads/%'`);
  for (const row of ticketFiles.rows) {
    const filename = legacyUploadFilename(row.url, row.org_id);
    if (!filename) continue;
    const key = await movePrivateFile(row.org_id, filename);
    await db.query('UPDATE ticket_files SET url = $2 WHERE id = $1', [row.id, key]);
  }

  const users = await db.query(`SELECT id, org_id, profile FROM users WHERE profile ? 'avatar_url'`);
  for (const user of users.rows) {
    const filename = legacyUploadFilename(user.profile?.avatar_url, user.org_id);
    if (!filename) continue;
    const avatarPath = await movePrivateFile(user.org_id, filename);
    const profile = { ...user.profile, avatar_path: avatarPath };
    delete profile.avatar_url;
    await db.query('UPDATE users SET profile = $2 WHERE id = $1', [user.id, JSON.stringify(profile)]);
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
  await privatizeLegacyUploads(db);
  console.log('✓ Database migrations applied');
}

if (process.argv[1]?.endsWith('migrations.js')) {
  runMigrations()
    .then(() => process.exit(0))
    .catch(err => {
      console.error('Migration error:', err.message);
      process.exit(1);
    });
}

