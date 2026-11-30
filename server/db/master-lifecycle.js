import { masterPool } from '../src/lib/tenant-db.js';
import { migrateMasterBilling } from './master-billing.js';

export async function migrateMasterLifecycle(db = masterPool) {
  await db.query(`
    ALTER TABLE tenants ADD COLUMN IF NOT EXISTS provisioning_state text NOT NULL DEFAULT 'ready'
      CHECK (provisioning_state IN ('provisioning','failed','ready'));
    ALTER TABLE tenants ADD COLUMN IF NOT EXISTS provisioning_error text;
    ALTER TABLE tenants ADD COLUMN IF NOT EXISTS provisioning_duration_days integer;
    ALTER TABLE tenants ADD COLUMN IF NOT EXISTS managed_database boolean NOT NULL DEFAULT false;
    ALTER TABLE tenants ADD COLUMN IF NOT EXISTS deletion_state text NOT NULL DEFAULT 'none'
      CHECK (deletion_state IN ('none','scheduled','purging','deleted'));
    ALTER TABLE tenants ADD COLUMN IF NOT EXISTS delete_after timestamptz;
    ALTER TABLE tenants ADD COLUMN IF NOT EXISTS deletion_requested_by uuid REFERENCES super_admins(id) ON DELETE SET NULL;
    ALTER TABLE tenants ADD COLUMN IF NOT EXISTS deletion_backup_ref text;
    ALTER TABLE tenants ADD COLUMN IF NOT EXISTS deletion_error text;
    ALTER TABLE tenants ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
  `);
  await migrateMasterBilling(db);
  await db.query(`
    ALTER TABLE super_admins ADD COLUMN IF NOT EXISTS active boolean NOT NULL DEFAULT true;
    CREATE TABLE IF NOT EXISTS super_admin_sessions (
      token_hash text PRIMARY KEY,
      admin_id uuid NOT NULL REFERENCES super_admins(id) ON DELETE CASCADE,
      expires_at timestamptz NOT NULL
    );
    CREATE INDEX IF NOT EXISTS super_admin_sessions_admin ON super_admin_sessions(admin_id);
    CREATE INDEX IF NOT EXISTS super_admin_sessions_expiry ON super_admin_sessions(expires_at);
    CREATE OR REPLACE FUNCTION revoke_super_admin_sessions() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      DELETE FROM super_admin_sessions WHERE admin_id=OLD.id;
      RETURN NEW;
    END;
    $$;
    CREATE OR REPLACE TRIGGER super_admin_account_changed
      AFTER UPDATE ON super_admins FOR EACH ROW
      WHEN (OLD.active IS DISTINCT FROM NEW.active OR OLD.role IS DISTINCT FROM NEW.role
        OR OLD.password_hash IS DISTINCT FROM NEW.password_hash)
      EXECUTE FUNCTION revoke_super_admin_sessions();
  `);
}
