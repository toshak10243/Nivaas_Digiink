// Automated Database-per-Tenant Provisioner
import pg from 'pg';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { config } from '../config.js';
import { deriveDbUrl, masterDb, masterPool } from '../lib/tenant-db.js';
import { fail } from '../lib/auth.js';
import { email, text } from '../lib/validate.js';
import { requireCatalogPlan } from '../lib/subscription-plans.js';
import { migrateTenantDatabase } from '../../db/setup-db.js';
import { sendTenantWelcomeEmail } from './mailer.js';

const RESERVED_SLUGS = new Set([
  'admin',
  'api',
  'app',
  'www',
  'mail',
  'superadmin',
  'billing',
  'root',
  'support',
  'nivaas',
  'static',
  'assets',
  'public',
  'auth',
  'webhook',
  'dashboard',
  'login',
  'signup',
  'staging',
  'dev',
  'test',
  'demo',
]);

export function validateSlug(rawSlug) {
  const slug = String(rawSlug || '')
    .trim()
    .toLowerCase();
  if (slug.length < 3 || slug.length > 30) {
    throw new Error('Subdomain must be between 3 and 30 characters long');
  }
  if (!/^[a-z0-9][a-z0-9-]*[a-z0-9]$/.test(slug)) {
    throw new Error(
      'Subdomain can only contain lowercase letters, numbers, and hyphens (cannot start or end with a hyphen)',
    );
  }
  if (RESERVED_SLUGS.has(slug)) {
    throw new Error(`Subdomain "${slug}" is reserved. Please choose another.`);
  }
  return slug;
}

export function tenantDatabaseClient(database) {
  const url = new URL(deriveDbUrl(database));
  url.searchParams.delete('options');
  return new pg.Client({ connectionString: url.href, connectionTimeoutMillis: 5000 });
}

export function generateTempPassword() {
  const rand = crypto.randomBytes(4).toString('hex');
  return `Nivaas@${rand}`;
}

export const isManagedDatabaseName = (name) => /^nivaas_t_[a-f0-9]{32}$/.test(name || '');
const newDatabaseName = () => 'nivaas_t_' + crypto.randomUUID().replaceAll('-', '');
export const databaseMarker = (tenantId) => 'nivaas:tenant:' + tenantId;

// Keep the same lock for provisioning, retry and deprovisioning across app processes.
export async function withTenantLifecycle(operation) {
  const client = await masterPool.connect();
  try {
    await client.query("SELECT pg_advisory_lock(hashtext('nivaas:tenant-lifecycle'))");
    const one = async (sql, params) => (await client.query(sql, params)).rows[0] || null;
    return await operation(one, client);
  } finally {
    let releaseError;
    try {
      await client.query("SELECT pg_advisory_unlock(hashtext('nivaas:tenant-lifecycle'))");
    } catch (error) {
      releaseError = error;
    }
    client.release(releaseError);
  }
}

export async function lookupManagedDatabase(client, dbName) {
  const result = await client.query(
    `SELECT shobj_description(oid, 'pg_database') AS marker
    FROM pg_database WHERE datname=$1`,
    [dbName],
  );
  return result.rows[0] || null;
}

async function reserveDatabase(tenant, one) {
  const root = tenantDatabaseClient('postgres');
  try {
    await root.connect();
    if (!tenant.managed_database || !isManagedDatabaseName(tenant.db_name))
      throw new Error('Provisioning reservation does not own a managed database.');
    const marker = databaseMarker(tenant.id);
    const current = await lookupManagedDatabase(root, tenant.db_name);
    if (current?.marker === marker) return tenant;
    if (current) {
      // A crash between CREATE and COMMENT leaves an unclaimed database. Never adopt it.
      console.warn('[provisioner] Unclaimed database left for operator review:', tenant.db_name);
      tenant = await one(
        'UPDATE tenants SET db_name=$2, updated_at=now() WHERE id=$1 RETURNING *',
        [tenant.id, newDatabaseName()],
      );
    }
    await root.query(`CREATE DATABASE "${tenant.db_name}"`);
    await root.query(`COMMENT ON DATABASE "${tenant.db_name}" IS '${marker}'`);
    return tenant;
  } finally {
    await root.end().catch(() => {});
  }
}

async function seedTenant(tenant, password) {
  const client = tenantDatabaseClient(tenant.db_name);
  try {
    await client.connect();
    await migrateTenantDatabase(client);
    const hash = await bcrypt.hash(password, 10);
    await client.query('BEGIN');
    try {
      await client.query(
        `INSERT INTO orgs (id,name,email,phone) VALUES ($1,$2,$3,$4) ON CONFLICT (id) DO NOTHING`,
        [tenant.id, tenant.name, tenant.admin_email, tenant.phone],
      );
      const team = await client.query(
        `INSERT INTO teams (org_id,role,name) VALUES ($1,'admin','Admin Team')
        ON CONFLICT (org_id,role,name) DO UPDATE SET name=EXCLUDED.name RETURNING id`,
        [tenant.id],
      );
      const admin = await client.query(
        `INSERT INTO users (org_id,role,team_id,name,email,phone,password_hash,must_change_password)
        VALUES ($1,'admin',$6,$2,$3,$4,$5,true)
        ON CONFLICT (org_id,email) DO UPDATE SET password_hash=EXCLUDED.password_hash
        WHERE users.role='admin' AND users.must_change_password
        RETURNING id`,
        [tenant.id, tenant.admin_name, tenant.admin_email, tenant.phone, hash, team.rows[0].id],
      );
      if (admin.rowCount !== 1)
        throw new Error('Existing administrator does not match the provisioning reservation.');
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    }
  } finally {
    await client.end().catch(() => {});
  }
}

async function finishProvisioning(tenant, one) {
  if (tenant.deletion_state !== 'none')
    throw fail(409, 'This workspace is in the deletion process.');
  if (tenant.provisioning_state === 'ready') return { tenant, alreadyProvisioned: true };
  const tempPassword = generateTempPassword();
  await one(
    "UPDATE tenants SET provisioning_state='provisioning', provisioning_error=NULL, updated_at=now() WHERE id=$1 RETURNING id",
    [tenant.id],
  );
  try {
    tenant = await reserveDatabase(tenant, one);
    await seedTenant(tenant, tempPassword);
    tenant = await one(
      `UPDATE tenants SET provisioning_state='ready', subscription_status='active',
      trial_ends_at=now() + make_interval(days => provisioning_duration_days),
      subscription_ends_at=now() + make_interval(days => provisioning_duration_days), updated_at=now()
      WHERE id=$1 RETURNING *`,
      [tenant.id],
    );
    return { tenant, tempPassword, alreadyProvisioned: false };
  } catch (error) {
    console.error('[provisioner]', tenant.slug, error.message);
    await one(
      `UPDATE tenants SET provisioning_state='failed', provisioning_error=$2, updated_at=now()
      WHERE id=$1 RETURNING id`,
      [tenant.id, 'Database setup could not finish. Check the server logs, then retry.'],
    );
    throw fail(503, 'Workspace setup could not finish. The reservation is saved for retry.');
  }
}

async function onboardingResult(result) {
  const { tenant, tempPassword } = result;
  let emailSent = false;
  if (tempPassword && config.smtp.host && config.smtp.user) {
    try {
      const mail = await sendTenantWelcomeEmail({
        email: tenant.admin_email,
        name: tenant.admin_name,
        subdomain: tenant.slug,
        tempPassword,
        planType: tenant.plan_type,
        trialEndsAt: tenant.trial_ends_at,
      });
      emailSent = Boolean(mail?.ok && !mail.simulated);
    } catch (error) {
      console.error('[provisioner] Welcome email failed:', error.message);
    }
  }
  return {
    ...result,
    ok: true,
    subdomain: tenant.slug,
    loginUrl: `https://${tenant.slug}.${config.baseDomain}`,
    adminEmail: tenant.admin_email,
    emailSent,
  };
}

export async function provisionTenant({
  name,
  slug: input,
  adminEmail,
  adminName,
  phone = '',
  planType = 'trial',
}) {
  let slug;
  try {
    slug = validateSlug(input);
  } catch (error) {
    throw fail(400, error.message);
  }
  const cleanEmail = email(adminEmail, 'Admin email', { optional: false });
  const company = text(name, 'Company name', { optional: false, max: 160 });
  const owner = text(adminName || company, 'Admin name', { optional: false, max: 160 });
  const phoneValue = text(phone, 'Phone', { max: 40 });
  const result = await withTenantLifecycle(async (one) => {
    let tenant = await one('SELECT * FROM tenants WHERE slug=$1', [slug]);
    if (tenant && tenant.admin_email.toLowerCase() !== cleanEmail)
      throw fail(409, 'This workspace slug is already reserved.');
    if (!tenant) {
      const plan = await requireCatalogPlan({ one }, planType);
      if (
        await one(
          "SELECT id FROM tenants WHERE lower(admin_email)=$1 AND deletion_state<>'deleted'",
          [cleanEmail],
        )
      ) {
        throw fail(409, 'A workspace with this admin email already exists.');
      }
      tenant = await one(
        `INSERT INTO tenants (name,slug,db_name,admin_email,admin_name,phone,plan_type,subscription_status,
        provisioning_state,managed_database,provisioning_duration_days)
        VALUES ($1,$2,$3,$4,$5,$6,$7,'suspended','provisioning',true,$8) RETURNING *`,
        [
          company,
          slug,
          newDatabaseName(),
          cleanEmail,
          owner,
          phoneValue,
          plan.id,
          plan.duration_days,
        ],
      );
    }
    return finishProvisioning(tenant, one);
  });
  return onboardingResult(result);
}

export async function retryTenantProvisioning(id) {
  const result = await withTenantLifecycle(async (one) => {
    const tenant = await one('SELECT * FROM tenants WHERE id=$1', [id]);
    if (!tenant) throw fail(404, 'Workspace not found.');
    return finishProvisioning(tenant, one);
  });
  return onboardingResult(result);
}
