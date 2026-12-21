-- Nivaas — Builder OS · PostgreSQL schema
-- Safe to run more than once (IF NOT EXISTS everywhere).
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- A builder / developer company. Everything else belongs to one org.
CREATE TABLE IF NOT EXISTS orgs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name          text NOT NULL,
  logo_url      text,
  phone         text,
  email         text,
  address       text,
  rera_promoter text,
  settings      jsonb NOT NULL DEFAULT '{}',     -- routing, SLA, charges defaults (see src/settings.js)
  bridge_secret text NOT NULL DEFAULT encode(gen_random_bytes(18), 'hex'),  -- LeadSathi → Nivaas webhook secret
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- Everyone who logs in. role decides what they see.
CREATE TABLE IF NOT EXISTS teams (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('admin','sales','broker','maintenance','staff')),
  name text NOT NULL CHECK (length(trim(name)) > 0),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, role, name),
  UNIQUE (id, org_id, role)
);
CREATE UNIQUE INDEX IF NOT EXISTS teams_org_role_name_ci ON teams(org_id, role, lower(name));

--   admin       builder owner / office
--   sales       in-house sales agent (salary + incentive, has an AI twin)
--   broker      channel partner (commission)
--   maintenance after-sales team
--   customer    flat buyer (portal + tickets)
CREATE TABLE IF NOT EXISTS users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  role          text NOT NULL CHECK (role IN ('admin','sales','broker','maintenance','staff','customer')),
  team_id       uuid,
  name          text NOT NULL,
  email         text NOT NULL,
  phone         text,
  password_hash text NOT NULL,
  active        boolean NOT NULL DEFAULT true,
  -- role-specific details:
  --  sales:  {salary, incentive:{type:'flat'|'percent', value}, target_units, availability:'available'|'busy'|'away',
  --           ai_twin:{mode:'off'|'away'|'always', reply_after_min, signature}}
  --  broker: {firm, rera_agent_no, gstin, commission:{type:'percent'|'flat', value}, city}
  --  maintenance: {skills:[...]}
  profile       jsonb NOT NULL DEFAULT '{}',
  last_login    timestamptz,
  must_change_password boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now(),
  joining_date  date NOT NULL DEFAULT current_date,
  UNIQUE (org_id, email)
);
CREATE INDEX IF NOT EXISTS users_org_role ON users(org_id, role);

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
  UNIQUE (org_id, user_id, day)
);
CREATE INDEX IF NOT EXISTS hr_attendance_org_day ON hr_attendance(org_id, day);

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
CREATE INDEX IF NOT EXISTS hr_appraisals_user_date ON hr_appraisals(user_id, appraisal_date DESC, created_at DESC);
DROP TRIGGER IF EXISTS hr_appraisals_immutable ON hr_appraisals;
CREATE TRIGGER hr_appraisals_immutable BEFORE UPDATE OR DELETE ON hr_appraisals
  FOR EACH ROW EXECUTE FUNCTION prevent_team_history_changes();

CREATE TABLE IF NOT EXISTS projects (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id         uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  name           text NOT NULL,
  tagline        text,
  description    text,
  location       text,
  city           text,
  map_url        text,
  rera_no        text,
  status         text NOT NULL DEFAULT 'under_construction' CHECK (status IN ('pre_launch','under_construction','ready')),
  possession     text,                 -- "Dec 2027"
  rate_sqft      numeric NOT NULL DEFAULT 0,   -- base rate on super built-up area
  -- {parking, club, maintenance_deposit, gst_pct, stamp_pct, registration}
  charges        jsonb NOT NULL DEFAULT '{}',
  payment_plan   jsonb NOT NULL DEFAULT '[]',  -- [{milestone, pct}]
  amenities      text[] NOT NULL DEFAULT '{}',
  highlights     text[] NOT NULL DEFAULT '{}',
  cover_url      text,
  brochure_url   text,
  sales_pool     uuid[] NOT NULL DEFAULT '{}', -- users who receive this project's leads (empty = all sales)
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS towers (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name       text NOT NULL,
  floors     int  NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS unit_types (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id    uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name          text NOT NULL,         -- "3 BHK Premium"
  bhk           numeric NOT NULL,
  carpet_sqft   numeric NOT NULL,
  builtup_sqft  numeric NOT NULL,
  super_sqft    numeric NOT NULL,
  bathrooms     int NOT NULL DEFAULT 2,
  balconies     int NOT NULL DEFAULT 1,
  floorplan_url text
);

CREATE TABLE IF NOT EXISTS units (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id    uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  tower_id      uuid REFERENCES towers(id) ON DELETE SET NULL,
  unit_type_id  uuid REFERENCES unit_types(id) ON DELETE SET NULL,
  unit_no       text NOT NULL,         -- "302-F"
  floor         int  NOT NULL,
  facing        text,
  plc_pct       numeric NOT NULL DEFAULT 0,   -- preferential location charge (corner, park facing …)
  price_override numeric,                     -- set to fix a unit's price manually
  status        text NOT NULL DEFAULT 'available' CHECK (status IN ('available','hold','booked','sold','blocked')),
  hold_by       uuid REFERENCES users(id) ON DELETE SET NULL,
  hold_until    timestamptz,
  notes         text,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, unit_no)
);
CREATE INDEX IF NOT EXISTS units_project ON units(project_id, status);

-- Photos, videos, floor plans, brochures. url = /uploads/... or an external https link (YouTube etc.)
CREATE TABLE IF NOT EXISTS media (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  project_id   uuid REFERENCES projects(id) ON DELETE CASCADE,
  unit_type_id uuid REFERENCES unit_types(id) ON DELETE CASCADE,
  unit_id      uuid REFERENCES units(id) ON DELETE CASCADE,
  kind         text NOT NULL CHECK (kind IN ('image','video','floorplan','brochure','youtube')),
  url          text NOT NULL,
  title        text,
  sort         int NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS project_updates (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id   uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  tower_id     text,
  stage_name   text,
  progress_pct int NOT NULL DEFAULT 0,
  next_milestone text,
  next_milestone_date date,
  title        text NOT NULL,
  body         text,
  media_url    text,
  media_urls   jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at   timestamptz NOT NULL DEFAULT now()
);

-- ---------- Sales pipeline ----------
CREATE SEQUENCE IF NOT EXISTS lead_number_seq;
CREATE OR REPLACE FUNCTION allocate_lead_number() RETURNS text AS $$
DECLARE n bigint;
BEGIN
  n := nextval('lead_number_seq');
  RETURN 'NIV-L-' || lpad(n::text, GREATEST(6, length(n::text)), '0');
END;
$$ LANGUAGE plpgsql;
CREATE TABLE IF NOT EXISTS leads (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_number   text NOT NULL UNIQUE,
  org_id        uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  project_id    uuid REFERENCES projects(id) ON DELETE SET NULL,
  name          text,
  phone         text,
  email         text,
  source        text NOT NULL DEFAULT 'manual',   -- leadsathi | share_link | broker | walk_in | manual | whatsapp
  source_ref    text,                             -- LeadSathi conversation id, share token …
  meta_contact_id text,
  campaign_name text,
  adset_name    text,
  ad_name       text,
  whatsapp_consent text NOT NULL DEFAULT 'unknown',
  whatsapp_consent_updated_at timestamptz,
  stage         text NOT NULL DEFAULT 'new' CHECK (stage IN ('new','contacted','qualified','visit_scheduled','visit_done','negotiation','booked','lost')),
  temperature   text NOT NULL DEFAULT 'warm' CHECK (temperature IN ('hot','warm','cold')),
  budget        text,
  config_pref   text,                             -- "3 BHK"
  purpose       text,                             -- self use / investment
  timeline      text,
  ai_summary    text,
  notes         text,
  assigned_to   uuid REFERENCES users(id) ON DELETE SET NULL,   -- sales agent or broker
  assigned_at   timestamptz,
  first_touch_at timestamptz,                     -- when the assignee (or their AI twin) first replied
  reassign_count int NOT NULL DEFAULT 0,
  broker_id     uuid REFERENCES users(id) ON DELETE SET NULL,   -- broker who registered / sourced it
  unit_id       uuid REFERENCES units(id) ON DELETE SET NULL,   -- unit they are looking at
  lost_reason   text,
  followup_at   timestamptz,
  followup_type text DEFAULT 'call',
  followup_note text,
  handover_summary jsonb DEFAULT '{}'::jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS leads_org_stage ON leads(org_id, stage);
CREATE INDEX IF NOT EXISTS leads_assigned ON leads(assigned_to);
CREATE UNIQUE INDEX IF NOT EXISTS leads_org_phone ON leads(org_id, phone) WHERE phone IS NOT NULL AND stage <> 'lost';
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

CREATE TABLE IF NOT EXISTS lead_events (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id    uuid NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  actor_id   uuid REFERENCES users(id) ON DELETE SET NULL,
  kind       text NOT NULL,   -- created | assigned | stage | note | visit | share_view | ai | call | reassigned | followup
  body       text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS lead_events_lead ON lead_events(lead_id, created_at);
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

CREATE TABLE IF NOT EXISTS site_visits (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id         uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  lead_id        uuid NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  project_id     uuid REFERENCES projects(id) ON DELETE SET NULL,
  agent_id       uuid REFERENCES users(id) ON DELETE SET NULL,
  scheduled_at   timestamptz,
  status         text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('to_confirm','scheduled','confirmed','done','no_show','cancelled','rescheduled')),
  visitors_count int NOT NULL DEFAULT 1,
  transport      text,
  pickup_address text,
  interested_unit text,
  rating         int,
  feedback       text,
  evidence_passport jsonb DEFAULT '{}'::jsonb,
  source         text NOT NULL DEFAULT 'employee',
  scheduled_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  chat_id        uuid,
  confirmation_note text,
  created_at     timestamptz NOT NULL DEFAULT now()
);

-- One link per (sender, project/unit, optional lead). Public page: /s/:token
CREATE TABLE IF NOT EXISTS share_links (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  token       text UNIQUE NOT NULL DEFAULT encode(gen_random_bytes(8), 'hex'),
  created_by  uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id  uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  unit_id     uuid REFERENCES units(id) ON DELETE CASCADE,
  lead_id     uuid REFERENCES leads(id) ON DELETE SET NULL,
  views       int NOT NULL DEFAULT 0,
  last_viewed timestamptz,
  expires_at  timestamptz DEFAULT (now() + interval '30 days'),
  disabled_at timestamptz,
  disabled_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS share_links_org_lead ON share_links(org_id,lead_id,created_at DESC);
CREATE TABLE IF NOT EXISTS share_link_opens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  share_link_id uuid NOT NULL REFERENCES share_links(id) ON DELETE CASCADE,
  opened_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS share_link_opens_link_time ON share_link_opens(share_link_id,opened_at DESC);

-- ---------- Sales → money ----------
CREATE TABLE IF NOT EXISTS bookings (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id         uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  unit_id        uuid NOT NULL REFERENCES units(id),
  lead_id        uuid NOT NULL REFERENCES leads(id) ON DELETE RESTRICT,
  customer_id    uuid REFERENCES users(id) ON DELETE SET NULL,
  sold_by        uuid REFERENCES users(id) ON DELETE SET NULL,   -- sales agent
  broker_id      uuid REFERENCES users(id) ON DELETE SET NULL,
  deal_value     numeric NOT NULL,
  discount       numeric NOT NULL DEFAULT 0,
  booking_amount numeric NOT NULL DEFAULT 0,
  booking_date   date NOT NULL DEFAULT current_date,
  possession_date date,
  booking_origin text NOT NULL DEFAULT 'sale' CHECK (booking_origin IN ('sale','home_owner')),
  status         text NOT NULL DEFAULT 'booked' CHECK (status IN ('booked','agreement','registered','possession','cancelled')),
  schedule       jsonb NOT NULL DEFAULT '[]',  -- [{milestone, pct, amount, due}]
  handover_status text NOT NULL DEFAULT 'pending',
  handover_docs  jsonb NOT NULL DEFAULT '{}'::jsonb,
  registry_checklist jsonb NOT NULL DEFAULT '{"pan_verified":false,"aadhar_verified":false,"form_26qb_tds":false,"bank_noc":false,"signatory_assigned":false,"status":"pending"}'::jsonb,
  notes          text,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS bookings_unit_live ON bookings(unit_id) WHERE status <> 'cancelled';
CREATE TABLE IF NOT EXISTS booking_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id uuid NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  actor_id uuid REFERENCES users(id) ON DELETE SET NULL,
  kind text NOT NULL CHECK (kind IN ('status','handover','registry')),
  detail text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS booking_events_booking ON booking_events(booking_id,created_at DESC);
CREATE OR REPLACE FUNCTION preserve_booking_lead() RETURNS trigger AS $$
BEGIN
  IF NEW.lead_id IS DISTINCT FROM OLD.lead_id THEN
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

-- Auditable unit price offers. Discounts can only be booked from an approved quote.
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

CREATE TABLE IF NOT EXISTS payments (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id uuid NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  amount     numeric NOT NULL,
  paid_on    date NOT NULL DEFAULT current_date,
  mode       text,          -- NEFT / cheque / UPI
  ref        text,
  milestone  text,
  created_at timestamptz NOT NULL DEFAULT now()
);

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
CREATE TABLE IF NOT EXISTS finance_reminder_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  installment_id uuid NOT NULL REFERENCES finance_installments(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('before_3','before_1','overdue')),
  channel text NOT NULL CHECK (channel IN ('whatsapp','sms','email','in_app')),
  status text NOT NULL CHECK (status IN ('reserved','sending','sent','failed','skipped','uncertain')),
  error text,
  external_id text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  attempt_id uuid,
  review_note text,
  reviewed_by uuid REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at timestamptz,
  UNIQUE (installment_id,kind,channel)
);

-- Broker commission and sales incentive, one row per person per booking
CREATE TABLE IF NOT EXISTS commissions (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  booking_id uuid NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       text NOT NULL CHECK (kind IN ('broker_commission','sales_incentive')),
  basis      text,          -- "2% of ₹92,40,000"
  amount     numeric NOT NULL,
  status     text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','paid','void')),
  paid_on    date,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ---------- After-sales ----------
CREATE TABLE IF NOT EXISTS tickets (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  number      serial,
  booking_id  uuid REFERENCES bookings(id) ON DELETE SET NULL,
  unit_id     uuid REFERENCES units(id) ON DELETE SET NULL,
  customer_id uuid REFERENCES users(id) ON DELETE SET NULL,
  category    text NOT NULL,   -- seepage | plumbing | electrical | carpentry | paint | lift | other
  title       text NOT NULL,
  description text,
  priority    text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','urgent')),
  status      text NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','resolved','closed')),
  assigned_to uuid REFERENCES users(id) ON DELETE SET NULL,
  sla_due_at  timestamptz NOT NULL,
  resolved_at timestamptz,
  rating      int,
  sla_alerted boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS ticket_files (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id  uuid NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  url        text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS ticket_comments (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id  uuid NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  author_id  uuid REFERENCES users(id) ON DELETE SET NULL,
  body       text NOT NULL,
  internal   boolean NOT NULL DEFAULT false,   -- hidden from the customer
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ---------- WhatsApp: main number + one number per sales agent ----------
CREATE TABLE IF NOT EXISTS wa_numbers (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  user_id         uuid REFERENCES users(id) ON DELETE CASCADE,   -- null = builder main number
  phone_number_id text UNIQUE NOT NULL,
  waba_id         text,
  display         text,
  access_token    text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);

-- Meta Pages used for Facebook Lead Ads. Access tokens are never returned by the API.
CREATE TABLE IF NOT EXISTS meta_pages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  page_id text NOT NULL,
  page_name text,
  instagram_account_id text,
  access_token text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (page_id)
);

CREATE TABLE IF NOT EXISTS meta_conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  meta_page_id uuid NOT NULL REFERENCES meta_pages(id) ON DELETE CASCADE,
  lead_id uuid NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  platform text NOT NULL CHECK (platform IN ('messenger','instagram')),
  contact_id text NOT NULL,
  last_customer_at timestamptz,
  last_agent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (meta_page_id, platform, contact_id)
);
CREATE TABLE IF NOT EXISTS meta_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES meta_conversations(id) ON DELETE CASCADE,
  sender text NOT NULL CHECK (sender IN ('customer','agent','system')),
  body text NOT NULL,
  external_id text UNIQUE,
  delivery_status text,
  delivery_error text,
  status_updated_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS meta_messages_conversation ON meta_messages(conversation_id, created_at);

CREATE TABLE IF NOT EXISTS meta_lead_events (
  leadgen_id text PRIMARY KEY,
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  lead_id uuid REFERENCES leads(id) ON DELETE SET NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS chats (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  lead_id          uuid NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  wa_number_id     uuid REFERENCES wa_numbers(id) ON DELETE SET NULL,
  agent_id         uuid REFERENCES users(id) ON DELETE SET NULL,
  ai_enabled       boolean NOT NULL DEFAULT true,
  last_customer_at timestamptz,
  last_agent_at    timestamptz,
  pending_ai_at    timestamptz,     -- AI twin will answer at this time unless the agent replies first
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (lead_id, wa_number_id)
);
CREATE TABLE IF NOT EXISTS chat_messages (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  chat_id    uuid NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  sender     text NOT NULL CHECK (sender IN ('customer','ai','agent','system')),
  body       text NOT NULL,
  ext_id     text,
  delivery_status text,
  delivery_error text,
  status_updated_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS chat_messages_chat ON chat_messages(chat_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS chat_messages_ext ON chat_messages(ext_id) WHERE ext_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS visit_reminder_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  visit_id uuid NOT NULL REFERENCES site_visits(id) ON DELETE CASCADE,
  hours_before int NOT NULL,
  channel text NOT NULL CHECK (channel IN ('whatsapp')),
  status text NOT NULL CHECK (status IN ('sending','accepted','sent','delivered','read','failed','skipped')),
  external_id text UNIQUE,
  error text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (visit_id, hours_before, channel)
);

CREATE TABLE IF NOT EXISTS notifications (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  user_id    uuid REFERENCES users(id) ON DELETE CASCADE,   -- null = all admins
  kind       text NOT NULL,
  body       text NOT NULL,
  link       text,
  read       boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS notif_user ON notifications(org_id, user_id, read);
