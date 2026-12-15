// Master Control Plane Database Initialization
import pg from 'pg';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import { config } from '../src/config.js';
import { initialSuperAdminCredentials } from '../src/lib/superadmin-bootstrap.js';
import { migrateMasterLifecycle } from './master-lifecycle.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export async function initMasterDb() {
  const masterUrl = new URL(
    config.masterDatabaseUrl ||
      config.databaseUrl ||
      'postgres://postgres:postgres@localhost:5432/nivaas',
  );
  if (!config.masterDatabaseUrl) masterUrl.pathname = '/nivaas_master';
  const dbName = decodeURIComponent(masterUrl.pathname.slice(1));
  if (!dbName || dbName.length > 63 || !/^[a-zA-Z0-9_-]+$/.test(dbName))
    throw new Error('Invalid master database name');
  const adminUrl = new URL(masterUrl);
  adminUrl.pathname = '/postgres';
  adminUrl.searchParams.delete('options');
  console.log(`[master-db] Checking master database "${dbName}"...`);

  // 1. Connect to default postgres DB to check if nivaas_master exists
  const rootClient = new pg.Client({ connectionString: adminUrl.href });
  try {
    await rootClient.connect();
    const checkRes = await rootClient.query('SELECT 1 FROM pg_database WHERE datname = $1', [
      dbName,
    ]);
    if (checkRes.rows.length === 0) {
      await rootClient.query(`CREATE DATABASE "${dbName}"`);
    } else {
      console.log(`[master-db] Database "${dbName}" already exists.`);
    }
  } catch (err) {
    console.warn('[master-db] Warning during DB creation check:', err.message);
  } finally {
    await rootClient.end().catch(() => {});
  }

  // 2. Connect to nivaas_master and apply master schema
  const masterClient = new pg.Client({ connectionString: masterUrl.href });
  try {
    await masterClient.connect();
    const schemaSql = fs.readFileSync(path.join(__dirname, 'master-schema.sql'), 'utf-8');
    await masterClient.query(schemaSql);
    await migrateMasterLifecycle(masterClient);
    console.log('[master-db] Master schema tables verified & applied.');

    // 4. Seed default Super Admin for admin.nivaas.space
    const legacyAdmin = await masterClient.query(
      `SELECT id FROM super_admins WHERE lower(email) = 'admin@nivaas.space' LIMIT 1`,
    );
    const anyAdmin = legacyAdmin.rows.length
      ? legacyAdmin
      : await masterClient.query(`SELECT id FROM super_admins LIMIT 1`);
    if (legacyAdmin.rows.length || anyAdmin.rows.length === 0) {
      const initialAdmin = initialSuperAdminCredentials();
      const hash = await bcrypt.hash(initialAdmin.password, 10);
      if (legacyAdmin.rows.length) {
        await masterClient.query(
          `UPDATE super_admins SET name = $2, email = $3, password_hash = $4, updated_at = now() WHERE id = $1`,
          [legacyAdmin.rows[0].id, initialAdmin.name, initialAdmin.email, hash],
        );
        console.log(
          `[master-db] Replaced the legacy bootstrap Super Admin with ${initialAdmin.email}. Remove SUPERADMIN_INITIAL_PASSWORD from the environment now.`,
        );
      } else {
        await masterClient.query(
          `INSERT INTO super_admins (name, email, password_hash, role)
           VALUES ($1, $2, $3, $4)`,
          [initialAdmin.name, initialAdmin.email, hash, 'superadmin'],
        );
        console.log(
          `[master-db] Created initial Super Admin (${initialAdmin.email}). Remove SUPERADMIN_INITIAL_PASSWORD from the environment now.`,
        );
      }
    }

    // 6. Seed default Platform Settings (UPI VPA, Bank Details)
    const existingSettings = await masterClient.query(
      `SELECT 1 FROM platform_settings WHERE key = 'bank_upi'`,
    );
    if (existingSettings.rows.length === 0) {
      await masterClient.query(`INSERT INTO platform_settings (key, value) VALUES ($1, $2)`, [
        'bank_upi',
        JSON.stringify({
          upi_id: '',
          bank_name: '',
          account_name: '',
          account_number: '',
          ifsc_code: '',
          support_phone: '',
          support_email: '',
          payment_details_verified: false,
        }),
      ]);
      console.log('[master-db] Seeded initial platform settings.');
    }

    console.log('[master-db] Master DB initialization complete.');
  } finally {
    await masterClient.end().catch(() => {});
  }
}

// Allow running directly via `node db/master-init.js`
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  initMasterDb().catch((err) => {
    console.error('[master-db] Error:', err);
    process.exit(1);
  });
}
