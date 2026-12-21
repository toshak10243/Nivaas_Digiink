import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { Client } from 'pg';
import dotenv from 'dotenv';

dotenv.config({ path: '.env' });

const sourceUrl = process.env.DATABASE_URL;
if (!sourceUrl) {
  console.error(
    'Set DATABASE_URL in server/.env to a local PostgreSQL server before running local integration tests.',
  );
  process.exit(2);
}

let parsedSource;
try {
  parsedSource = new URL(sourceUrl);
} catch {
  console.error('DATABASE_URL must be a valid PostgreSQL connection URL.');
  process.exit(2);
}
const localHosts = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
if (!localHosts.has(parsedSource.hostname)) {
  console.error(
    'The temporary integration database runner only connects to local PostgreSQL hosts.',
  );
  process.exit(2);
}

const databaseName = `nivaas_it_${process.pid}_${randomBytes(4).toString('hex')}_integration`;
const acceptance = process.argv.includes('--acceptance');
const adminUrl = new URL(sourceUrl);
adminUrl.pathname = '/postgres';
adminUrl.searchParams.delete('options');
const temporaryUrl = new URL(sourceUrl);
temporaryUrl.pathname = `/${databaseName}`;
const created = [];
let exitCode = 1;
const admin = new Client({ connectionString: adminUrl.toString() });

try {
  await admin.connect();
  if (acceptance) exitCode = 0;
  else {
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    created.push(databaseName);
    const result = spawnSync(process.execPath, ['--test', 'test/integration.test.js'], {
      stdio: 'inherit',
      env: {
        ...process.env,
        TEST_DATABASE_URL: temporaryUrl.toString(),
        TEST_REAL_BROWSER: process.argv.includes('--browser') ? '1' : '0',
      },
    });
    exitCode = result.status ?? 1;
    if (result.error) throw result.error;
  }
  if (exitCode === 0) {
    const urls = [];
    for (const role of ['master', 'tenant_a', 'tenant_b']) {
      const name = `nivaas_it_${process.pid}_${randomBytes(4).toString('hex')}_${role}_integration`;
      await admin.query(`CREATE DATABASE "${name}"`);
      created.push(name);
      const url = new URL(sourceUrl);
      url.searchParams.delete('options');
      url.pathname = '/' + name;
      urls.push(url.href);
    }
    const saas = spawnSync(process.execPath, ['--test', 'test/saas-integration.test.js'], {
      stdio: 'inherit',
      env: {
        ...process.env,
        TEST_SAAS_ACCEPTANCE: acceptance ? '1' : '0',
        TEST_SAAS_MASTER_URL: urls[0],
        TEST_SAAS_A_URL: urls[1],
        TEST_SAAS_B_URL: urls[2],
      },
    });
    exitCode = saas.status ?? 1;
    if (saas.error) throw saas.error;
  }
} catch (error) {
  console.error(`Local integration test setup failed: ${error.message}`);
  exitCode = 1;
} finally {
  for (const name of created.reverse()) {
    try {
      await admin.query(
        'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()',
        [name],
      );
      await admin.query(`DROP DATABASE IF EXISTS "${name}"`);
    } catch (error) {
      console.error(`Could not remove temporary integration database ${name}: ${error.message}`);
      exitCode = 1;
    }
  }
  await admin.end().catch(() => {});
}

process.exit(exitCode);
