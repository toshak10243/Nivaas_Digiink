import { pool } from '../db.js';
import { masterDb, masterPool } from '../lib/tenant-db.js';
import { config } from '../config.js';
import { date, email, oneOf } from '../lib/validate.js';
import { validateSlug } from '../services/tenant-provisioner.js';
import { isLifetimePlan } from '../lib/subscription-plans.js';

async function register() {
  const [slugArg, emailArg, planArg, expiryArg, ...extra] = process.argv.slice(2);
  if (!slugArg || !emailArg || !planArg || !expiryArg || extra.length) {
    throw new Error(
      'Usage: npm run tenant:register-existing -- <slug> <existing-admin-email> <plan> <expiry-ISO>',
    );
  }
  const slug = validateSlug(slugArg);
  const adminEmail = email(emailArg, 'Existing admin email', { optional: false });
  const plan = oneOf(
    planArg,
    'Plan',
    [
      'trial',
      'monthly',
      'half_yearly',
      'yearly',
      'lifetime',
      'starter',
      'professional',
      'business',
      'enterprise',
    ],
    { optional: false },
  );
  const expiry = date(expiryArg, 'Subscription expiry', { optional: false });
  const { rows: orgs } = await pool.query('SELECT id,name,phone FROM orgs LIMIT 2');
  if (orgs.length !== 1)
    throw new Error('The application database must contain exactly one builder organization.');
  const org = orgs[0];
  const { rows: admins } = await pool.query(
    "SELECT name FROM users WHERE org_id=$1 AND role='admin' AND active AND lower(email)=$2 LIMIT 2",
    [org.id, adminEmail],
  );
  if (admins.length !== 1)
    throw new Error('Specify the email of one active builder admin in the application database.');
  const {
    rows: [database],
  } = await pool.query('SELECT current_database() AS name');
  const master = await masterDb.one('SELECT current_database() AS name');
  const applicationHost = new URL(config.databaseUrl).host;
  const masterHost = config.masterDatabaseUrl
    ? new URL(config.masterDatabaseUrl).host
    : applicationHost;
  if (database.name === master.name && applicationHost === masterHost)
    throw new Error('The master catalog requires its own database.');
  const existing = await masterDb.one(
    'SELECT slug,db_name FROM tenants WHERE slug=$1 OR db_name=$2',
    [slug, database.name],
  );
  if (existing?.slug === slug && existing.db_name === database.name) {
    console.log(`Workspace ${slug} is already registered.`);
    return;
  }
  if (existing)
    throw new Error('The slug or application database already belongs to another catalog entry.');
  const status =
    !isLifetimePlan(plan) && new Date(expiry).getTime() <= Date.now() ? 'expired' : 'active';
  await masterDb.q(
    `INSERT INTO tenants (name,slug,db_name,admin_email,admin_name,phone,plan_type,subscription_status,trial_ends_at,subscription_ends_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9)`,
    [org.name, slug, database.name, adminEmail, admins[0].name, org.phone, plan, status, expiry],
  );
  console.log(`Registered ${slug} at https://${slug}.${config.baseDomain}.`);
}

try {
  await register();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await Promise.all([pool.end(), masterPool.end()]);
}
