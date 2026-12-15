import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import pg from 'pg';
import nodemailer from 'nodemailer';

const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const envArg = process.argv.find((arg) => arg.startsWith('--env='))?.slice('--env='.length);
const envFile = envArg ? path.resolve(envArg) : path.join(serverRoot, '.env');
dotenv.config({ path: envFile, quiet: true });

const errors = [];
const requireValue = (condition, message) => {
  if (!condition) errors.push(message);
};
const key = process.env.FINANCE_DATA_KEY || '';
requireValue(
  key.length >= 32 &&
    new Set(key).size >= 8 &&
    key !== process.env.JWT_SECRET &&
    !/^(change-me|example|placeholder)/i.test(key),
  'FINANCE_DATA_KEY must be a separate, stable secret of at least 32 characters.',
);
requireValue(
  Boolean(process.env.DATABASE_URL),
  'DATABASE_URL is required to check Finance tables.',
);
requireValue(Boolean(process.env.SMTP_HOST), 'SMTP_HOST is required for EMI emails.');
requireValue(Boolean(process.env.SMTP_USER), 'SMTP_USER is required for EMI emails.');
requireValue(Boolean(process.env.SMTP_PASS), 'SMTP_PASS is required for EMI emails.');
requireValue(
  /[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+/.test(process.env.SMTP_FROM || ''),
  'SMTP_FROM must contain a valid sender email address.',
);
const smtpPort = Number(process.env.SMTP_PORT || 587);
requireValue(
  Number.isInteger(smtpPort) && smtpPort >= 1 && smtpPort <= 65535,
  'SMTP_PORT must be a valid port.',
);

const testRecipient = process.argv
  .find((arg) => arg.startsWith('--send-test='))
  ?.slice('--send-test='.length);
if (testRecipient)
  requireValue(
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(testRecipient),
    'The test recipient must be an email address.',
  );

async function checkFinanceTables(databaseUrl, label) {
  const db = new pg.Client({ connectionString: databaseUrl, connectionTimeoutMillis: 5000 });
  try {
    await db.connect();
    const { rows } = await db.query(`SELECT
      to_regclass('finance_plans') IS NOT NULL AS plans,
      to_regclass('finance_loans') IS NOT NULL AS loans,
      to_regclass('finance_installments') IS NOT NULL AS installments,
      to_regclass('finance_payments') IS NOT NULL AS payments,
      to_regclass('finance_receipts') IS NOT NULL AS receipts,
      to_regclass('finance_receipt_reversals') IS NOT NULL AS reversals,
      to_regclass('finance_allocations') IS NOT NULL AS allocations,
      to_regclass('finance_loan_closures') IS NOT NULL AS closures,
      to_regclass('finance_waiver_allocations') IS NOT NULL AS waivers,
      to_regclass('finance_documents') IS NOT NULL AS documents,
      to_regclass('finance_reminder_deliveries') IS NOT NULL AS deliveries`);
    for (const [table, exists] of Object.entries(rows[0]))
      requireValue(exists, `${label}: Finance ${table} table is missing; apply migrations.`);
    if (rows[0].deliveries) {
      const { rows: constraints } = await db.query(`SELECT pg_get_constraintdef(c.oid) AS definition
        FROM pg_constraint c WHERE c.conrelid='finance_reminder_deliveries'::regclass AND c.contype='c'`);
      requireValue(
        constraints.some((row) => row.definition.includes('email')),
        `${label}: Finance reminder deliveries do not accept email; apply migrations.`,
      );
    }
    if (rows[0].reversals && rows[0].closures && rows[0].waivers) {
      const { rows: columns } = await db.query(`SELECT
        EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='finance_loan_closures' AND column_name='id') AS closure_id,
        EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='finance_waiver_allocations' AND column_name='closure_id') AS waiver_closure_id,
        EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='finance_receipt_reversals'::regclass AND tgname='finance_ledger_immutable') AS immutable_reversals`);
      for (const [column, exists] of Object.entries(columns[0]))
        requireValue(
          exists,
          `${label}: Finance reversal ${column} migration is missing; apply migrations.`,
        );
    }
  } catch (error) {
    errors.push(`${label}: Finance database check failed: ${error.message}`);
  } finally {
    await db.end().catch(() => {});
  }
}

if (process.env.DATABASE_URL) {
  await checkFinanceTables(process.env.DATABASE_URL, 'Default database');
  if (process.env.SAAS_MODE === 'true') {
    const baseUrl = new URL(process.env.DATABASE_URL);
    const masterUrl =
      process.env.MASTER_DATABASE_URL || new URL('/nivaas_master', baseUrl).toString();
    const master = new pg.Client({ connectionString: masterUrl, connectionTimeoutMillis: 5000 });
    try {
      await master.connect();
      const { rows: tenants } = await master.query(`SELECT slug,db_name FROM tenants
        WHERE provisioning_state='ready' AND deletion_state IN ('none','scheduled') ORDER BY slug`);
      for (const tenant of tenants) {
        const tenantUrl = new URL(process.env.DATABASE_URL);
        tenantUrl.pathname = `/${tenant.db_name}`;
        await checkFinanceTables(tenantUrl.toString(), `Workspace ${tenant.slug}`);
      }
      console.log(`Checked Finance tables for ${tenants.length} ready workspace(s).`);
    } catch (error) {
      errors.push(`SaaS workspace check failed: ${error.message}`);
    } finally {
      await master.end().catch(() => {});
    }
  }
}

if (errors.length) {
  console.error('Finance rollout preflight failed:');
  for (const error of errors) console.error(`- ${error}`);
  process.exitCode = 1;
} else {
  console.log('Finance configuration and database checks passed.');
  if (process.argv.includes('--verify-smtp') || testRecipient) {
    const transport = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: smtpPort,
      secure: process.env.SMTP_SECURE === 'true',
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
    });
    try {
      await transport.verify();
      console.log('SMTP connection and authentication passed.');
      if (testRecipient) {
        const sent = await transport.sendMail({
          from: process.env.SMTP_FROM,
          to: testRecipient,
          subject: 'Nivaas Finance email test',
          text: 'This is a test of Finance EMI email delivery. No payment is due because of this test.',
        });
        if (!sent.messageId || sent.rejected?.length)
          throw new Error('SMTP did not confirm the test recipient.');
        console.log('Finance test email was accepted by SMTP. Check the recipient inbox.');
      }
    } catch (error) {
      console.error(`Finance SMTP check failed: ${error.message}`);
      process.exitCode = 1;
    } finally {
      transport.close();
    }
  } else {
    console.log(
      'SMTP connection and delivery have not been verified; use --verify-smtp or --send-test=address.',
    );
  }
}
