import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import bcrypt from 'bcryptjs';
import { assertDedicatedIntegrationDatabase } from './lib/integration-db.js';
import { installWorkflowProviders } from './lib/workflow-providers.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const testDatabaseName = assertDedicatedIntegrationDatabase(testDatabaseUrl);

let schema;
let scopedUrl;
let controlPool;
let fixturePool;
let serverProcess;
let serverOutput = '';
let baseUrl;
let fixtures;
let tokens;
let uploadDir;

async function freePort() {
  const listener = createServer();
  await new Promise((resolve, reject) =>
    listener.once('error', reject).listen(0, '127.0.0.1', resolve),
  );
  const { port } = listener.address();
  await new Promise((resolve) => listener.close(resolve));
  return port;
}

async function waitForServer() {
  const deadline = Date.now() + 20_000;
  let lastError;
  while (Date.now() < deadline) {
    if (serverProcess.exitCode !== null)
      throw new Error(`API exited before becoming ready.\n${serverOutput}`);
    try {
      const response = await fetch(`${baseUrl}/health/ready`);
      if (response.ok) return;
      lastError = new Error(`Health check returned ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`API did not become ready: ${lastError?.message || 'timeout'}\n${serverOutput}`);
}

async function api(route, { token, method = 'GET', body, headers = {} } = {}) {
  const options = { method, headers: { ...headers } };
  if (token) options.headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) {
    if (body instanceof FormData) options.body = body;
    else {
      options.headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(body);
    }
  }
  const response = await fetch(`${baseUrl}${route}`, options);
  const data = await response.json().catch(() => null);
  return { response, data };
}

before(async () => {
  if (!testDatabaseUrl) return;
  const dbName = testDatabaseName;
  if (!dbName) throw new Error('TEST_DATABASE_URL must include a database name.');
  schema = `nivaas_it_${process.pid}_${randomBytes(4).toString('hex')}`;
  controlPool = new pg.Pool({ connectionString: testDatabaseUrl, max: 1 });
  await controlPool.query(`CREATE SCHEMA "${schema}"`);

  const scoped = new URL(testDatabaseUrl);
  scoped.searchParams.set('options', `-c search_path=${schema},public`);
  scopedUrl = scoped.toString();
  process.env.DATABASE_URL = scopedUrl;
  process.env.JWT_SECRET = 'integration-test-secret-with-32-characters';
  process.env.META_APP_SECRET = 'integration-meta-app-secret-with-at-least-32-chars';
  process.env.GEMINI_API_KEY = '';
  process.env.WA_VISIT_REMINDER_TEMPLATE = 'integration_visit_reminder';
  process.env.WA_VISIT_REMINDER_TEMPLATE_LANG = 'en';
  process.env.WA_EMI_REMINDER_TEMPLATE = 'integration_emi_reminder';
  process.env.WA_EMI_OVERDUE_TEMPLATE = 'integration_emi_overdue';
  process.env.WA_EMI_TEMPLATE_LANG = 'en';
  process.env.SMTP_HOST = 'smtp.integration.test';
  process.env.SMTP_USER = 'mock-smtp-user';
  process.env.SMTP_PASS = 'mock-smtp-password';
  process.env.NODE_ENV = 'test';
  process.env.WHATSAPP_WEBHOOK_ENABLED = 'true';
  uploadDir = await mkdtemp(path.join(os.tmpdir(), 'nivaas-integration-'));

  const { ensureDatabaseSchema } = await import('../db/setup-db.js');
  await ensureDatabaseSchema(scopedUrl);
  fixturePool = new pg.Pool({ connectionString: scopedUrl, max: 4 });

  const org = (
    await fixturePool.query(`INSERT INTO orgs (name) VALUES ('Integration Fixtures') RETURNING id`)
  ).rows[0];
  const passwordHash = await bcrypt.hash('IntegrationPass123', 4);
  const accounts = [
    ['admin', 'admin', 'Admin'],
    ['salesOne', 'sales', 'Sales One'],
    ['salesTwo', 'sales', 'Sales Two'],
    ['brokerOne', 'broker', 'Broker One'],
    ['brokerTwo', 'broker', 'Broker Two'],
    ['maintenance', 'maintenance', 'Maintenance'],
    ['customerOne', 'customer', 'Customer One'],
    ['customerTwo', 'customer', 'Customer Two'],
  ];
  const users = {};
  for (let i = 0; i < accounts.length; i += 1) {
    const [key, role, name] = accounts[i];
    const profile =
      role === 'sales'
        ? { incentive: { type: 'percent', value: 0.25 }, availability: 'available' }
        : role === 'broker'
          ? { commission: { type: 'percent', value: 2 } }
          : {};
    users[key] = (
      await fixturePool.query(
        `INSERT INTO users (org_id, role, name, email, password_hash, profile) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id,role,name,email`,
        [org.id, role, name, `user${i}@integration.test`, passwordHash, JSON.stringify(profile)],
      )
    ).rows[0];
  }

  const project = (
    await fixturePool.query(
      `INSERT INTO projects (org_id,name,city,rate_sqft,charges,payment_plan) VALUES ($1,'Test Residences','Jaipur',100,'{}','[{"milestone":"Booking","pct":100}]') RETURNING id`,
      [org.id],
    )
  ).rows[0];
  const type = (
    await fixturePool.query(
      `INSERT INTO unit_types (project_id,name,bhk,carpet_sqft,builtup_sqft,super_sqft) VALUES ($1,'2 BHK',2,80,90,100) RETURNING id`,
      [project.id],
    )
  ).rows[0];
  const units = {};
  for (const unitNo of ['T-101', 'T-102', 'T-103']) {
    units[unitNo] = (
      await fixturePool.query(
        `INSERT INTO units (project_id,unit_type_id,unit_no,floor) VALUES ($1,$2,$3,1) RETURNING id`,
        [project.id, type.id, unitNo],
      )
    ).rows[0].id;
  }
  const leads = {};
  for (const [key, user, phone] of [
    ['salesOne', users.salesOne, '919910000001'],
    ['salesTwo', users.salesTwo, '919910000002'],
    ['brokerOne', users.brokerOne, '919910000003'],
    ['brokerTwo', users.brokerTwo, '919910000004'],
  ]) {
    leads[key] = (
      await fixturePool.query(
        `INSERT INTO leads (org_id,project_id,name,phone,assigned_to,broker_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [org.id, project.id, key, phone, user.id, user.role === 'broker' ? user.id : null],
      )
    ).rows[0].id;
  }
  const share = (
    await fixturePool.query(
      `INSERT INTO share_links (org_id,created_by,project_id,unit_id) VALUES ($1,$2,$3,$4) RETURNING token`,
      [org.id, users.admin.id, project.id, units['T-102']],
    )
  ).rows[0];
  fixtures = { org, users, project, units, leads, share };

  const port = await freePort();
  baseUrl = `http://127.0.0.1:${port}`;
  serverProcess = spawn(
    process.execPath,
    ['--import', './test/lib/preload-workflow-providers.js', 'src/index.js'],
    {
      cwd: path.resolve(here, '..'),
      env: {
        ...process.env,
        PORT: String(port),
        DATABASE_URL: scopedUrl,
        UPLOAD_DIR: uploadDir,
        NODE_ENV: 'test',
        SAAS_MODE: 'false',
        SAAS_DEFAULT_TENANT: '',
        PUBLIC_URL: 'https://crm.integration.test',
        GEMINI_API_KEY: 'mock-key',
        SMTP_HOST: 'smtp.integration.test',
        SMTP_USER: 'mock-smtp-user',
        SMTP_PASS: 'mock-smtp-password',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  serverProcess.stdout.on('data', (chunk) => {
    serverOutput += chunk.toString();
  });
  serverProcess.stderr.on('data', (chunk) => {
    serverOutput += chunk.toString();
  });
  await waitForServer();

  tokens = {};
  for (const [key, user] of Object.entries(users)) {
    if (
      ![
        'admin',
        'salesOne',
        'salesTwo',
        'brokerOne',
        'brokerTwo',
        'customerOne',
        'customerTwo',
        'maintenance',
      ].includes(key)
    )
      continue;
    const { response, data } = await api('/auth/login', {
      method: 'POST',
      body: { email: user.email, password: 'IntegrationPass123' },
    });
    assert.equal(response.status, 200, `Login failed for ${key}: ${JSON.stringify(data)}`);
    tokens[key] = data.token;
  }
});

after(async () => {
  if (serverProcess && serverProcess.exitCode === null) {
    const exited = new Promise((resolve) => serverProcess.once('exit', resolve));
    serverProcess.kill('SIGTERM');
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 5_000))]);
    if (serverProcess.exitCode === null) {
      serverProcess.kill('SIGKILL');
      await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 1_000))]);
    }
  }
  await fixturePool?.end();
  if (fixturePool) await (await import('../src/db.js')).pool.end();
  if (schema && controlPool) await controlPool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  await controlPool?.end();
  if (uploadDir) await rm(uploadDir, { recursive: true, force: true });
});

test('lead assignment filters respect admin and sales access', async (t) => {
  if (!testDatabaseUrl) return t.skip('Set TEST_DATABASE_URL to run integration tests');
  const { org, project, users, leads } = fixtures;
  const list = async (role, filters) => {
    const { response, data } = await api('/api/leads?' + new URLSearchParams(filters), {
      token: tokens[role],
    });
    assert.equal(response.status, 200);
    return data.map((lead) => lead.id).sort();
  };
  const teamFilter = { project_team: project.id };
  assert.deepEqual(await list('admin', { assigned_to: users.salesTwo.id }), [leads.salesTwo]);
  assert.deepEqual(
    await list('admin', { assigned_role: 'broker' }),
    [leads.brokerOne, leads.brokerTwo].sort(),
  );
  assert.deepEqual(await list('admin', teamFilter), [leads.salesOne, leads.salesTwo].sort());
  assert.deepEqual(await list('salesOne', teamFilter), [leads.salesOne]);
  assert.deepEqual(await list('salesOne', { ...teamFilter, assigned_role: 'sales' }), [
    leads.salesOne,
  ]);
  assert.deepEqual(await list('salesOne', { assigned_to: users.salesTwo.id }), []);
  assert.deepEqual(await list('salesOne', { assigned_role: 'broker' }), []);

  const unassigned = (
    await fixturePool.query(
      'INSERT INTO leads (org_id, project_id, name) VALUES ($1,$2,$3) RETURNING id',
      [org.id, project.id, 'Unassigned filter fixture'],
    )
  ).rows[0].id;
  t.after(async () => {
    await fixturePool.query('DELETE FROM leads WHERE id=$1', [unassigned]);
    await fixturePool.query("UPDATE projects SET sales_pool='{}' WHERE id=$1", [project.id]);
  });
  assert.deepEqual(await list('admin', { assigned_to: 'unassigned' }), [unassigned]);
  assert.deepEqual(await list('salesOne', { assigned_to: 'unassigned' }), []);
  await fixturePool.query('UPDATE projects SET sales_pool=$2 WHERE id=$1', [
    project.id,
    [users.salesTwo.id],
  ]);
  assert.deepEqual(
    await list('admin', { ...teamFilter, assigned_role: 'sales', assigned_to: users.salesTwo.id }),
    [leads.salesTwo],
  );
  assert.deepEqual(await list('salesOne', teamFilter), []);
  for (const filter of [
    'assigned_to=invalid',
    'assigned_role=invalid',
    'project_team=invalid',
    'project_id=invalid',
    'stage=invalid',
    'temperature=invalid',
    `q=${'x'.repeat(161)}`,
  ]) {
    assert.equal((await api('/api/leads?' + filter, { token: tokens.admin })).response.status, 400);
  }
});

test('API regression flows: authorization, privacy, booking, payments, tickets, sharing, and integration failures', async (t) => {
  const unauthenticated = await api('/api/me');
  assert.equal(unauthenticated.response.status, 401);

  // Access tokens must not be accepted by the refresh endpoint, and malformed
  // writes must fail before changing their corresponding records.
  const accessTokenRefresh = await api('/auth/refresh', {
    method: 'POST',
    body: { refreshToken: tokens.admin },
  });
  assert.equal(accessTokenRefresh.response.status, 401);
  const login = await api('/auth/login', {
    method: 'POST',
    body: { email: fixtures.users.admin.email, password: 'IntegrationPass123' },
  });
  assert.equal(login.response.status, 200);
  const refresh = await api('/auth/refresh', {
    method: 'POST',
    body: { refreshToken: login.data.refreshToken },
  });
  assert.equal(refresh.response.status, 200);
  const refreshAsApiCredential = await api('/api/me', { token: login.data.refreshToken });
  assert.equal(refreshAsApiCredential.response.status, 401);

  const leadCountBeforeInvalid = Number(
    (await fixturePool.query('SELECT count(*) FROM leads WHERE org_id = $1', [fixtures.org.id]))
      .rows[0].count,
  );
  const invalidLead = await api('/api/leads', {
    token: tokens.admin,
    method: 'POST',
    body: { name: 'Invalid Phone Lead', phone: 'not-a-phone', email: 'bad-email' },
  });
  assert.equal(invalidLead.response.status, 400);
  assert.equal(
    Number(
      (await fixturePool.query('SELECT count(*) FROM leads WHERE org_id = $1', [fixtures.org.id]))
        .rows[0].count,
    ),
    leadCountBeforeInvalid,
  );

  const invalidVisit = await api('/api/visits', {
    token: tokens.admin,
    method: 'POST',
    body: { name: 'Invalid Walk-in', phone: '919940000001', scheduled_at: '2020-02-30T10:00:00Z' },
  });
  assert.equal(invalidVisit.response.status, 400);
  assert.equal(
    Number(
      (await fixturePool.query('SELECT count(*) FROM leads WHERE org_id = $1', [fixtures.org.id]))
        .rows[0].count,
    ),
    leadCountBeforeInvalid,
    'a rejected walk-in visit must not leave a partial lead behind',
  );

  const orgBeforeInvalidSettings = await fixturePool.query(
    'SELECT name, settings FROM orgs WHERE id = $1',
    [fixtures.org.id],
  );
  const invalidSettings = await api('/api/org', {
    token: tokens.admin,
    method: 'PUT',
    body: { name: 'Should Not Persist', settings: { unknown_option: true } },
  });
  assert.equal(invalidSettings.response.status, 400);
  const orgAfterInvalidSettings = await fixturePool.query(
    'SELECT name, settings FROM orgs WHERE id = $1',
    [fixtures.org.id],
  );
  assert.deepEqual(orgAfterInvalidSettings.rows[0], orgBeforeInvalidSettings.rows[0]);

  const badUnitType = await api(`/api/projects/${fixtures.project.id}/unit-types`, {
    token: tokens.admin,
    method: 'POST',
    body: { name: 'Invalid Type', bhk: 2.5, carpet_sqft: 100, builtup_sqft: 90, super_sqft: 120 },
  });
  assert.equal(badUnitType.response.status, 400);
  assert.equal(
    Number(
      (
        await fixturePool.query('SELECT count(*) FROM unit_types WHERE project_id = $1', [
          fixtures.project.id,
        ])
      ).rows[0].count,
    ),
    1,
  );

  const badAreaType = await api(`/api/projects/${fixtures.project.id}/unit-types`, {
    token: tokens.admin,
    method: 'POST',
    body: { name: 'Impossible Areas', bhk: 2, carpet_sqft: 100, builtup_sqft: 90, super_sqft: 120 },
  });
  assert.equal(badAreaType.response.status, 400);
  const validUnitType = await api(`/api/projects/${fixtures.project.id}/unit-types`, {
    token: tokens.admin,
    method: 'POST',
    body: {
      name: '3 BHK',
      bhk: 3,
      carpet_sqft: 120,
      builtup_sqft: 140,
      super_sqft: 160,
      bathrooms: 2,
      balconies: 1,
    },
  });
  assert.equal(validUnitType.response.status, 200);
  assert.equal(validUnitType.data.bhk, 3);
  const unchangedProject = await fixturePool.query(
    'SELECT name, map_url, cover_url FROM projects WHERE id = $1',
    [fixtures.project.id],
  );
  const unsafeProjectUrl = await api(`/api/projects/${fixtures.project.id}`, {
    token: tokens.admin,
    method: 'PUT',
    body: { name: 'Must Not Persist', map_url: 'javascript:alert(1)' },
  });
  assert.equal(unsafeProjectUrl.response.status, 400);
  assert.deepEqual(
    (
      await fixturePool.query('SELECT name, map_url, cover_url FROM projects WHERE id = $1', [
        fixtures.project.id,
      ])
    ).rows[0],
    unchangedProject.rows[0],
  );

  const unsupportedTower = await api(`/api/projects/${fixtures.project.id}/towers`, {
    token: tokens.admin,
    method: 'POST',
    body: { name: 'Invalid Tower', floors: 2, per_floor: 2, surprise: true },
  });
  assert.equal(unsupportedTower.response.status, 400);
  assert.equal(
    Number(
      (
        await fixturePool.query('SELECT count(*) FROM towers WHERE project_id = $1', [
          fixtures.project.id,
        ])
      ).rows[0].count,
    ),
    0,
  );

  const badUnitPriceBefore = await fixturePool.query(
    'SELECT plc_pct, price_override FROM units WHERE id = $1',
    [fixtures.units['T-102']],
  );
  const invalidInventoryUpdate = await api(`/api/units/${fixtures.units['T-102']}`, {
    token: tokens.admin,
    method: 'PATCH',
    body: { plc_pct: 101 },
  });
  assert.equal(invalidInventoryUpdate.response.status, 400);
  assert.deepEqual(
    (
      await fixturePool.query('SELECT plc_pct, price_override FROM units WHERE id = $1', [
        fixtures.units['T-102'],
      ])
    ).rows[0],
    badUnitPriceBefore.rows[0],
  );
  const holdUnit = await api(`/api/units/${fixtures.units['T-102']}`, {
    token: tokens.salesOne,
    method: 'PATCH',
    body: { action: 'hold' },
  });
  assert.equal(holdUnit.response.status, 200);
  assert.equal(holdUnit.data.status, 'hold');
  const releaseUnit = await api(`/api/units/${fixtures.units['T-102']}`, {
    token: tokens.salesOne,
    method: 'PATCH',
    body: { action: 'release' },
  });
  assert.equal(releaseUnit.response.status, 200);
  assert.equal(releaseUnit.data.status, 'available');

  // Expiring holds are safely reclaimable, while concurrent agents cannot both hold the same unit.
  const holdAttempts = await Promise.all([
    api(`/api/units/${fixtures.units['T-102']}`, {
      token: tokens.salesOne,
      method: 'PATCH',
      body: { action: 'hold' },
    }),
    api(`/api/units/${fixtures.units['T-102']}`, {
      token: tokens.salesTwo,
      method: 'PATCH',
      body: { action: 'hold' },
    }),
  ]);
  assert.deepEqual(holdAttempts.map((x) => x.response.status).sort(), [200, 409]);
  const winningAgent = holdAttempts[0].response.status === 200 ? 'salesOne' : 'salesTwo';
  await fixturePool.query(
    `UPDATE units SET hold_until = now() - interval '1 second' WHERE id = $1`,
    [fixtures.units['T-102']],
  );
  const reclaim = await api(`/api/units/${fixtures.units['T-102']}`, {
    token: tokens[winningAgent === 'salesOne' ? 'salesTwo' : 'salesOne'],
    method: 'PATCH',
    body: { action: 'hold' },
  });
  assert.equal(reclaim.response.status, 200, JSON.stringify(reclaim.data));
  assert.notEqual(reclaim.data.hold_by, fixtures.users[winningAgent].id);
  const ownerAfterReclaim =
    reclaim.data.hold_by === fixtures.users.salesOne.id ? 'salesOne' : 'salesTwo';
  assert.equal(
    (
      await api(`/api/units/${fixtures.units['T-102']}`, {
        token: tokens[ownerAfterReclaim === 'salesOne' ? 'salesTwo' : 'salesOne'],
        method: 'PATCH',
        body: { action: 'release' },
      })
    ).response.status,
    409,
    'another agent must not release the active hold',
  );
  assert.equal(
    (
      await api(`/api/units/${fixtures.units['T-102']}`, {
        token: tokens[ownerAfterReclaim],
        method: 'PATCH',
        body: { action: 'extend' },
      })
    ).response.status,
    200,
    'the owner can extend their active hold',
  );
  assert.equal(
    (
      await api(`/api/units/${fixtures.units['T-102']}`, {
        token: tokens[ownerAfterReclaim],
        method: 'PATCH',
        body: { action: 'release' },
      })
    ).response.status,
    200,
  );

  // Discounts cannot bypass approval. Admin decisions are auditable and quotes are single-use.
  const directDiscount = await api('/api/bookings', {
    token: tokens.salesOne,
    method: 'POST',
    body: {
      unit_id: fixtures.units['T-102'],
      customer_name: 'Customer One',
      customer_email: fixtures.users.customerOne.email,
      discount: 1,
    },
  });
  assert.equal(directDiscount.response.status, 409);
  assert.equal(
    (await fixturePool.query('SELECT status FROM units WHERE id = $1', [fixtures.units['T-102']]))
      .rows[0].status,
    'available',
  );

  const rejectedOffer = await api('/api/quotes', {
    token: tokens.salesOne,
    method: 'POST',
    body: {
      unit_id: fixtures.units['T-102'],
      lead_id: fixtures.leads.salesOne,
      discount: 500,
      note: 'Buyer requested a price review',
    },
  });
  assert.equal(rejectedOffer.response.status, 201, JSON.stringify(rejectedOffer.data));
  assert.equal(rejectedOffer.data.status, 'pending');
  assert.equal(
    (await api('/api/quotes?status=pending', { token: tokens.salesOne })).data.some(
      (x) => x.id === rejectedOffer.data.id,
    ),
    true,
  );
  assert.equal(
    (
      await api(`/api/quotes/${rejectedOffer.data.id}`, {
        token: tokens.salesTwo,
        method: 'PATCH',
        body: { status: 'approved' },
      })
    ).response.status,
    403,
    'sales users cannot approve discounts',
  );
  const rejectDecision = await api(`/api/quotes/${rejectedOffer.data.id}`, {
    token: tokens.admin,
    method: 'PATCH',
    body: { status: 'rejected', decision_note: 'Outside approved range' },
  });
  assert.equal(rejectDecision.response.status, 200);
  assert.equal(rejectDecision.data.status, 'rejected');
  assert.equal(rejectDecision.data.decision_note, 'Outside approved range');

  const expiredOffer = await api('/api/quotes', {
    token: tokens.salesOne,
    method: 'POST',
    body: { unit_id: fixtures.units['T-102'], discount: 600 },
  });
  assert.equal(expiredOffer.response.status, 201);
  await fixturePool.query(
    `UPDATE price_quotes SET expires_at = now() - interval '1 second' WHERE id = $1`,
    [expiredOffer.data.id],
  );
  const approveExpired = await api(`/api/quotes/${expiredOffer.data.id}`, {
    token: tokens.admin,
    method: 'PATCH',
    body: { status: 'approved' },
  });
  assert.equal(approveExpired.response.status, 409);
  assert.equal(
    (
      await fixturePool.query('SELECT status FROM price_quotes WHERE id = $1', [
        expiredOffer.data.id,
      ])
    ).rows[0].status,
    'expired',
  );

  const approvedOffer = await api('/api/quotes', {
    token: tokens.salesOne,
    method: 'POST',
    body: { unit_id: fixtures.units['T-103'], discount: 1000, note: 'Approved test quote' },
  });
  assert.equal(approvedOffer.response.status, 201);
  assert.equal(approvedOffer.data.status, 'pending');
  const approvedDecision = await api(`/api/quotes/${approvedOffer.data.id}`, {
    token: tokens.admin,
    method: 'PATCH',
    body: { status: 'approved' },
  });
  assert.equal(approvedDecision.response.status, 200, JSON.stringify(approvedDecision.data));
  assert.equal(approvedDecision.data.status, 'approved');
  const approvedQuotes = await api(
    `/api/quotes?unit_id=${fixtures.units['T-103']}&status=approved`,
    { token: tokens.salesOne },
  );
  assert.equal(
    approvedQuotes.data.some((x) => x.id === approvedOffer.data.id),
    true,
  );
  const wrongDiscount = await api('/api/bookings', {
    token: tokens.salesOne,
    method: 'POST',
    body: {
      unit_id: fixtures.units['T-103'],
      customer_name: 'Customer One',
      customer_email: fixtures.users.customerOne.email,
      discount: 999,
      price_quote_id: approvedOffer.data.id,
    },
  });
  assert.equal(wrongDiscount.response.status, 409);
  assert.equal(
    (await fixturePool.query('SELECT status FROM units WHERE id = $1', [fixtures.units['T-103']]))
      .rows[0].status,
    'available',
  );
  const offerBooking = await api('/api/bookings', {
    token: tokens.salesOne,
    method: 'POST',
    body: {
      unit_id: fixtures.units['T-103'],
      customer_name: 'Customer One',
      customer_email: fixtures.users.customerOne.email,
      discount: 1000,
      price_quote_id: approvedOffer.data.id,
    },
  });
  assert.equal(offerBooking.response.status, 200, JSON.stringify(offerBooking.data));
  assert.equal(offerBooking.data.price_quote_id, approvedOffer.data.id);
  assert.equal(Number(offerBooking.data.discount), 1000);
  assert.equal(
    (
      await fixturePool.query('SELECT status FROM price_quotes WHERE id = $1', [
        approvedOffer.data.id,
      ])
    ).rows[0].status,
    'converted',
  );
  const reusedQuoteBooking = await api('/api/bookings', {
    token: tokens.salesOne,
    method: 'POST',
    body: {
      unit_id: fixtures.units['T-103'],
      customer_name: 'Customer One',
      customer_email: fixtures.users.customerOne.email,
      discount: 1000,
      price_quote_id: approvedOffer.data.id,
    },
  });
  assert.equal(reusedQuoteBooking.response.status, 409);

  const teamCreated = await api('/api/teams', {
    token: tokens.admin,
    method: 'POST',
    body: { role: 'sales', name: 'Sales Team A' },
  });
  assert.equal(teamCreated.response.status, 201, JSON.stringify(teamCreated.data));
  const teamId = teamCreated.data.id;
  const duplicateMember = await api('/api/team', {
    token: tokens.admin,
    method: 'POST',
    body: {
      role: 'sales',
      team_id: teamId,
      name: 'Duplicate Sales',
      email: fixtures.users.salesOne.email,
      password: 'AnotherPass123',
    },
  });
  assert.equal(duplicateMember.response.status, 409);
  const beforeDuplicateUpdate = await fixturePool.query('SELECT email FROM users WHERE id = $1', [
    fixtures.users.salesTwo.id,
  ]);
  const duplicateEmailUpdate = await api(`/api/team/${fixtures.users.salesTwo.id}`, {
    token: tokens.admin,
    method: 'PATCH',
    body: { email: fixtures.users.salesOne.email },
  });
  assert.equal(duplicateEmailUpdate.response.status, 409);
  assert.deepEqual(
    (await fixturePool.query('SELECT email FROM users WHERE id = $1', [fixtures.users.salesTwo.id]))
      .rows[0],
    beforeDuplicateUpdate.rows[0],
  );

  assert.equal(
    (await api('/api/teams', { token: tokens.admin })).data.some((team) => team.id === teamId),
    true,
  );
  assert.equal((await api('/api/teams', { token: tokens.salesOne })).response.status, 403);
  assert.equal(
    (
      await api('/api/teams', {
        token: tokens.salesOne,
        method: 'POST',
        body: { role: 'sales', name: 'Unauthorized' },
      })
    ).response.status,
    403,
  );
  const withoutTeam = await api('/api/team', {
    token: tokens.admin,
    method: 'POST',
    body: { role: 'sales', name: 'No Team', email: 'no-team@example.test' },
  });
  assert.equal(withoutTeam.response.status, 400, 'staff cannot be created without a team');
  const wrongTeam = await api('/api/team', {
    token: tokens.admin,
    method: 'POST',
    body: { role: 'broker', team_id: teamId, name: 'Wrong Team', email: 'wrong-team@example.test' },
  });
  assert.equal(wrongTeam.response.status, 400, 'team role must match the member role');
  const newMember = await api('/api/team', {
    token: tokens.admin,
    method: 'POST',
    body: {
      role: 'sales',
      team_id: teamId,
      name: 'Team Member',
      email: 'team-member@example.test',
    },
  });
  assert.equal(newMember.response.status, 200, JSON.stringify(newMember.data));
  assert.equal(newMember.data.team_id, teamId);
  const change = await api(`/api/team/${newMember.data.id}`, {
    token: tokens.admin,
    method: 'PATCH',
    body: {
      profile: { salary: 30000, target_units: 4, incentive: { type: 'percent', value: 0.5 } },
    },
  });
  assert.equal(change.response.status, 200, JSON.stringify(change.data));
  const history = await api(`/api/team/${newMember.data.id}/history`, { token: tokens.admin });
  assert.deepEqual(
    new Set(history.data.map((entry) => entry.field)),
    new Set(['salary', 'target_units', 'incentive']),
  );
  assert.equal(history.data.find((entry) => entry.field === 'salary').old_value, 25000);
  assert.equal(history.data.find((entry) => entry.field === 'salary').new_value, 30000);
  assert.equal(
    history.data.every((entry) => entry.changed_by_name === fixtures.users.admin.name),
    true,
  );
  assert.equal(
    (await api(`/api/team/${newMember.data.id}/history`, { token: tokens.salesOne })).response
      .status,
    403,
  );
  const noChange = await api(`/api/team/${newMember.data.id}`, {
    token: tokens.admin,
    method: 'PATCH',
    body: { profile: { salary: 30000 } },
  });
  assert.equal(noChange.response.status, 200);
  assert.equal(
    (await api(`/api/team/${newMember.data.id}/history`, { token: tokens.admin })).data.length,
    3,
  );
  await assert.rejects(
    fixturePool.query('DELETE FROM team_member_history WHERE user_id = $1', [newMember.data.id]),
    /read-only/,
  );
  await assert.rejects(
    fixturePool.query('UPDATE team_member_history SET changed_by_name = $2 WHERE user_id = $1', [
      newMember.data.id,
      'Other',
    ]),
    /read-only/,
  );
  await api(`/api/team/${newMember.data.id}`, {
    token: tokens.admin,
    method: 'PATCH',
    body: { active: false },
  });

  const brokerTeam = await api('/api/teams', {
    token: tokens.admin,
    method: 'POST',
    body: { role: 'broker', name: 'Jaipur Broker Team' },
  });
  assert.equal(brokerTeam.response.status, 201, JSON.stringify(brokerTeam.data));
  const newBroker = await api('/api/team', {
    token: tokens.admin,
    method: 'POST',
    body: {
      role: 'broker',
      team_id: brokerTeam.data.id,
      name: 'Broker Member',
      email: 'broker-member@example.test',
    },
  });
  assert.equal(newBroker.response.status, 200, JSON.stringify(newBroker.data));
  const brokerChange = await api(`/api/team/${newBroker.data.id}`, {
    token: tokens.admin,
    method: 'PATCH',
    body: { profile: { commission: { type: 'flat', value: 50000 } } },
  });
  assert.equal(brokerChange.response.status, 200, JSON.stringify(brokerChange.data));
  const brokerHistory = (
    await api(`/api/team/${newBroker.data.id}/history`, { token: tokens.admin })
  ).data;
  assert.equal(brokerHistory.length, 1);
  assert.deepEqual(brokerHistory[0].old_value, { type: 'percent', value: 2 });
  assert.deepEqual(brokerHistory[0].new_value, { type: 'flat', value: 50000 });
  await api(`/api/team/${newBroker.data.id}`, {
    token: tokens.admin,
    method: 'PATCH',
    body: { active: false },
  });

  const forbiddenProjects = await api('/api/projects', { token: tokens.customerOne });
  assert.equal(forbiddenProjects.response.status, 403);
  assert.equal((await api('/api/projects', { token: tokens.admin })).response.status, 200);

  const salesLeads = await api('/api/leads', { token: tokens.salesOne });
  assert.ok(salesLeads.data.some((x) => x.id === fixtures.leads.salesOne));
  const brokerLeads = await api('/api/leads', { token: tokens.brokerOne });
  assert.ok(brokerLeads.data.some((x) => x.id === fixtures.leads.brokerOne));
  assert.equal(salesLeads.data[0].priority_level, 'low');
  assert.equal(
    salesLeads.data[0].recommended_action,
    'Call the customer and confirm their requirements',
  );
  assert.equal(brokerLeads.data[0].phone, '••••••0003');
  assert.equal(
    (await api(`/api/leads/${fixtures.leads.brokerOne}`, { token: tokens.brokerOne })).data.phone,
    '••••••0003',
  );

  await fixturePool.query(`UPDATE leads SET email = 'buyer-private@example.test' WHERE id = $1`, [
    fixtures.leads.brokerOne,
  ]);
  const privateBrokerLead = await api(`/api/leads/${fixtures.leads.brokerOne}`, {
    token: tokens.brokerOne,
  });
  assert.equal(
    privateBrokerLead.data.email,
    null,
    'broker lead details must not return buyer email',
  );
  assert.equal(
    (await api(`/api/leads/${fixtures.leads.brokerOne}`, { token: tokens.admin })).data.email,
    'buyer-private@example.test',
    'admin retains buyer contact details',
  );

  const smartLead = await api('/api/leads', {
    token: tokens.admin,
    method: 'POST',
    body: {
      name: 'Smart Follow-up Check',
      phone: '919910000095',
      project_id: fixtures.project.id,
      stage: 'qualified',
      temperature: 'hot',
      budget: '₹80–90 L',
      config_pref: '3 BHK',
      followup_at: new Date(Date.now() + 2 * 3600e3).toISOString(),
      auto_assign: true,
    },
  });
  assert.equal(smartLead.response.status, 200);
  assert.ok(
    [fixtures.users.salesOne.id, fixtures.users.salesTwo.id].includes(smartLead.data.assigned_to),
    'auto assignment must choose an active sales agent',
  );
  const prioritizedLead = (await api('/api/leads', { token: tokens.admin })).data.find(
    (lead) => lead.id === smartLead.data.id,
  );
  assert.equal(prioritizedLead.priority_level, 'high');
  assert.ok(prioritizedLead.priority_reasons.includes('Budget captured'));
  assert.ok(prioritizedLead.priority_reasons.includes('Flat preference captured'));
  assert.equal(
    prioritizedLead.recommended_action,
    'Send a shortlist that fits the budget and flat preference',
  );
  const leadDetails = await api(`/api/leads/${smartLead.data.id}`, { token: tokens.admin });
  assert.equal(leadDetails.data.priority_score, prioritizedLead.priority_score);
  assert.equal(leadDetails.data.recommended_action, prioritizedLead.recommended_action);
  assert.match(smartLead.data.lead_number, /^NIV-L-\d{6,}$/);
  assert.equal(leadDetails.data.lead_number, smartLead.data.lead_number);
  const duplicateSuggestion = await api('/api/leads/duplicates?phone=9910000095', {
    token: tokens.admin,
  });
  assert.equal(duplicateSuggestion.response.status, 200);
  assert.equal(duplicateSuggestion.data.matches[0].lead_number, smartLead.data.lead_number);
  assert.equal(
    (await api('/api/leads/duplicates?phone=9910000095', { token: tokens.brokerOne })).data
      .other_match_exists,
    true,
  );
  assert.equal(
    (await api('/api/leads/duplicates?phone=9910000095', { token: tokens.customerOne })).response
      .status,
    403,
  );
  assert.equal(
    (await api(`/api/leads/${smartLead.data.lead_number}`, { token: tokens.admin })).data.id,
    smartLead.data.id,
  );
  assert.equal(
    (await api(`/api/leads/${smartLead.data.lead_number}`, { token: tokens.brokerOne })).response
      .status,
    404,
  );
  assert.deepEqual(
    (await api(`/api/leads?q=${smartLead.data.lead_number}`, { token: tokens.admin })).data.map(
      (row) => row.id,
    ),
    [smartLead.data.id],
  );
  const sameNameLead = await api('/api/leads', {
    token: tokens.admin,
    method: 'POST',
    body: { name: 'Smart Follow-up Check', phone: '919910000094', project_id: fixtures.project.id },
  });
  assert.equal(sameNameLead.response.status, 200);
  assert.notEqual(sameNameLead.data.id, smartLead.data.id);
  assert.notEqual(sameNameLead.data.lead_number, smartLead.data.lead_number);
  assert.equal(
    (
      await api(`/api/leads/${sameNameLead.data.id}`, {
        token: tokens.admin,
        method: 'PATCH',
        body: { lead_number: 'NIV-L-999999' },
      })
    ).response.status,
    400,
  );
  await assert.rejects(
    fixturePool.query(`UPDATE leads SET lead_number = 'NIV-L-999999' WHERE id = $1`, [
      sameNameLead.data.id,
    ]),
    /cannot be changed/,
  );
  assert.equal(
    (await api(`/api/leads/${sameNameLead.data.id}`, { token: tokens.admin, method: 'DELETE' }))
      .response.status,
    204,
  );
  const replacementLead = await api('/api/leads', {
    token: tokens.admin,
    method: 'POST',
    body: { name: 'Smart Follow-up Check', phone: '919910000093', project_id: fixtures.project.id },
  });
  assert.equal(replacementLead.response.status, 200);
  assert.notEqual(
    replacementLead.data.lead_number,
    sameNameLead.data.lead_number,
    'deleted Lead Numbers are never reused',
  );
  const assignedByNumber = await api(`/api/leads/${replacementLead.data.lead_number}/assign`, {
    token: tokens.admin,
    method: 'POST',
    body: { user_id: fixtures.users.salesOne.id },
  });
  assert.equal(assignedByNumber.response.status, 200, JSON.stringify(assignedByNumber.data));
  assert.equal(
    (await api(`/api/leads/${replacementLead.data.lead_number}`, { token: tokens.salesOne })).data
      .assigned_to,
    fixtures.users.salesOne.id,
  );

  const leadsBeforeInvalidInput = Number(
    (await fixturePool.query('SELECT count(*) FROM leads WHERE org_id = $1', [fixtures.org.id]))
      .rows[0].count,
  );
  for (const invalidLead of [
    { name: 'Malformed Phone', phone: 'Call me at 919910000099' },
    { name: 'Malformed Email', phone: '919910000098', email: 'not-an-email' },
    { name: 'Unknown Source', phone: '919910000097', source: 'untrusted_source' },
    { name: 'Unknown Field', phone: '919910000096', make_admin: true },
  ]) {
    const rejected = await api('/api/leads', {
      token: tokens.admin,
      method: 'POST',
      body: invalidLead,
    });
    assert.equal(rejected.response.status, 400);
  }
  assert.equal(
    Number(
      (await fixturePool.query('SELECT count(*) FROM leads WHERE org_id = $1', [fixtures.org.id]))
        .rows[0].count,
    ),
    leadsBeforeInvalidInput,
  );
  const ignoredLeadField = await api(`/api/leads/${fixtures.leads.salesOne}`, {
    token: tokens.salesOne,
    method: 'PATCH',
    body: { make_admin: true },
  });
  assert.equal(ignoredLeadField.response.status, 400);
  const brokerCreatedLead = await api('/api/leads', {
    token: tokens.brokerOne,
    method: 'POST',
    body: { name: 'Broker Privacy Check', phone: '919910000099', email: 'new-buyer@example.test' },
  });
  assert.equal(brokerCreatedLead.response.status, 200);
  assert.equal(brokerCreatedLead.data.phone, '••••••0099');
  assert.equal(brokerCreatedLead.data.email, null);
  const brokerStoredLead = (
    await fixturePool.query('SELECT phone, email FROM leads WHERE id = $1', [
      brokerCreatedLead.data.id,
    ])
  ).rows[0];
  assert.equal(brokerStoredLead.phone, '919910000099');
  assert.equal(
    brokerStoredLead.email,
    'new-buyer@example.test',
    'privacy filtering must not discard stored contact details',
  );
  const brokerEditedLead = await api(`/api/leads/${brokerCreatedLead.data.id}`, {
    token: tokens.brokerOne,
    method: 'PATCH',
    body: { email: 'updated-buyer@example.test' },
  });
  assert.equal(
    brokerEditedLead.data.email,
    null,
    'broker lead update responses must also suppress buyer email',
  );

  const brokerVisit = (
    await fixturePool.query(
      `INSERT INTO site_visits (org_id,lead_id,project_id,agent_id,scheduled_at) VALUES ($1,$2,$3,$4,now() + interval '1 day') RETURNING id`,
      [fixtures.org.id, fixtures.leads.brokerOne, fixtures.project.id, fixtures.users.brokerOne.id],
    )
  ).rows[0];
  const pastVisit = await api('/api/visits', {
    token: tokens.admin,
    method: 'POST',
    body: { lead_id: fixtures.leads.brokerOne, scheduled_at: '2020-01-02T10:00:00Z' },
  });
  assert.equal(pastVisit.response.status, 400);
  const unauthorizedVisitUpdate = await api(`/api/visits/${brokerVisit.id}`, {
    token: tokens.brokerTwo,
    method: 'PATCH',
    body: { status: 'confirmed' },
  });
  assert.equal(unauthorizedVisitUpdate.response.status, 404);
  const pastReschedule = await api(`/api/visits/${brokerVisit.id}`, {
    token: tokens.brokerOne,
    method: 'PATCH',
    body: { status: 'rescheduled', reschedule_at: '2020-01-02T10:00:00Z' },
  });
  assert.equal(pastReschedule.response.status, 400);
  const futureVisitTime = new Date(Date.now() + 2 * 86400000).toISOString();
  const rescheduledVisit = await api(`/api/visits/${brokerVisit.id}`, {
    token: tokens.brokerOne,
    method: 'PATCH',
    body: { status: 'rescheduled', reschedule_at: futureVisitTime },
  });
  assert.equal(rescheduledVisit.response.status, 200);
  assert.equal(rescheduledVisit.data.status, 'scheduled');
  assert.equal(new Date(rescheduledVisit.data.scheduled_at).toISOString(), futureVisitTime);
  const confirmedVisit = await api(`/api/visits/${brokerVisit.id}`, {
    token: tokens.brokerOne,
    method: 'PATCH',
    body: { status: 'confirmed' },
  });
  assert.equal(confirmedVisit.response.status, 200);
  const reopenedVisit = await api(`/api/visits/${brokerVisit.id}`, {
    token: tokens.brokerOne,
    method: 'PATCH',
    body: { status: 'scheduled' },
  });
  assert.equal(reopenedVisit.response.status, 409);
  const brokerVisits = await api('/api/visits', { token: tokens.brokerOne });
  assert.equal(brokerVisits.data.find((v) => v.id === brokerVisit.id).phone, '••••••0003');
  const brokerDashboard = await api('/api/dashboard', { token: tokens.brokerOne });
  assert.equal(
    brokerDashboard.data.visits.find((v) => v.id === brokerVisit.id).phone,
    '••••••0003',
  );

  const workflowLead = (
    await fixturePool.query(
      `INSERT INTO leads (org_id,project_id,name,phone,source,stage,assigned_to) VALUES ($1,$2,'Visit Workflow Buyer','919911000010','whatsapp','contacted',$3) RETURNING id`,
      [fixtures.org.id, fixtures.project.id, fixtures.users.salesOne.id],
    )
  ).rows[0].id;
  const pendingVisit = (
    await fixturePool.query(
      `INSERT INTO site_visits (org_id,lead_id,project_id,agent_id,status,source,scheduled_by,confirmation_note)
     VALUES ($1,$2,$3,$4,'to_confirm','ai',$4,'Customer asked to visit') RETURNING id`,
      [fixtures.org.id, workflowLead, fixtures.project.id, fixtures.users.salesOne.id],
    )
  ).rows[0];
  const pendingVisits = await api('/api/visits?status=to_confirm', { token: tokens.admin });
  assert.equal(pendingVisits.response.status, 200);
  assert.equal(
    pendingVisits.data.find((v) => v.id === pendingVisit.id)?.status,
    'to_confirm',
    'undated requests should be visible in the To confirm queue',
  );
  const fixedVisitTime = new Date(Date.now() + 4 * 86400000).toISOString();
  const fixedVisit = await api(`/api/visits/${pendingVisit.id}`, {
    token: tokens.salesOne,
    method: 'PATCH',
    body: { status: 'rescheduled', reschedule_at: fixedVisitTime },
  });
  assert.equal(fixedVisit.response.status, 200, JSON.stringify(fixedVisit.data));
  assert.equal(fixedVisit.data.status, 'scheduled');
  assert.equal(new Date(fixedVisit.data.scheduled_at).toISOString(), fixedVisitTime);
  assert.equal(
    (await fixturePool.query('SELECT stage FROM leads WHERE id = $1', [workflowLead])).rows[0]
      .stage,
    'visit_scheduled',
  );
  const repeatedSlotTime = new Date(Date.now() + 5 * 86400000).toISOString();
  const once = await api(`/api/leads/${workflowLead}/visits`, {
    token: tokens.salesOne,
    method: 'POST',
    body: { scheduled_at: repeatedSlotTime },
  });
  const twice = await api(`/api/leads/${workflowLead}/visits`, {
    token: tokens.salesOne,
    method: 'POST',
    body: { scheduled_at: repeatedSlotTime },
  });
  assert.equal(once.response.status, 200);
  assert.equal(twice.response.status, 200);
  assert.equal(
    once.data.id,
    twice.data.id,
    'repeated requests for one slot should reuse the same visit record',
  );
  assert.equal(
    Number(
      (
        await fixturePool.query(
          `SELECT count(*) FROM site_visits WHERE lead_id = $1 AND scheduled_at = $2 AND status IN ('scheduled','confirmed')`,
          [workflowLead, repeatedSlotTime],
        )
      ).rows[0].count,
    ),
    1,
  );

  await fixturePool.query('UPDATE users SET phone = $2 WHERE id = $1', [
    fixtures.users.customerOne.id,
    '919920000009',
  ]);
  const brokerBooking = (
    await fixturePool.query(
      `INSERT INTO bookings (org_id,unit_id,lead_id,customer_id,sold_by,broker_id,deal_value,status) VALUES ($1,$2,$3,$4,$5,$6,100000,'cancelled') RETURNING id`,
      [
        fixtures.org.id,
        fixtures.units['T-103'],
        fixtures.leads.brokerOne,
        fixtures.users.customerOne.id,
        fixtures.users.salesOne.id,
        fixtures.users.brokerOne.id,
      ],
    )
  ).rows[0];
  const brokerBookings = await api('/api/bookings', { token: tokens.brokerOne });
  assert.equal(
    brokerBookings.data.find((b) => b.id === brokerBooking.id).customer_phone,
    '••••••0009',
  );
  const brokerBookingDetail = await api(`/api/bookings/${brokerBooking.id}`, {
    token: tokens.brokerOne,
  });
  assert.equal(brokerBookingDetail.data.customer_phone, '••••••0009');
  assert.equal(
    brokerBookingDetail.data.customer_email,
    null,
    'broker booking details must not return buyer email',
  );
  assert.equal(
    brokerBookingDetail.data.lead_history,
    undefined,
    'broker bookings must not reveal internal lead history',
  );
  assert.equal(
    brokerBookingDetail.data.timeline.some((row) => ['call', 'note', 'message'].includes(row.kind)),
    false,
    'broker booking timeline must not reveal internal lead activity',
  );

  await fixturePool.query(
    `INSERT INTO commissions (org_id, booking_id, user_id, kind, basis, amount, status, paid_on) VALUES
      ($1,$2,$3,'broker_commission','2% of deal',2000,'paid',current_date),
      ($1,$2,$4,'broker_commission','2% of deal',2000,'pending',NULL)`,
    [fixtures.org.id, brokerBooking.id, fixtures.users.brokerOne.id, fixtures.users.brokerTwo.id],
  );
  const ownCommission = await api('/api/commissions', { token: tokens.brokerOne });
  assert.equal(ownCommission.response.status, 200);
  assert.equal(ownCommission.data.length, 1);
  assert.equal(
    ownCommission.data[0].user_id,
    fixtures.users.brokerOne.id,
    'commission ledger must be limited to the signed-in broker',
  );
  assert.equal(ownCommission.data[0].status, 'paid');
  const otherBrokerCommission = await api('/api/commissions', { token: tokens.brokerTwo });
  assert.equal(otherBrokerCommission.data.length, 1);
  assert.equal(otherBrokerCommission.data[0].user_id, fixtures.users.brokerTwo.id);

  const campaignTypeId = (
    await fixturePool.query(
      `SELECT id FROM unit_types WHERE project_id = $1 ORDER BY bhk LIMIT 1`,
      [fixtures.project.id],
    )
  ).rows[0].id;
  const campaignUnit = (
    await fixturePool.query(
      `INSERT INTO units (project_id,unit_type_id,unit_no,floor) VALUES ($1,$2,'T-104',1) RETURNING id`,
      [fixtures.project.id, campaignTypeId],
    )
  ).rows[0].id;
  const campaignLead = (
    await fixturePool.query(
      `INSERT INTO leads (org_id,project_id,name,phone,email,source,source_ref,stage,assigned_to,created_at,updated_at)
     VALUES ($1,$2,'Campaign Buyer','919933000001','campaign-buyer@example.test','share_link',$3,'qualified',$4,now(),now()) RETURNING id`,
      [fixtures.org.id, fixtures.project.id, fixtures.share.token, fixtures.users.salesOne.id],
    )
  ).rows[0].id;
  await fixturePool.query(
    `INSERT INTO site_visits (org_id,lead_id,project_id,agent_id,scheduled_at,status)
     VALUES ($1,$2,$3,$4,now() - interval '1 day','done')`,
    [fixtures.org.id, campaignLead, fixtures.project.id, fixtures.users.salesOne.id],
  );
  const campaignBooking = await api('/api/bookings', {
    token: tokens.admin,
    method: 'POST',
    body: {
      unit_id: campaignUnit,
      customer_name: 'Campaign Buyer',
      customer_email: 'campaign-buyer@example.test',
      customer_phone: '919933000001',
      booking_amount: 0,
    },
  });
  assert.equal(campaignBooking.response.status, 200, JSON.stringify(campaignBooking.data));
  assert.equal(
    campaignBooking.data.lead_id,
    campaignLead,
    'booking should inherit a unique source lead when no lead is selected',
  );
  assert.equal(
    campaignBooking.data.lead_number,
    (await fixturePool.query('SELECT lead_number FROM leads WHERE id = $1', [campaignLead])).rows[0]
      .lead_number,
  );
  await fixturePool.query(
    `INSERT INTO leads (org_id,project_id,name,phone,source,stage,created_at,updated_at)
     VALUES ($1,$2,'Stalled Lead','919933000002','leadsathi','contacted',now() - interval '20 days',now() - interval '8 days')`,
    [fixtures.org.id, fixtures.project.id],
  );
  const conversionReport = await api('/api/reports/conversions?days=90', { token: tokens.admin });
  assert.equal(conversionReport.response.status, 200, JSON.stringify(conversionReport.data));
  const campaignRow = conversionReport.data.sources.find(
    (row) => row.source === 'Shared kit' && row.project === 'Test Residences',
  );
  assert.ok(campaignRow, 'source report should include the originating shared campaign');
  assert.equal(campaignRow.visited, 1);
  assert.equal(campaignRow.booked, 1);
  assert.ok(
    conversionReport.data.projects.find((row) => row.project === 'Test Residences').booked >= 1,
  );
  assert.ok(
    conversionReport.data.stuck.some((row) => row.stage === 'contacted' && row.leads >= 1),
    'stuck stage report should include old active leads',
  );
  const analyticsReport = await api(
    `/api/reports/analytics?period=year&year=${new Date().getFullYear()}&project=${fixtures.project.id}&source=share_link&campaign=${fixtures.share.token}`,
    { token: tokens.admin },
  );
  assert.equal(analyticsReport.response.status, 200, JSON.stringify(analyticsReport.data));
  assert.equal(
    Number(analyticsReport.data.totals.leads),
    1,
    'project, source, and campaign filters should count the matching lead',
  );
  assert.equal(Number(analyticsReport.data.totals.visits_completed), 1);
  assert.equal(Number(analyticsReport.data.totals.sales_units), 1);
  assert.equal(Number(analyticsReport.data.projects[0].bookings), 1);
  const combinedFiltersReport = await api(
    `/api/reports/analytics?period=year&year=${new Date().getFullYear()}&project=${fixtures.project.id}&salesperson=${fixtures.users.salesOne.id}&broker=${fixtures.users.brokerOne.id}&source=share_link&campaign=${fixtures.share.token}`,
    { token: tokens.admin },
  );
  assert.equal(
    combinedFiltersReport.response.status,
    200,
    JSON.stringify(combinedFiltersReport.data),
  );
  assert.equal(
    (
      await api('/api/reports/analytics?period=custom&from=2026-02-30&to=2026-03-01', {
        token: tokens.admin,
      })
    ).response.status,
    400,
  );
  const dashboardAnalytics = await api('/api/dashboard/analytics?months=6', {
    token: tokens.admin,
  });
  assert.equal(dashboardAnalytics.response.status, 200, JSON.stringify(dashboardAnalytics.data));
  assert.equal(dashboardAnalytics.data.rows.length, 6);
  const dashboardAnalyticsYear = await api('/api/dashboard/analytics?months=12', {
    token: tokens.admin,
  });
  assert.equal(dashboardAnalyticsYear.data.rows.length, 12);
  for (const token of [tokens.salesOne, tokens.brokerOne]) {
    for (const filter of ['month=2025-01', 'from=2025-01-01&to=2025-01-31']) {
      const dashboard = await api(`/api/dashboard?${filter}`, { token });
      assert.equal(dashboard.response.status, 200, JSON.stringify(dashboard.data));
      assert.equal(Number(dashboard.data.sold.value), 0);
      assert.equal(Number(dashboard.data.earnings.month), 0);
    }
  }
  for (const filter of [
    'month=2026-13',
    'from=2026-02-30&to=2026-03-01',
    'from=2026-03-02&to=2026-03-01',
    'from=2026-03-01',
  ]) {
    assert.equal(
      (await api(`/api/dashboard?${filter}`, { token: tokens.admin })).response.status,
      400,
    );
  }
  assert.equal(
    (await api('/api/payroll?month=2026-13', { token: tokens.admin })).response.status,
    400,
  );
  assert.equal((await api('/api/payroll?month=', { token: tokens.admin })).response.status, 400);
  assert.equal(
    (await api('/api/hr/payroll?month=0000-12', { token: tokens.admin })).response.status,
    400,
  );
  assert.equal(
    (await api('/api/reports/conversions?days=45', { token: tokens.admin })).response.status,
    400,
  );
  assert.equal(
    (await api('/api/reports/conversions', { token: tokens.brokerOne })).response.status,
    403,
  );

  const fallbackDraft = await api(`/api/leads/${fixtures.leads.salesOne}/ai-objection`, {
    token: tokens.salesOne,
    method: 'POST',
    body: { objection: 'What is the confirmed possession date?' },
  });
  assert.equal(fallbackDraft.response.status, 200);
  assert.equal(fallbackDraft.data.isDraft, true);
  assert.match(fallbackDraft.data.reviewNotice, /Confirm factual/);

  const bookingBody = (unitId) => ({
    unit_id: unitId,
    customer_name: 'Customer One',
    customer_email: fixtures.users.customerOne.email,
    customer_phone: '919920000001',
    booking_amount: 0,
  });
  const invalidBooking = await api('/api/bookings', {
    token: tokens.admin,
    method: 'POST',
    body: {
      ...bookingBody(fixtures.units['T-102']),
      customer_email: 'invalid-email',
      booking_amount: 0,
    },
  });
  assert.equal(invalidBooking.response.status, 400);
  assert.equal(
    (await fixturePool.query('SELECT status FROM units WHERE id = $1', [fixtures.units['T-102']]))
      .rows[0].status,
    'available',
  );
  assert.equal(
    Number(
      (
        await fixturePool.query('SELECT count(*) FROM bookings WHERE unit_id = $1', [
          fixtures.units['T-102'],
        ])
      ).rows[0].count,
    ),
    0,
  );

  const bookingAttempts = await Promise.all([
    api('/api/bookings', {
      token: tokens.salesOne,
      method: 'POST',
      body: bookingBody(fixtures.units['T-101']),
    }),
    api('/api/bookings', {
      token: tokens.salesTwo,
      method: 'POST',
      body: bookingBody(fixtures.units['T-101']),
    }),
  ]);
  const accepted = bookingAttempts.filter((x) => x.response.status === 200);
  const conflicts = bookingAttempts.filter((x) => x.response.status === 409);
  assert.equal(accepted.length, 1, 'Exactly one concurrent booking should succeed');
  assert.equal(conflicts.length, 1, 'The competing booking should receive a conflict');
  const booking = accepted[0].data;

  // Buyer portal: account-scoped booking data, visit actions, construction progress, and private documents.
  assert.match(booking.lead_number, /^NIV-L-\d{6,}$/);
  assert.ok(booking.lead_id, 'direct booking creates a linked lead');
  assert.equal(
    (await api(`/api/bookings/${booking.id}`, { token: tokens.admin })).data.lead_number,
    booking.lead_number,
  );
  assert.equal(
    (await api('/api/bookings', { token: tokens.admin })).data.find((row) => row.id === booking.id)
      .lead_number,
    booking.lead_number,
  );
  assert.equal(
    (await api(`/api/leads/${booking.lead_id}`, { token: tokens.admin, method: 'DELETE' })).response
      .status,
    409,
  );
  await assert.rejects(
    fixturePool.query('UPDATE bookings SET lead_id = $2 WHERE id = $1', [
      booking.id,
      fixtures.leads.salesOne,
    ]),
    /cannot be changed/,
  );
  const portalVisitTime = new Date(Date.now() + 3 * 86400000).toISOString();
  const portalVisit = (
    await fixturePool.query(
      `INSERT INTO site_visits (org_id,lead_id,project_id,agent_id,scheduled_at) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
      [
        fixtures.org.id,
        booking.lead_id,
        fixtures.project.id,
        fixtures.users.salesOne.id,
        portalVisitTime,
      ],
    )
  ).rows[0];
  await fixturePool.query(
    `INSERT INTO lead_events (lead_id,actor_id,kind,body) VALUES ($1,$2,'call','Discussed floor plan')`,
    [booking.lead_id, fixtures.users.salesOne.id],
  );
  await fixturePool.query(`UPDATE leads SET notes = 'Original requirement' WHERE id = $1`, [
    booking.lead_id,
  ]);
  await fixturePool.query(`UPDATE leads SET notes = 'Updated requirement' WHERE id = $1`, [
    booking.lead_id,
  ]);
  const historyChat = (
    await fixturePool.query(
      `INSERT INTO chats (org_id,lead_id,ai_enabled) VALUES ($1,$2,false) RETURNING id`,
      [fixtures.org.id, booking.lead_id],
    )
  ).rows[0];
  await fixturePool.query(
    `INSERT INTO chat_messages (chat_id,sender,body) VALUES ($1,'customer','Please send the floor plan')`,
    [historyChat.id],
  );
  const leadDocumentForm = new FormData();
  leadDocumentForm.append(
    'files',
    new Blob(['%PDF-1.4\nLead floor plan'], { type: 'application/pdf' }),
    'floor-plan.pdf',
  );
  const uploadedLeadDocument = await api(`/api/leads/${booking.lead_id}/documents`, {
    token: tokens.admin,
    method: 'POST',
    body: leadDocumentForm,
  });
  assert.equal(
    uploadedLeadDocument.response.status,
    201,
    JSON.stringify(uploadedLeadDocument.data),
  );
  const unauthorizedLeadDocument = await api(`/api/leads/${booking.lead_id}/documents`, {
    token: tokens.brokerOne,
    method: 'POST',
    body: leadDocumentForm,
  });
  assert.equal(unauthorizedLeadDocument.response.status, 404);
  const bookingWithHistory = await api(`/api/bookings/${booking.id}`, { token: tokens.admin });
  assert.equal(bookingWithHistory.data.lead_number, booking.lead_number);
  assert.ok(
    bookingWithHistory.data.lead_history.events.some(
      (event) => event.body === 'Discussed floor plan',
    ),
  );
  assert.ok(
    bookingWithHistory.data.lead_history.events.some(
      (event) =>
        event.body.includes('Original requirement') && event.body.includes('Updated requirement'),
    ),
  );
  assert.ok(
    bookingWithHistory.data.lead_history.messages.some(
      (message) => message.body === 'Please send the floor plan',
    ),
  );
  assert.ok(
    bookingWithHistory.data.lead_history.visits.some((visit) => visit.id === portalVisit.id),
  );
  assert.ok(
    bookingWithHistory.data.lead_history.documents.some(
      (document) => document.title === 'floor-plan.pdf',
    ),
  );
  assert.ok(
    bookingWithHistory.data.timeline.some(
      (row) => row.kind === 'lead' && row.detail === booking.lead_number,
    ),
  );
  assert.ok(
    bookingWithHistory.data.timeline.some(
      (row) => row.kind === 'booking' && row.booking_id === booking.id,
    ),
  );
  assert.ok(
    bookingWithHistory.data.timeline.some(
      (row) => row.kind === 'call' && row.detail === 'Discussed floor plan',
    ),
  );
  assert.ok(
    bookingWithHistory.data.timeline.some(
      (row) => row.kind === 'message' && row.detail === 'Please send the floor plan',
    ),
  );
  assert.equal(
    (await fetch(`${baseUrl}${bookingWithHistory.data.lead_history.documents[0].url}`)).status,
    200,
  );
  const staffPortalWithHistory = await api('/api/portal', { token: tokens.admin });
  assert.ok(
    staffPortalWithHistory.data.bookings
      .find((row) => row.id === booking.id)
      .lead_history.messages.some((message) => message.body === 'Please send the floor plan'),
  );
  await fixturePool.query(
    `INSERT INTO project_updates (project_id,title,body,stage_name,progress_pct,media_urls) VALUES ($1,'Buyer portal update','Foundation work is complete.','Foundation',25,'[]')`,
    [fixtures.project.id],
  );
  await fixturePool.query(
    `INSERT INTO payments (booking_id,amount,mode,milestone) VALUES ($1,100,'NEFT','Booking amount')`,
    [booking.id],
  );

  const forbiddenBookingPortal = await api('/api/portal', { token: tokens.customerTwo });
  assert.equal(forbiddenBookingPortal.response.status, 200);
  assert.equal(
    forbiddenBookingPortal.data.bookings.some((row) => row.id === booking.id),
    false,
  );
  const customerPortal = await api('/api/portal', { token: tokens.customerOne });
  assert.equal(customerPortal.response.status, 200, JSON.stringify(customerPortal.data));
  const portalBooking = customerPortal.data.bookings.find((row) => row.id === booking.id);
  assert.ok(portalBooking, 'buyer should see their booking');
  assert.equal(portalBooking.lead_number, booking.lead_number);
  assert.equal(
    portalBooking.lead_history,
    undefined,
    'internal lead activity must stay private from buyer',
  );
  assert.ok(portalBooking.timeline.some((row) => row.kind === 'booking'));
  assert.ok(portalBooking.timeline.some((row) => row.kind === 'payment'));
  assert.equal(
    portalBooking.timeline.some((row) => row.kind === 'call' || row.kind === 'message'),
    false,
  );
  assert.equal(portalBooking.payments.length, 1);
  assert.equal(portalBooking.payments[0].lead_number, booking.lead_number);
  assert.equal(
    portalBooking.updates.some((update) => update.title === 'Buyer portal update'),
    true,
  );
  assert.equal(
    portalBooking.visits.some((visit) => visit.id === portalVisit.id),
    true,
  );
  assert.deepEqual(
    portalBooking.schedule.map((item) => item.milestone),
    ['Booking'],
  );

  const unauthorizedVisitAction = await api(`/api/portal/visits/${portalVisit.id}`, {
    token: tokens.customerTwo,
    method: 'PATCH',
    body: { action: 'confirm' },
  });
  assert.equal(unauthorizedVisitAction.response.status, 404);
  const invalidPortalReschedule = await api(`/api/portal/visits/${portalVisit.id}`, {
    token: tokens.customerOne,
    method: 'PATCH',
    body: { action: 'reschedule', scheduled_at: '2020-01-01T10:00:00Z' },
  });
  assert.equal(invalidPortalReschedule.response.status, 400);
  const confirmedPortalVisit = await api(`/api/portal/visits/${portalVisit.id}`, {
    token: tokens.customerOne,
    method: 'PATCH',
    body: { action: 'confirm' },
  });
  assert.equal(
    confirmedPortalVisit.response.status,
    200,
    JSON.stringify(confirmedPortalVisit.data),
  );
  assert.equal(confirmedPortalVisit.data.status, 'confirmed');
  const newPortalVisitTime = new Date(Date.now() + 5 * 86400000).toISOString();
  const rescheduledPortalVisit = await api(`/api/portal/visits/${portalVisit.id}`, {
    token: tokens.customerOne,
    method: 'PATCH',
    body: { action: 'reschedule', scheduled_at: newPortalVisitTime, reason: 'Travel conflict' },
  });
  assert.equal(
    rescheduledPortalVisit.response.status,
    200,
    JSON.stringify(rescheduledPortalVisit.data),
  );
  assert.equal(rescheduledPortalVisit.data.status, 'scheduled');
  assert.equal(
    new Date(rescheduledPortalVisit.data.scheduled_at).toISOString(),
    newPortalVisitTime,
  );
  const persistedPortalVisit = await fixturePool.query(
    'SELECT status, scheduled_at, feedback FROM site_visits WHERE id = $1',
    [portalVisit.id],
  );
  assert.equal(persistedPortalVisit.rows[0].status, 'scheduled');
  assert.equal(
    new Date(persistedPortalVisit.rows[0].scheduled_at).toISOString(),
    newPortalVisitTime,
  );
  assert.match(persistedPortalVisit.rows[0].feedback, /Buyer requested reschedule/);

  const buyerDocumentForm = new FormData();
  buyerDocumentForm.append('category', 'agreement');
  buyerDocumentForm.append(
    'files',
    new Blob(['%PDF-1.4\nBuyer agreement test'], { type: 'application/pdf' }),
    'agreement.pdf',
  );
  const uploadedBuyerDocument = await api(`/api/bookings/${booking.id}/documents`, {
    token: tokens.admin,
    method: 'POST',
    body: buyerDocumentForm,
  });
  assert.equal(
    uploadedBuyerDocument.response.status,
    201,
    JSON.stringify(uploadedBuyerDocument.data),
  );
  assert.equal(uploadedBuyerDocument.data[0].category, 'agreement');
  const portalWithDocument = await api('/api/portal', { token: tokens.customerOne });
  const buyerDocument = portalWithDocument.data.bookings.find((row) => row.id === booking.id)
    .documents[0];
  assert.equal(buyerDocument.title, 'agreement.pdf');
  assert.match(buyerDocument.url, /^\/private-files\/booking-documents\//);
  assert.equal(
    (await fetch(`${baseUrl}${buyerDocument.url}`)).status,
    200,
    'buyer can open the private document link',
  );
  assert.equal(
    (await api('/api/portal', { token: tokens.customerTwo })).data.bookings.some(
      (row) => row.id === booking.id,
    ),
    false,
    'another buyer must not receive this booking or its documents',
  );

  const skippedBookingStatus = await api(`/api/bookings/${booking.id}`, {
    token: tokens.admin,
    method: 'PATCH',
    body: { status: 'possession' },
  });
  assert.equal(skippedBookingStatus.response.status, 409);
  const emptyBookingStatus = await api(`/api/bookings/${booking.id}`, {
    token: tokens.admin,
    method: 'PATCH',
    body: { status: '' },
  });
  assert.equal(emptyBookingStatus.response.status, 400);
  const bookingBeforeInvalidChecklist = await fixturePool.query(
    'SELECT status, registry_checklist FROM bookings WHERE id = $1',
    [booking.id],
  );
  const invalidRegistryChecklist = await api(`/api/bookings/${booking.id}`, {
    token: tokens.admin,
    method: 'PATCH',
    body: { registry_checklist: { stamp_duty_paid: 'yes' } },
  });
  assert.equal(invalidRegistryChecklist.response.status, 400);
  const unchangedBooking = await fixturePool.query(
    'SELECT status, registry_checklist FROM bookings WHERE id = $1',
    [booking.id],
  );
  assert.deepEqual(unchangedBooking.rows[0], bookingBeforeInvalidChecklist.rows[0]);

  for (const status of ['agreement', 'registered']) {
    const transition = await api(`/api/bookings/${booking.id}`, {
      token: tokens.admin,
      method: 'PATCH',
      body: { status },
    });
    assert.equal(
      transition.response.status,
      200,
      `Expected booking transition to ${status}: ${JSON.stringify(transition.data)}`,
    );
  }
  const pendingChecklist = (await api(`/api/bookings/${booking.id}`, { token: tokens.admin })).data
    .possession_checklist;
  assert.deepEqual(
    new Set(pendingChecklist.missing_documents),
    new Set(['Registered deed', 'No objection certificate']),
  );
  assert.equal(
    (
      await api(`/api/bookings/${booking.id}`, {
        token: tokens.admin,
        method: 'PATCH',
        body: { status: 'possession' },
      })
    ).response.status,
    409,
  );
  assert.equal(
    (
      await api(`/api/bookings/${booking.id}/possession/work`, {
        token: tokens.salesOne,
        method: 'POST',
        body: { title: 'Fix tap' },
      })
    ).response.status,
    403,
  );
  const work = await api(`/api/bookings/${booking.id}/possession/work`, {
    token: tokens.admin,
    method: 'POST',
    body: { title: 'Fix tap', detail: 'Kitchen sink' },
  });
  assert.equal(work.response.status, 201, JSON.stringify(work.data));
  const extraRequirement = await api(`/api/bookings/${booking.id}/possession/requirements`, {
    token: tokens.admin,
    method: 'POST',
    body: { category: 'identity', label: 'Buyer ID proof' },
  });
  assert.equal(extraRequirement.response.status, 201);
  assert.equal(
    (
      await api(`/api/bookings/${booking.id}/possession/requirements`, {
        token: tokens.admin,
        method: 'POST',
        body: { category: 'identity', label: 'Again' },
      })
    ).response.status,
    409,
  );
  const registryDoc = new FormData();
  registryDoc.append('category', 'registry');
  registryDoc.append(
    'files',
    new Blob(['%PDF-1.4\nRegistered deed'], { type: 'application/pdf' }),
    'deed.pdf',
  );
  assert.equal(
    (
      await api(`/api/bookings/${booking.id}/documents`, {
        token: tokens.admin,
        method: 'POST',
        body: registryDoc,
      })
    ).response.status,
    201,
  );
  const identityDoc = new FormData();
  identityDoc.append('category', 'identity');
  identityDoc.append(
    'files',
    new Blob(['%PDF-1.4\nBuyer ID'], { type: 'application/pdf' }),
    'id.pdf',
  );
  assert.equal(
    (
      await api(`/api/bookings/${booking.id}/documents`, {
        token: tokens.admin,
        method: 'POST',
        body: identityDoc,
      })
    ).response.status,
    201,
  );
  const requirement = pendingChecklist.documents.find((row) => row.category === 'noc');
  assert.equal(
    (
      await api(`/api/bookings/${booking.id}/possession/requirements/${requirement.id}`, {
        token: tokens.admin,
        method: 'PATCH',
        body: { waived: true },
      })
    ).response.status,
    400,
  );
  assert.equal(
    (
      await api(`/api/bookings/${booking.id}/possession/requirements/${requirement.id}`, {
        token: tokens.admin,
        method: 'PATCH',
        body: { waived: true, reason: 'Builder confirms no NOC applies' },
      })
    ).response.status,
    200,
  );
  assert.equal(
    (
      await api(`/api/bookings/${booking.id}`, {
        token: tokens.admin,
        method: 'PATCH',
        body: { status: 'possession' },
      })
    ).response.status,
    409,
    'open work must block handover',
  );
  assert.equal(
    (
      await api(`/api/bookings/${booking.id}/possession/work/${work.data.id}`, {
        token: tokens.admin,
        method: 'PATCH',
        body: { status: 'resolved' },
      })
    ).response.status,
    400,
  );
  assert.equal(
    (
      await api(`/api/bookings/${booking.id}/possession/work/${work.data.id}`, {
        token: tokens.admin,
        method: 'PATCH',
        body: { status: 'resolved', resolution_note: 'Tap replaced and checked' },
      })
    ).response.status,
    200,
  );
  const buyerChecklist = (
    await api('/api/portal', { token: tokens.customerOne })
  ).data.bookings.find((row) => row.id === booking.id).possession_checklist;
  assert.equal(buyerChecklist.ready, true);
  assert.ok(
    buyerChecklist.work.some((row) => row.title === 'Fix tap' && row.status === 'resolved'),
  );
  const possession = await api(`/api/bookings/${booking.id}`, {
    token: tokens.admin,
    method: 'PATCH',
    body: { status: 'possession' },
  });
  assert.equal(possession.response.status, 200, JSON.stringify(possession.data));
  assert.equal(possession.data.handover_status, 'completed');
  assert.equal(
    (
      await api(`/api/bookings/${booking.id}/possession/work`, {
        token: tokens.admin,
        method: 'POST',
        body: { title: 'Late work' },
      })
    ).response.status,
    409,
  );
  const handoverTransition = await api(`/api/bookings/${booking.id}`, {
    token: tokens.admin,
    method: 'PATCH',
    body: { handover_status: 'completed' },
  });
  assert.equal(handoverTransition.response.status, 200);
  const continuous = (await api(`/api/bookings/${booking.id}`, { token: tokens.admin })).data
    .timeline;
  assert.ok(continuous.some((row) => row.kind === 'status' && row.detail.includes('possession')));
  assert.ok(continuous.some((row) => row.kind === 'handover' && row.detail.includes('completed')));
  assert.ok(
    (await api('/api/portal', { token: tokens.customerOne })).data.bookings
      .find((row) => row.id === booking.id)
      .timeline.some((row) => row.kind === 'handover' && row.detail.includes('completed')),
  );
  const backwardsBookingStatus = await api(`/api/bookings/${booking.id}`, {
    token: tokens.admin,
    method: 'PATCH',
    body: { status: 'agreement' },
  });
  assert.equal(backwardsBookingStatus.response.status, 409);
  assert.equal(
    (await fixturePool.query('SELECT status FROM bookings WHERE id = $1', [booking.id])).rows[0]
      .status,
    'possession',
  );

  const overpayment = await api(`/api/bookings/${booking.id}/payments`, {
    token: tokens.admin,
    method: 'POST',
    body: { amount: Number(booking.deal_value) + 1, mode: 'UPI' },
  });
  assert.equal(overpayment.response.status, 400);
  const recordedPayment = await api(`/api/bookings/${booking.id}/payments`, {
    token: tokens.admin,
    method: 'POST',
    body: { amount: 1, mode: 'UPI', milestone: 'Final check' },
  });
  assert.equal(recordedPayment.response.status, 200);
  assert.equal(recordedPayment.data.lead_number, booking.lead_number);
  assert.ok(
    (await api(`/api/leads/${booking.lead_id}`, { token: tokens.admin })).data.timeline.some(
      (row) => row.kind === 'payment' && row.detail.includes('Final check'),
    ),
  );
  assert.equal(
    (await api(`/api/bookings/${booking.id}`, { token: tokens.admin })).data.payments.find(
      (payment) => payment.id === recordedPayment.data.id,
    ).lead_number,
    booking.lead_number,
  );

  const ownTicket = await api('/api/tickets', {
    token: tokens.customerOne,
    method: 'POST',
    body: {
      booking_id: booking.id,
      category: 'plumbing',
      title: 'Integration test leak',
      priority: 'urgent',
    },
  });
  assert.equal(ownTicket.response.status, 200, JSON.stringify(ownTicket.data));
  const customerTickets = await api('/api/tickets', { token: tokens.customerOne });
  assert.equal(
    customerTickets.data.some((ticket) => ticket.id === ownTicket.data.id),
    true,
    'buyer should see their complaint in the self-service list',
  );
  const otherTicket = await api('/api/tickets', {
    token: tokens.customerTwo,
    method: 'POST',
    body: { booking_id: booking.id, category: 'plumbing', title: 'Unauthorized ticket' },
  });
  assert.equal(otherTicket.response.status, 404);

  const internalComment = await api(`/api/tickets/${ownTicket.data.id}/comments`, {
    token: tokens.admin,
    method: 'POST',
    body: (() => {
      const form = new FormData();
      form.append('body', 'Internal operations note');
      form.append('internal', 'true');
      form.append(
        'photos',
        new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])], {
          type: 'image/png',
        }),
        'internal.png',
      );
      return form;
    })(),
  });
  assert.equal(internalComment.response.status, 200);
  const adminTicket = await api(`/api/tickets/${ownTicket.data.id}`, { token: tokens.admin });
  assert.equal(adminTicket.response.status, 200);
  assert.equal(adminTicket.data.files.length, 1);
  const protectedFileUrl = adminTicket.data.files[0].url;
  assert.match(protectedFileUrl, /^\/private-files\/tickets\//);
  const protectedFile = await fetch(`${baseUrl}${protectedFileUrl}`);
  assert.equal(protectedFile.status, 200);
  const tamperedFileUrl = protectedFileUrl.replace(/tickets\/[^?]+/, `tickets/${randomUUID()}`);
  assert.equal((await fetch(`${baseUrl}${tamperedFileUrl}`)).status, 404);
  const customerTicket = await api(`/api/tickets/${ownTicket.data.id}`, {
    token: tokens.customerOne,
  });
  assert.equal(customerTicket.response.status, 200);
  assert.equal(
    customerTicket.data.comments.some((x) => x.body === 'Internal operations note'),
    false,
  );
  assert.equal(
    customerTicket.data.files.length,
    0,
    'customers must not receive attachments from internal notes',
  );
  const privateKey = (
    await fixturePool.query('SELECT url FROM ticket_files WHERE ticket_id = $1', [
      ownTicket.data.id,
    ])
  ).rows[0].url;
  assert.match(privateKey, /^private\//);
  assert.equal(
    (await fetch(`${baseUrl}/uploads/${privateKey}`)).status,
    404,
    'private upload storage must not be served as a public static file',
  );
  assert.equal(
    (await api(`/api/tickets/${ownTicket.data.id}`, { token: tokens.customerTwo })).response.status,
    404,
  );

  const avatarForm = new FormData();
  avatarForm.append(
    'files',
    new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])], {
      type: 'image/png',
    }),
    'avatar.png',
  );
  const avatarUpload = await api('/api/me/avatar', {
    token: tokens.admin,
    method: 'POST',
    body: avatarForm,
  });
  assert.equal(avatarUpload.response.status, 200);
  assert.match(avatarUpload.data.avatar_url, /^\/private-files\/avatars\//);
  assert.equal((await fetch(`${baseUrl}${avatarUpload.data.avatar_url}`)).status, 200);
  const avatarKey = (
    await fixturePool.query("SELECT profile->>'avatar_path' AS path FROM users WHERE id = $1", [
      fixtures.users.admin.id,
    ])
  ).rows[0].path;
  assert.match(avatarKey, /^private\//);
  assert.equal(
    (await fetch(`${baseUrl}/uploads/${avatarKey}`)).status,
    404,
    'profile pictures must not be served as public static files',
  );

  const badUpload = new FormData();
  badUpload.append(
    'files',
    new Blob(['<script>alert(1)</script>'], { type: 'image/png' }),
    'payload.html',
  );
  const uploadResult = await api('/api/uploads', {
    token: tokens.admin,
    method: 'POST',
    body: badUpload,
  });
  assert.equal(uploadResult.response.status, 400);
  const validMedia = new FormData();
  validMedia.append('kind', 'image');
  validMedia.append(
    'unit_type_id',
    (
      await fixturePool.query(
        `SELECT id FROM unit_types WHERE project_id=$1 ORDER BY bhk LIMIT 1`,
        [fixtures.project.id],
      )
    ).rows[0].id,
  );
  validMedia.append(
    'files',
    new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])], {
      type: 'image/png',
    }),
    'sample.png',
  );
  const validMediaUpload = await api(`/api/projects/${fixtures.project.id}/media`, {
    token: tokens.admin,
    method: 'POST',
    body: validMedia,
  });
  assert.equal(validMediaUpload.response.status, 200, JSON.stringify(validMediaUpload.data));
  assert.equal(validMediaUpload.data[0].kind, 'image');
  const unitMedia = new FormData();
  unitMedia.append('kind', 'image');
  unitMedia.append('unit_id', fixtures.units['T-102']);
  unitMedia.append(
    'files',
    new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])], {
      type: 'image/png',
    }),
    'unit.png',
  );
  const uploadedUnitMedia = await api(`/api/projects/${fixtures.project.id}/media`, {
    token: tokens.admin,
    method: 'POST',
    body: unitMedia,
  });
  assert.equal(uploadedUnitMedia.response.status, 200, JSON.stringify(uploadedUnitMedia.data));
  assert.equal(uploadedUnitMedia.data[0].unit_id, fixtures.units['T-102']);
  const unitPlan = new FormData();
  unitPlan.append('kind', 'floorplan');
  unitPlan.append('unit_id', fixtures.units['T-102']);
  unitPlan.append(
    'files',
    new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])], {
      type: 'image/png',
    }),
    'unit-plan.png',
  );
  const uploadedPlan = await api(`/api/projects/${fixtures.project.id}/media`, {
    token: tokens.admin,
    method: 'POST',
    body: unitPlan,
  });
  assert.equal(uploadedPlan.response.status, 200, JSON.stringify(uploadedPlan.data));
  assert.equal(uploadedPlan.data[0].unit_id, fixtures.units['T-102']);
  const projectPlan = new FormData();
  projectPlan.append('kind', 'floorplan');
  projectPlan.append(
    'files',
    new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])], {
      type: 'image/png',
    }),
    'site-plan.png',
  );
  const uploadedProjectPlan = await api(`/api/projects/${fixtures.project.id}/media`, {
    token: tokens.admin,
    method: 'POST',
    body: projectPlan,
  });
  assert.equal(uploadedProjectPlan.response.status, 200, JSON.stringify(uploadedProjectPlan.data));
  assert.equal(uploadedProjectPlan.data[0].unit_id, null);
  assert.equal(uploadedProjectPlan.data[0].unit_type_id, null);
  const unauthorizedMedia = new FormData();
  unauthorizedMedia.append('kind', 'image');
  unauthorizedMedia.append('unit_id', fixtures.units['T-102']);
  unauthorizedMedia.append(
    'files',
    new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])], {
      type: 'image/png',
    }),
    'no-access.png',
  );
  assert.equal(
    (
      await api(`/api/projects/${fixtures.project.id}/media`, {
        token: tokens.salesOne,
        method: 'POST',
        body: unauthorizedMedia,
      })
    ).response.status,
    403,
  );
  const badUnitMedia = new FormData();
  badUnitMedia.append('kind', 'image');
  badUnitMedia.append('unit_id', '00000000-0000-0000-0000-000000000001');
  badUnitMedia.append(
    'files',
    new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])], {
      type: 'image/png',
    }),
    'wrong.png',
  );
  assert.equal(
    (
      await api(`/api/projects/${fixtures.project.id}/media`, {
        token: tokens.admin,
        method: 'POST',
        body: badUnitMedia,
      })
    ).response.status,
    400,
  );

  const trackedUnitLink = await api('/api/share', {
    token: tokens.salesOne,
    method: 'POST',
    body: {
      project_id: fixtures.project.id,
      unit_id: fixtures.units['T-102'],
      lead_id: fixtures.leads.salesOne,
    },
  });
  assert.equal(trackedUnitLink.response.status, 200);
  assert.equal(
    (
      await api(`/api/share/${trackedUnitLink.data.id}/send-whatsapp`, {
        token: tokens.salesOne,
        method: 'POST',
        body: {},
      })
    ).response.status,
    409,
    'media send requires a connected client chat',
  );
  const trackedPage = await api(`/p/${trackedUnitLink.data.token}`);
  assert.equal(trackedPage.response.status, 200);
  assert.ok(trackedPage.data.media.some((m) => m.unit_id === fixtures.units['T-102']));
  assert.ok(
    (
      await fixturePool.query(
        `SELECT 1 FROM lead_events WHERE lead_id=$1 AND kind='share_view' AND body LIKE 'Client viewed T-102 link%'`,
        [fixtures.leads.salesOne],
      )
    ).rowCount,
  );
  assert.equal((await api(`/p/${trackedUnitLink.data.token}?preview=1`)).response.status, 200);
  assert.equal(
    (
      await fixturePool.query(
        `SELECT count(*)::int AS total FROM lead_events WHERE lead_id=$1 AND kind='share_view'`,
        [fixtures.leads.salesOne],
      )
    ).rows[0].total,
    1,
    'sender preview must not count as a client view',
  );
  await api(`/p/${trackedUnitLink.data.token}`);
  assert.equal(
    (
      await fixturePool.query(
        `SELECT count(*)::int AS total FROM lead_events WHERE lead_id=$1 AND kind='share_view'`,
        [fixtures.leads.salesOne],
      )
    ).rows[0].total,
    2,
    'each open adds a lead history entry',
  );
  assert.equal(
    (
      await api(`/api/share/${trackedUnitLink.data.id}/send-whatsapp`, {
        token: tokens.salesTwo,
        method: 'POST',
        body: {},
      })
    ).response.status,
    404,
  );
  const number = (
    await fixturePool.query(
      `INSERT INTO wa_numbers (org_id,user_id,phone_number_id,access_token) VALUES ($1,$2,'share-test-number','mock-token') RETURNING id`,
      [fixtures.org.id, fixtures.users.salesOne.id],
    )
  ).rows[0];
  const shareChat = (
    await fixturePool.query(
      `INSERT INTO chats (org_id,lead_id,wa_number_id,agent_id,last_customer_at) VALUES ($1,$2,$3,$4,now()) RETURNING id`,
      [fixtures.org.id, fixtures.leads.salesOne, number.id, fixtures.users.salesOne.id],
    )
  ).rows[0];
  await fixturePool.query(
    `INSERT INTO media (org_id,project_id,unit_id,kind,url,title) VALUES ($1,$2,$3,'video','https://media.integration.test/tour.mp4','Flat tour')`,
    [fixtures.org.id, fixtures.project.id, fixtures.units['T-102']],
  );
  await fixturePool.query(
    `INSERT INTO media (org_id,project_id,unit_id,kind,url,title) VALUES ($1,$2,$3,'image','https://media.integration.test/other-flat.jpg','Other flat')`,
    [fixtures.org.id, fixtures.project.id, fixtures.units['T-103']],
  );
  await fixturePool.query(
    `UPDATE projects SET cover_url='https://media.integration.test/cover.jpg' WHERE id=$1`,
    [fixtures.project.id],
  );
  const deliveredShare = await api(`/api/share/${trackedUnitLink.data.id}/send-whatsapp`, {
    token: tokens.salesOne,
    method: 'POST',
    body: { message: 'Your flat details' },
  });
  assert.equal(deliveredShare.response.status, 200, JSON.stringify(deliveredShare.data));
  assert.equal(deliveredShare.data.link_sent, true);
  assert.equal(
    deliveredShare.data.media.filter((m) => m.sent).length,
    4,
    'cover, type photo, unit photo and unit video are sent as WhatsApp media',
  );
  const trackedProjectLink = await api('/api/share', {
    token: tokens.salesOne,
    method: 'POST',
    body: { project_id: fixtures.project.id, lead_id: fixtures.leads.salesOne },
  });
  const projectDelivery = await api(`/api/share/${trackedProjectLink.data.id}/send-whatsapp`, {
    token: tokens.salesOne,
    method: 'POST',
    body: {},
  });
  assert.equal(projectDelivery.response.status, 200, JSON.stringify(projectDelivery.data));
  assert.equal(
    projectDelivery.data.media.filter((m) => m.sent).length,
    5,
    'project share includes the cover and visuals from every flat',
  );
  await fixturePool.query(
    `INSERT INTO media (org_id,project_id,unit_id,kind,url,title) VALUES ($1,$2,$3,'image','/uploads/missing.webp','Unsupported photo')`,
    [fixtures.org.id, fixtures.project.id, fixtures.units['T-102']],
  );
  const partialDelivery = await api(`/api/share/${trackedUnitLink.data.id}/send-whatsapp`, {
    token: tokens.salesOne,
    method: 'POST',
    body: {},
  });
  assert.equal(partialDelivery.response.status, 200);
  assert.equal(partialDelivery.data.link_sent, true);
  assert.equal(
    partialDelivery.data.media.filter((m) => !m.sent).length,
    1,
    'a failed photo is reported without hiding successfully sent media',
  );
  assert.ok(
    (
      await fixturePool.query(
        `SELECT 1 FROM chat_messages WHERE chat_id=$1 AND delivery_status='failed' AND body LIKE '%Unsupported photo%'`,
        [shareChat.id],
      )
    ).rowCount,
  );
  await fixturePool.query(`UPDATE leads SET whatsapp_consent='opted_out' WHERE id=$1`, [
    fixtures.leads.salesOne,
  ]);
  assert.equal(
    (
      await api(`/api/share/${trackedUnitLink.data.id}/send-whatsapp`, {
        token: tokens.salesOne,
        method: 'POST',
        body: {},
      })
    ).response.status,
    409,
  );
  await fixturePool.query(`UPDATE leads SET whatsapp_consent='unknown' WHERE id=$1`, [
    fixtures.leads.salesOne,
  ]);
  await fixturePool.query(
    `UPDATE chats SET last_customer_at=now()-interval '25 hours' WHERE id=$1`,
    [shareChat.id],
  );
  assert.equal(
    (
      await api(`/api/share/${trackedUnitLink.data.id}/send-whatsapp`, {
        token: tokens.salesOne,
        method: 'POST',
        body: {},
      })
    ).response.status,
    409,
  );
  const sentBodies = (
    await fixturePool.query(
      `SELECT body FROM chat_messages WHERE chat_id=$1 AND sender='agent' ORDER BY created_at`,
      [shareChat.id],
    )
  ).rows.map((row) => row.body);
  assert.ok(
    sentBodies.some((body) => body.includes(`/s/${trackedUnitLink.data.token}`)),
    'tracked link is included in the sent chat message',
  );
  await fixturePool.query('DELETE FROM chats WHERE id=$1', [shareChat.id]);
  await fixturePool.query('DELETE FROM wa_numbers WHERE id=$1', [number.id]);
  const adminLinks = await api('/api/share', { token: tokens.admin });
  const trackedActivity = adminLinks.data.find((row) => row.id === trackedUnitLink.data.id);
  assert.equal(
    trackedActivity.lead_number,
    (await api(`/api/leads/${fixtures.leads.salesOne}`, { token: tokens.admin })).data.lead_number,
  );
  assert.equal(trackedActivity.views, 2);
  assert.equal(
    trackedActivity.recent_opens.length,
    2,
    'preview opens must be excluded from the activity list',
  );
  assert.equal(
    (
      await api(`/api/share/${trackedUnitLink.data.id}`, {
        token: tokens.salesOne,
        method: 'PATCH',
        body: { disabled: true },
      })
    ).response.status,
    403,
  );
  const tomorrowShare = new Date(Date.now() + 330 * 60_000 + 86400000).toISOString().slice(0, 10);
  assert.equal(
    (
      await api(`/api/share/${trackedUnitLink.data.id}`, {
        token: tokens.admin,
        method: 'PATCH',
        body: { expires_at: tomorrowShare },
      })
    ).response.status,
    200,
  );
  assert.equal(
    (
      await api(`/api/share/${trackedUnitLink.data.id}`, {
        token: tokens.admin,
        method: 'PATCH',
        body: { expires_at: '2020-01-01' },
      })
    ).response.status,
    400,
  );
  assert.equal(
    (
      await api(`/api/share/${trackedUnitLink.data.id}`, {
        token: tokens.admin,
        method: 'PATCH',
        body: { disabled: true },
      })
    ).response.status,
    200,
  );
  assert.equal((await api(`/p/${trackedUnitLink.data.token}`)).response.status, 404);
  assert.equal((await api(`/p/${trackedUnitLink.data.token}?preview=1`)).response.status, 404);
  assert.equal(
    (
      await api(`/p/${trackedUnitLink.data.token}/enquire`, {
        method: 'POST',
        body: { name: 'Blocked', phone: '919900000001' },
      })
    ).response.status,
    404,
  );
  assert.equal(
    (
      await api(`/api/share/${trackedUnitLink.data.id}/send-whatsapp`, {
        token: tokens.salesOne,
        method: 'POST',
        body: {},
      })
    ).response.status,
    409,
  );
  const freshUnitLink = await api('/api/share', {
    token: tokens.salesOne,
    method: 'POST',
    body: {
      project_id: fixtures.project.id,
      unit_id: fixtures.units['T-102'],
      lead_id: fixtures.leads.salesOne,
    },
  });
  assert.notEqual(
    freshUnitLink.data.token,
    trackedUnitLink.data.token,
    'sharing after disable must issue a fresh link',
  );
  await fixturePool.query(
    `UPDATE share_links SET expires_at=now()-interval '1 second' WHERE id=$1`,
    [trackedProjectLink.data.id],
  );
  assert.equal((await api(`/p/${trackedProjectLink.data.token}`)).response.status, 404);
  const freshProjectLink = await api('/api/share', {
    token: tokens.salesOne,
    method: 'POST',
    body: { project_id: fixtures.project.id, lead_id: fixtures.leads.salesOne },
  });
  assert.notEqual(
    freshProjectLink.data.token,
    trackedProjectLink.data.token,
    'expired links must not be reused',
  );

  const brokerProjectKit = await api('/api/share', {
    token: tokens.brokerOne,
    method: 'POST',
    body: { project_id: fixtures.project.id },
  });
  assert.equal(brokerProjectKit.response.status, 200);
  assert.match(
    brokerProjectKit.data.url,
    /\/s\/[a-f0-9-]+$/i,
    'broker share action must create a public customer-facing link',
  );
  const brokerShareList = await api('/api/share', { token: tokens.brokerOne });
  assert.ok(brokerShareList.data.some((link) => link.token === brokerProjectKit.data.token));
  assert.ok(
    brokerShareList.data.every((link) => link.created_by === fixtures.users.brokerOne.id),
    'brokers may only view their own shared links',
  );
  const publicPage = await api(`/p/${fixtures.share.token}`);
  assert.equal(publicPage.response.status, 200);
  const publicUnit = publicPage.data.units.find((x) => x.id === fixtures.units['T-102']);
  assert.equal(publicUnit.status, 'available');
  assert.equal(Object.hasOwn(publicUnit, 'price_override'), false);
  assert.equal(JSON.stringify(publicPage.data).includes('access_token'), false);

  const leadsBeforeBadEnquiries = Number(
    (await fixturePool.query('SELECT count(*) FROM leads WHERE org_id = $1', [fixtures.org.id]))
      .rows[0].count,
  );
  const invalidPublicEnquiry = await api(`/p/${fixtures.share.token}/enquire`, {
    method: 'POST',
    body: { name: 'Bad Phone Visitor', phone: 'abc123' },
  });
  assert.equal(invalidPublicEnquiry.response.status, 400);
  assert.equal(
    Number(
      (await fixturePool.query('SELECT count(*) FROM leads WHERE org_id = $1', [fixtures.org.id]))
        .rows[0].count,
    ),
    leadsBeforeBadEnquiries,
  );

  const orgSecret = (
    await fixturePool.query('SELECT bridge_secret FROM orgs WHERE id = $1', [fixtures.org.id])
  ).rows[0].bridge_secret;
  const badBridgePayload = await api(
    `/bridge/leadsathi/${fixtures.org.id}?secret=${encodeURIComponent(orgSecret)}`,
    {
      method: 'POST',
      body: { event: 'new_lead', lead: { phone: '123', lead_fields: { email: 'broken' } } },
    },
  );
  assert.equal(badBridgePayload.response.status, 400);
  assert.equal(
    Number(
      (await fixturePool.query('SELECT count(*) FROM leads WHERE org_id = $1', [fixtures.org.id]))
        .rows[0].count,
    ),
    leadsBeforeBadEnquiries,
  );

  const badBridgeVisit = await api(
    `/bridge/leadsathi/${fixtures.org.id}?secret=${encodeURIComponent(orgSecret)}`,
    {
      method: 'POST',
      body: {
        event: 'new_lead',
        lead: { phone: '919940000009', lead_fields: { visit: '2020-02-30T10:00:00Z' } },
      },
    },
  );
  assert.equal(badBridgeVisit.response.status, 400);
  assert.equal(
    Number(
      (await fixturePool.query('SELECT count(*) FROM leads WHERE org_id = $1', [fixtures.org.id]))
        .rows[0].count,
    ),
    leadsBeforeBadEnquiries,
  );
  const validBridgeLead = await api(
    `/bridge/leadsathi/${fixtures.org.id}?secret=${encodeURIComponent(orgSecret)}`,
    {
      method: 'POST',
      body: {
        event: 'new_lead',
        lead: {
          id: 'phase5-valid-lead',
          name: 'Bridge Valid Lead',
          phone: '919940000010',
          lead_fields: { email: 'bridge@example.test', config: '2 BHK' },
        },
      },
    },
  );
  assert.equal(validBridgeLead.response.status, 200);
  assert.ok(validBridgeLead.data.lead_id);

  // The rejected enquiry also counts toward the IP/token rate limit.
  for (let i = 0; i < 7; i += 1) {
    const enquiry = await api(`/p/${fixtures.share.token}/enquire`, {
      method: 'POST',
      body: { name: `Public Visitor ${i}`, phone: `9199300000${String(i).padStart(2, '0')}` },
    });
    assert.equal(enquiry.response.status, 200);
  }
  const limitedEnquiry = await api(`/p/${fixtures.share.token}/enquire`, {
    method: 'POST',
    body: { name: 'Rate Limited', phone: '919930000099' },
  });
  assert.equal(limitedEnquiry.response.status, 429);

  const invalidWebhook = await api('/webhooks/whatsapp', { method: 'POST', body: { entry: [] } });
  assert.equal(invalidWebhook.response.status, 401);

  // WhatsApp consent and send guards must work before any Meta API call is made.
  const consentLead = await api('/api/leads', {
    token: tokens.admin,
    method: 'POST',
    body: { name: 'WhatsApp Consent Lead', phone: '919950000001', whatsapp_consent: 'opted_in' },
  });
  assert.equal(consentLead.response.status, 200);
  assert.equal(consentLead.data.whatsapp_consent, 'opted_in');
  const optedOut = await api(`/api/leads/${consentLead.data.id}`, {
    token: tokens.admin,
    method: 'PATCH',
    body: { whatsapp_consent: 'opted_out' },
  });
  assert.equal(optedOut.response.status, 200);
  assert.equal(optedOut.data.whatsapp_consent, 'opted_out');

  const waNumber = (
    await fixturePool.query(
      `INSERT INTO wa_numbers (org_id, phone_number_id, display, access_token) VALUES ($1,'integration-phone','Test Number','unused-token') RETURNING id`,
      [fixtures.org.id],
    )
  ).rows[0];
  const chat = await api('/api/chats', {
    token: tokens.admin,
    method: 'POST',
    body: { lead_id: consentLead.data.id },
  });
  assert.equal(chat.response.status, 200);
  const optOutTemplate = await api(`/api/chats/${chat.data.id}/templates`, {
    token: tokens.admin,
    method: 'POST',
    body: { name: 'anything', language: 'en', parameters: [] },
  });
  assert.equal(optOutTemplate.response.status, 409);
  const optOutFreeText = await api(`/api/chats/${chat.data.id}/messages`, {
    token: tokens.admin,
    method: 'POST',
    body: { text: 'This must not be sent' },
  });
  assert.equal(optOutFreeText.response.status, 409);
  const noWabaTemplates = await api(`/api/whatsapp/templates?wa_number_id=${waNumber.id}`, {
    token: tokens.admin,
  });
  assert.equal(noWabaTemplates.response.status, 502);

  const trackedMessage = (
    await fixturePool.query(
      `INSERT INTO chat_messages (chat_id,sender,body,ext_id,delivery_status) VALUES ($1,'agent','Status fixture','wamid.integration-status','accepted') RETURNING id`,
      [chat.data.id],
    )
  ).rows[0];
  const deliveryEvent = {
    entry: [
      {
        changes: [
          { value: { statuses: [{ id: 'wamid.integration-status', status: 'delivered' }] } },
        ],
      },
    ],
  };
  const deliveryBody = JSON.stringify(deliveryEvent);
  const signature = `sha256=${createHmac('sha256', process.env.META_APP_SECRET).update(deliveryBody).digest('hex')}`;
  const deliveredWebhook = await api('/webhooks/whatsapp', {
    method: 'POST',
    body: deliveryEvent,
    headers: { 'x-hub-signature-256': signature },
  });
  assert.equal(deliveredWebhook.response.status, 200);
  let trackedStatus;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    trackedStatus = await fixturePool.query(
      'SELECT delivery_status FROM chat_messages WHERE id = $1',
      [trackedMessage.id],
    );
    if (trackedStatus.rows[0].delivery_status === 'delivered') break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(trackedStatus.rows[0].delivery_status, 'delivered');
});

test('one lead flows from intake through WhatsApp, a confirmed visit, reminders, and property media', async (t) => {
  if (!testDatabaseUrl) return t.skip('Set TEST_DATABASE_URL to run integration tests');
  const { org, users } = fixtures;
  const buyerPhone = '919990008888';
  const buyerEmail = 'workflow-buyer@example.test';
  const sender = 'workflow-phone';
  const projectName = 'Workflow Residences';
  const address = '10 Workflow Road, Jaipur';
  const map = 'https://maps.example.test/workflow';
  const hour = 3600_000;
  const slot = new Date(Math.ceil((Date.now() + 52 * hour) / 60_000) * 60_000);
  const day = new Intl.DateTimeFormat('en-CA', {
    dateStyle: 'short',
    timeZone: 'Asia/Kolkata',
  }).format(slot);
  const time = new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Kolkata',
  }).format(slot);
  const row = async (sql, params) => (await fixturePool.query(sql, params)).rows[0];
  const waitFor = async (query, description) => {
    for (let i = 0; i < 100; i += 1) {
      const result = await query();
      if (result) return result;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.fail('Timed out waiting for ' + description);
  };
  const webhook = async (value) => {
    const body = {
      entry: [{ changes: [{ value: { metadata: { phone_number_id: sender }, ...value } }] }],
    };
    const signature = createHmac('sha256', process.env.META_APP_SECRET)
      .update(JSON.stringify(body))
      .digest('hex');
    const result = await api('/webhooks/whatsapp', {
      method: 'POST',
      body,
      headers: { 'x-hub-signature-256': 'sha256=' + signature },
    });
    assert.equal(result.response.status, 200);
  };
  const inbound = (id, body) =>
    webhook({
      contacts: [{ wa_id: buyerPhone, profile: { name: 'Workflow Buyer' } }],
      messages: [{ id, from: buyerPhone, type: 'text', text: { body } }],
    });

  const project = await row(
    `INSERT INTO projects (org_id,name,location,map_url,sales_pool)
    VALUES ($1,$2,$3,$4,$5) RETURNING id`,
    [org.id, projectName, address, map, [users.salesOne.id]],
  );
  const type = async (bhk) =>
    row(
      `INSERT INTO unit_types (project_id,name,bhk,carpet_sqft,builtup_sqft,super_sqft)
    VALUES ($1,$2,$3,80,90,100) RETURNING id`,
      [project.id, bhk + ' BHK', bhk],
    );
  const twoBhk = await type(2);
  const threeBhk = await type(3);
  const imageUrl = 'https://assets.example.test/workflow/2bhk-living.jpg';
  const videoUrl = 'https://assets.example.test/workflow/2bhk-tour.mp4';
  const planUrl = 'https://assets.example.test/workflow/2bhk-plan.png';
  for (const [typeId, kind, url, title] of [
    [twoBhk.id, 'image', imageUrl, 'Workflow photo'],
    [twoBhk.id, 'video', videoUrl, 'Workflow video'],
    [twoBhk.id, 'floorplan', planUrl, 'Workflow floor plan'],
    [threeBhk.id, 'image', 'https://assets.example.test/workflow/wrong-bhk.jpg', 'Wrong BHK'],
  ]) {
    await fixturePool.query(
      `INSERT INTO media (org_id,project_id,unit_type_id,kind,url,title) VALUES ($1,$2,$3,$4,$5,$6)`,
      [org.id, project.id, typeId, kind, url, title],
    );
  }
  const unit = await row(
    "INSERT INTO units (project_id,unit_type_id,unit_no,floor) VALUES ($1,$2,'WF-1',1) RETURNING id",
    [project.id, twoBhk.id],
  );
  await fixturePool.query(
    `INSERT INTO wa_numbers (org_id,user_id,phone_number_id,waba_id,display,access_token)
    VALUES ($1,$2,$3,'workflow-waba','Workflow sender','mock-token')`,
    [org.id, users.salesOne.id, sender],
  );
  const { bridge_secret: secret } = await row('SELECT bridge_secret FROM orgs WHERE id=$1', [
    org.id,
  ]);
  const intake = await api(`/bridge/leadsathi/${org.id}?secret=${encodeURIComponent(secret)}`, {
    method: 'POST',
    body: {
      event: 'hot_lead',
      lead: {
        id: 'workflow-intake',
        name: 'Workflow Buyer',
        phone: buyerPhone,
        lead_fields: { email: buyerEmail, config: '2 BHK', project: projectName },
      },
    },
  });
  assert.equal(intake.response.status, 200, JSON.stringify(intake.data));
  const leadId = intake.data.lead_id;
  const { data: lead } = await api('/api/leads/' + leadId, { token: tokens.salesOne });
  assert.equal(lead.assigned_to, users.salesOne.id);
  assert.equal(lead.project_id, project.id);
  assert.equal(lead.source, 'leadsathi');
  assert.equal(
    (await api('/api/leads/' + leadId, { token: tokens.salesTwo })).response.status,
    404,
  );
  assert.equal(
    (
      await api('/api/leads/' + leadId, {
        token: tokens.salesOne,
        method: 'PATCH',
        body: { whatsapp_consent: 'opted_in' },
      })
    ).response.status,
    200,
  );

  await inbound('workflow-hello', 'Hi, I want to see Workflow Residences.');
  const chat = await waitFor(
    () =>
      row(
        `SELECT c.id FROM chats c JOIN chat_messages m ON m.chat_id=c.id
    WHERE c.lead_id=$1 AND m.ext_id='workflow-hello'`,
        [leadId],
      ),
    'the linked conversation',
  );
  assert.equal(
    (
      await api('/api/chats/' + chat.id, {
        token: tokens.salesOne,
        method: 'PATCH',
        body: { ai_enabled: false },
      })
    ).response.status,
    204,
  );
  const proposal = await api('/api/chats/' + chat.id + '/messages', {
    token: tokens.salesOne,
    method: 'POST',
    body: { text: `Can you visit on ${day} at ${time}?` },
  });
  assert.equal(proposal.response.status, 200, JSON.stringify(proposal.data));
  await inbound('workflow-yes', 'Yes, that works for me.');
  const visit = await waitFor(
    () => row('SELECT * FROM site_visits WHERE lead_id=$1', [leadId]),
    'booked visit',
  );
  assert.equal(visit.scheduled_at.toISOString(), slot.toISOString());
  assert.equal(visit.chat_id, chat.id);
  assert.equal(visit.agent_id, users.salesOne.id);
  const confirmation = await waitFor(
    () =>
      row(
        `SELECT body FROM chat_messages WHERE chat_id=$1 AND sender='agent'
    AND delivery_status='accepted' AND body LIKE '%site visit is confirmed%'`,
        [chat.id],
      ),
    'WhatsApp confirmation',
  );
  const formattedSlot = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    dateStyle: 'long',
    timeStyle: 'short',
  }).format(slot);
  for (const part of [formattedSlot, 'IST', address, map])
    assert.ok(confirmation.body.includes(part), confirmation.body);
  const { data: bookedLead } = await api('/api/leads/' + leadId, { token: tokens.salesOne });
  assert.equal(bookedLead.stage, 'visit_scheduled');
  assert.ok(bookedLead.visits.some((item) => item.id === visit.id));
  await inbound('workflow-yes', 'Yes, that works for me.');
  assert.equal(
    (await row('SELECT count(*)::int AS total FROM site_visits WHERE lead_id=$1', [leadId])).total,
    1,
  );

  // A linked buyer account is needed to exercise the portal notification path.
  await fixturePool.query(
    `INSERT INTO bookings (org_id,unit_id,lead_id,customer_id,sold_by,deal_value) VALUES ($1,$2,$3,$4,$5,10000)`,
    [org.id, unit.id, leadId, users.customerOne.id, users.salesOne.id],
  );
  await fixturePool.query(
    "UPDATE chats SET last_customer_at=now() - interval '2 days' WHERE id=$1",
    [chat.id],
  );
  const reminderCalls = [];
  const restore = installWorkflowProviders((event) => reminderCalls.push(event));
  try {
    const { siteVisitReminders } = await import('../src/services/jobs.js');
    await siteVisitReminders(slot.getTime() - 48 * hour - 1000);
    assert.equal(reminderCalls.length, 0);
    for (const hours of [48, 24]) {
      await siteVisitReminders(slot.getTime() - hours * hour);
      await siteVisitReminders(slot.getTime() - hours * hour + 30_000);
    }
  } finally {
    restore();
  }
  assert.equal(reminderCalls.length, 2);
  for (const { payload, sender: senderUsed } of reminderCalls) {
    assert.equal(senderUsed, sender);
    assert.equal(payload.to, buyerPhone);
    assert.equal(payload.template.name, 'integration_visit_reminder');
    assert.deepEqual(
      payload.template.components[0].parameters.slice(-2).map((param) => param.text),
      [address, map],
    );
  }
  const deliveries = (
    await fixturePool.query(
      'SELECT * FROM visit_reminder_deliveries WHERE visit_id=$1 ORDER BY hours_before DESC',
      [visit.id],
    )
  ).rows;
  assert.deepEqual(
    deliveries.map((item) => [item.hours_before, item.status]),
    [
      [48, 'accepted'],
      [24, 'accepted'],
    ],
  );
  await webhook({
    statuses: [
      { id: deliveries[0].external_id, status: 'delivered' },
      {
        id: deliveries[1].external_id,
        status: 'failed',
        errors: [{ code: 131026, title: 'Fixture delivery failed' }],
      },
    ],
  });
  await waitFor(
    () =>
      row(
        "SELECT id FROM visit_reminder_deliveries WHERE id=$1 AND status='failed' AND error LIKE '%Fixture delivery failed%'",
        [deliveries[1].id],
      ),
    'recorded failure',
  );
  assert.equal(
    (await row('SELECT status FROM visit_reminder_deliveries WHERE id=$1', [deliveries[0].id]))
      .status,
    'delivered',
  );
  for (const [user, link] of [
    [users.salesOne, '/visits'],
    [users.customerOne, '/portal'],
  ]) {
    const count = await row(
      "SELECT count(*)::int AS total FROM notifications WHERE user_id=$1 AND link=$2 AND body LIKE '%eminder%' AND body LIKE '%Workflow Residences%'",
      [user.id, link],
    );
    assert.equal(count.total, 2);
  }

  await fixturePool.query(
    `UPDATE users SET profile=profile || '{"ai_twin":{"mode":"always"}}' WHERE id=$1`,
    [users.salesOne.id],
  );
  assert.equal(
    (
      await api('/api/chats/' + chat.id, {
        token: tokens.salesOne,
        method: 'PATCH',
        body: { ai_enabled: true },
      })
    ).response.status,
    204,
  );
  await inbound(
    'workflow-media',
    'Send Workflow Residences 2 BHK photos, video and floor plan by WhatsApp and email.',
  );
  await waitFor(
    () =>
      row(
        `SELECT id FROM chat_messages WHERE chat_id=$1 AND sender='system' AND body LIKE 'Property media email accepted%'`,
        [chat.id],
      ),
    'email and chat media dispatch',
  );
  const providerEvents = serverOutput
    .split(/\r?\n/)
    .filter((line) => line.startsWith('WORKFLOW_PROVIDER '))
    .map((line) => JSON.parse(line.slice('WORKFLOW_PROVIDER '.length)));
  const media = providerEvents.filter(
    ({ channel, payload }) =>
      channel === 'whatsapp' &&
      payload.to === buyerPhone &&
      ['image', 'video'].includes(payload.type),
  );
  assert.deepEqual(
    media.map(({ payload }) => payload[payload.type].link),
    [imageUrl, planUrl, videoUrl],
  );
  const mail = providerEvents.filter(
    ({ channel, payload }) => channel === 'email' && payload.to === buyerEmail,
  );
  assert.equal(mail.length, 1);
  assert.match(mail[0].payload.subject, /Workflow Residences.*2 BHK/);
  for (const url of [imageUrl, planUrl, videoUrl]) assert.ok(mail[0].payload.text.includes(url));
  assert.ok(!mail[0].payload.text.includes('wrong-bhk'));
  assert.equal(
    (
      await row('SELECT count(*)::int AS total FROM leads WHERE org_id=$1 AND phone=$2', [
        org.id,
        buyerPhone,
      ])
    ).total,
    1,
  );
});

test('admin creates, edits and deactivates a home owner with the original Lead Number', async () => {
  const typeId = (
    await fixturePool.query('SELECT id FROM unit_types WHERE project_id = $1 LIMIT 1', [
      fixtures.project.id,
    ])
  ).rows[0].id;
  const unit = (
    await fixturePool.query(
      `INSERT INTO units (project_id,unit_type_id,unit_no,floor)
    VALUES ($1,$2,'HO-101',1) RETURNING id`,
      [fixtures.project.id, typeId],
    )
  ).rows[0].id;
  const lead = await api('/api/leads', {
    token: tokens.admin,
    method: 'POST',
    body: {
      name: 'Home Owner One',
      phone: '919955550001',
      email: 'homeowner-one@example.test',
      project_id: fixtures.project.id,
    },
  });
  assert.equal(lead.response.status, 200);
  await api(`/api/leads/${lead.data.id}/events`, {
    token: tokens.admin,
    method: 'POST',
    body: { kind: 'call', body: 'Asked about handover' },
  });
  const ownerBody = {
    name: 'Home Owner One',
    phone: '919955550001',
    email: 'homeowner-one@example.test',
    project_id: fixtures.project.id,
    unit_id: unit,
    possession_date: '2025-01-15',
    lead_number: lead.data.lead_number,
  };
  const salesBeforeImport = await api('/api/dashboard?from=2025-01-01&to=2025-01-31', {
    token: tokens.admin,
  });
  assert.equal(
    (await api('/api/homeowners', { token: tokens.salesOne, method: 'POST', body: ownerBody }))
      .response.status,
    403,
  );
  const created = await api('/api/homeowners', {
    token: tokens.admin,
    method: 'POST',
    body: ownerBody,
  });
  assert.equal(created.response.status, 201, JSON.stringify(created.data));
  assert.equal(created.data.lead_number, lead.data.lead_number);
  assert.ok(created.data.temp_password);
  const booking = (
    await fixturePool.query('SELECT * FROM bookings WHERE id = $1', [created.data.booking_id])
  ).rows[0];
  assert.equal(booking.lead_id, lead.data.id);
  assert.equal(booking.customer_id, created.data.id);
  assert.equal(booking.booking_origin, 'home_owner');
  assert.equal(Number(booking.deal_value), 0);
  assert.equal(booking.status, 'possession');
  const salesAfterImport = await api('/api/dashboard?from=2025-01-01&to=2025-01-31', {
    token: tokens.admin,
  });
  assert.deepEqual(
    salesAfterImport.data.sales,
    salesBeforeImport.data.sales,
    'imported ownership must not count as a sale',
  );
  assert.equal(
    (await fixturePool.query('SELECT status FROM units WHERE id = $1', [unit])).rows[0].status,
    'sold',
  );
  const owners = await api('/api/team?role=customer', { token: tokens.admin });
  const listed = owners.data.find((user) => user.id === created.data.id);
  assert.equal(listed.properties[0].lead_number, lead.data.lead_number);
  assert.equal(listed.properties[0].unit_no, 'HO-101');
  const ownerLogin = await api('/auth/login', {
    method: 'POST',
    body: { email: ownerBody.email, password: created.data.temp_password },
  });
  assert.equal(ownerLogin.response.status, 200, JSON.stringify(ownerLogin.data));
  const portal = await api('/api/portal', { token: ownerLogin.data.token });
  assert.equal(
    portal.data.bookings.find((row) => row.id === booking.id).lead_number,
    lead.data.lead_number,
  );
  assert.equal(portal.data.bookings.find((row) => row.id === booking.id).lead_history, undefined);
  assert.ok(
    (
      await api(`/api/bookings/${booking.id}`, { token: tokens.admin })
    ).data.lead_history.events.some((event) => event.body === 'Asked about handover'),
  );
  assert.equal(
    (
      await api('/api/homeowners', {
        token: tokens.admin,
        method: 'POST',
        body: { ...ownerBody, email: 'different-owner@example.test' },
      })
    ).response.status,
    409,
  );
  assert.equal(
    (
      await api(`/api/homeowners/${created.data.id}`, {
        token: tokens.salesOne,
        method: 'PATCH',
        body: { name: 'Wrong edit' },
      })
    ).response.status,
    403,
  );
  const edited = await api(`/api/homeowners/${created.data.id}`, {
    token: tokens.admin,
    method: 'PATCH',
    body: {
      name: 'Home Owner Updated',
      phone: '919955550002',
      email: 'homeowner-updated@example.test',
      booking_id: booking.id,
      possession_date: '2025-02-01',
    },
  });
  assert.equal(edited.response.status, 200, JSON.stringify(edited.data));
  assert.equal(edited.data.name, 'Home Owner Updated');
  assert.equal(
    (
      await fixturePool.query('SELECT possession_date::text FROM bookings WHERE id = $1', [
        booking.id,
      ])
    ).rows[0].possession_date,
    '2025-02-01',
  );
  const correctedUnit = (
    await fixturePool.query(
      `INSERT INTO units (project_id,unit_type_id,unit_no,floor)
    VALUES ($1,$2,'HO-101A',1) RETURNING id`,
      [fixtures.project.id, typeId],
    )
  ).rows[0].id;
  const corrected = await api(`/api/homeowners/${created.data.id}`, {
    token: tokens.admin,
    method: 'PATCH',
    body: {
      booking_id: booking.id,
      project_id: fixtures.project.id,
      unit_id: correctedUnit,
      possession_date: '2025-02-01',
    },
  });
  assert.equal(corrected.response.status, 200, JSON.stringify(corrected.data));
  assert.equal(
    (await fixturePool.query('SELECT unit_id FROM bookings WHERE id = $1', [booking.id])).rows[0]
      .unit_id,
    correctedUnit,
  );
  assert.equal(
    (await fixturePool.query('SELECT status FROM units WHERE id = $1', [unit])).rows[0].status,
    'available',
  );
  assert.equal(
    (
      await fixturePool.query('SELECT unit_id, lead_number FROM leads WHERE id = $1', [
        lead.data.id,
      ])
    ).rows[0].unit_id,
    correctedUnit,
  );
  assert.equal(
    (
      await api(`/api/team/${created.data.id}`, {
        token: tokens.admin,
        method: 'PATCH',
        body: { active: false },
      })
    ).response.status,
    200,
  );
  assert.equal((await api('/api/portal', { token: ownerLogin.data.token })).response.status, 401);
  assert.equal(
    (await fixturePool.query('SELECT active FROM users WHERE id = $1', [created.data.id])).rows[0]
      .active,
    false,
  );

  const secondUnit = (
    await fixturePool.query(
      `INSERT INTO units (project_id,unit_type_id,unit_no,floor,status)
    VALUES ($1,$2,'HO-102',1,'booked') RETURNING id`,
      [fixtures.project.id, typeId],
    )
  ).rows[0].id;
  const secondLead = (
    await fixturePool.query(
      `INSERT INTO leads (org_id,project_id,name,phone,stage)
    VALUES ($1,$2,'Booked Buyer','919955550003','booked') RETURNING id,lead_number`,
      [fixtures.org.id, fixtures.project.id],
    )
  ).rows[0];
  const existingBooking = (
    await fixturePool.query(
      `INSERT INTO bookings (org_id,unit_id,lead_id,deal_value,status)
    VALUES ($1,$2,$3,500000,'booked') RETURNING id`,
      [fixtures.org.id, secondUnit, secondLead.id],
    )
  ).rows[0].id;
  const linkedExisting = await api('/api/homeowners', {
    token: tokens.admin,
    method: 'POST',
    body: {
      name: 'Booked Buyer',
      phone: '919955550003',
      email: 'booked-buyer@example.test',
      project_id: fixtures.project.id,
      unit_id: secondUnit,
      possession_date: '2027-01-15',
      lead_number: secondLead.lead_number,
    },
  });
  assert.equal(linkedExisting.response.status, 201, JSON.stringify(linkedExisting.data));
  assert.equal(linkedExisting.data.booking_id, existingBooking);
  const preservedBooking = (
    await fixturePool.query(
      'SELECT customer_id, lead_id, deal_value, booking_origin FROM bookings WHERE id = $1',
      [existingBooking],
    )
  ).rows[0];
  assert.equal(preservedBooking.customer_id, linkedExisting.data.id);
  assert.equal(preservedBooking.lead_id, secondLead.id);
  assert.equal(Number(preservedBooking.deal_value), 500000);
  assert.equal(preservedBooking.booking_origin, 'sale');
  const illegalMove = await api(`/api/homeowners/${linkedExisting.data.id}`, {
    token: tokens.admin,
    method: 'PATCH',
    body: {
      booking_id: existingBooking,
      project_id: fixtures.project.id,
      unit_id: unit,
      possession_date: '2027-01-15',
    },
  });
  assert.equal(
    illegalMove.response.status,
    409,
    'recorded sales cannot be reassigned by editing a home owner',
  );
  assert.equal(
    (await fixturePool.query('SELECT unit_id FROM bookings WHERE id = $1', [existingBooking]))
      .rows[0].unit_id,
    secondUnit,
  );

  const thirdUnit = (
    await fixturePool.query(
      `INSERT INTO units (project_id,unit_type_id,unit_no,floor)
    VALUES ($1,$2,'HO-103',1) RETURNING id`,
      [fixtures.project.id, typeId],
    )
  ).rows[0].id;
  const withoutLead = await api('/api/homeowners', {
    token: tokens.admin,
    method: 'POST',
    body: {
      name: 'New Buyer',
      phone: '919955550004',
      email: 'new-buyer@example.test',
      project_id: fixtures.project.id,
      unit_id: thirdUnit,
      possession_date: '2027-02-01',
    },
  });
  assert.equal(withoutLead.response.status, 201, JSON.stringify(withoutLead.data));
  assert.match(withoutLead.data.lead_number, /^NIV-L-\d{6,}$/);
  assert.notEqual(withoutLead.data.lead_number, secondLead.lead_number);
});

test('HR reuses Team staff and records attendance, salary cost and immutable appraisals', async () => {
  const team = await api('/api/teams', {
    token: tokens.admin,
    method: 'POST',
    body: { role: 'staff', name: 'Office and Accounts' },
  });
  assert.equal(team.response.status, 201, JSON.stringify(team.data));
  const member = await api('/api/team', {
    token: tokens.admin,
    method: 'POST',
    body: {
      role: 'staff',
      team_id: team.data.id,
      name: 'Accounts Person',
      email: 'accounts-hr@example.test',
      phone: '919966660001',
      profile: { department: 'Accounts', salary: 30000 },
    },
  });
  assert.equal(member.response.status, 200, JSON.stringify(member.data));
  const id = member.data.id;
  const staffLogin = await api('/auth/login', {
    method: 'POST',
    headers: { 'x-forwarded-for': '198.51.100.41' },
    body: { email: 'accounts-hr@example.test', password: member.data.temp_password },
  });
  assert.equal(staffLogin.response.status, 200, JSON.stringify(staffLogin.data));
  assert.equal(staffLogin.data.user.role, 'staff');
  assert.equal((await api('/api/hr', { token: staffLogin.data.token })).response.status, 403);
  const teamRow = (await api('/api/team?role=staff', { token: tokens.admin })).data.find(
    (row) => row.id === id,
  );
  assert.equal(teamRow.profile.department, 'Accounts');
  const before = await api('/api/hr', { token: tokens.admin });
  assert.equal(before.response.status, 200, JSON.stringify(before.data));
  assert.equal(Number(before.data.staff.find((row) => row.id === id).salary), 30000);
  assert.ok(before.data.summary.monthly_salary >= 30000);
  assert.equal((await api('/api/hr', { token: tokens.salesOne })).response.status, 403);
  assert.equal(
    (await api('/api/hr/appraisals/' + id, { token: tokens.salesOne })).response.status,
    403,
  );

  const edit = await api('/api/hr/staff/' + id, {
    token: tokens.admin,
    method: 'PATCH',
    body: {
      joining_date: '2025-01-01',
      department: 'Finance',
    },
  });
  assert.equal(edit.response.status, 200, JSON.stringify(edit.data));
  assert.equal(edit.data.department, 'Finance');
  assert.equal(
    (
      await api('/api/hr/staff/' + id, {
        token: tokens.salesOne,
        method: 'PATCH',
        body: { active: false },
      })
    ).response.status,
    403,
  );
  const day = '2025-03-03';
  assert.equal(
    (
      await api(`/api/hr/attendance/${id}/${day}`, {
        token: tokens.admin,
        method: 'PUT',
        body: { status: 'present' },
      })
    ).response.status,
    200,
  );
  assert.equal(
    (
      await api(`/api/hr/attendance/${id}/${day}`, {
        token: tokens.admin,
        method: 'PUT',
        body: { status: 'half_day' },
      })
    ).response.status,
    200,
  );
  const attendance = await api('/api/hr/attendance?month=2025-03&user_id=' + id, {
    token: tokens.admin,
  });
  assert.equal(attendance.data.length, 1);
  assert.equal(attendance.data[0].status, 'half_day');
  assert.equal(
    (
      await api(`/api/hr/attendance/${id}/${day}`, {
        token: tokens.admin,
        method: 'PUT',
        body: { status: 'absent' },
      })
    ).response.status,
    200,
  );
  assert.equal(
    (
      await api(`/api/hr/attendance/${id}/${day}`, {
        token: tokens.admin,
        method: 'PUT',
        body: { status: 'leave' },
      })
    ).response.status,
    200,
  );
  const markedToday = await api(`/api/hr/attendance/${id}/${before.data.today}`, {
    token: tokens.admin,
    method: 'PUT',
    body: { status: 'present' },
  });
  assert.equal(markedToday.response.status, 200, JSON.stringify(markedToday.data));
  assert.equal(
    (await api('/api/hr', { token: tokens.admin })).data.summary.present_today,
    before.data.summary.present_today + 1,
  );
  assert.equal(
    (
      await api(`/api/hr/attendance/${id}/2099-01-01`, {
        token: tokens.admin,
        method: 'PUT',
        body: { status: 'present' },
      })
    ).response.status,
    400,
  );
  assert.equal(
    (
      await api(`/api/hr/attendance/${id}/2099-01-01`, {
        token: tokens.admin,
        method: 'PUT',
        body: { status: 'leave' },
      })
    ).response.status,
    200,
  );
  assert.equal(
    (
      await api(`/api/hr/attendance/${id}/${day}`, {
        token: tokens.salesOne,
        method: 'PUT',
        body: { status: 'absent' },
      })
    ).response.status,
    403,
  );
  assert.equal(
    (
      await api(`/api/hr/attendance/${id}/2024-01-01`, {
        token: tokens.admin,
        method: 'PUT',
        body: { status: 'present' },
      })
    ).response.status,
    400,
  );
  assert.equal(
    (
      await api('/api/hr/appraisals/' + id, {
        token: tokens.admin,
        method: 'POST',
        body: {
          appraisal_date: '2099-01-01',
          new_salary: 36000,
        },
      })
    ).response.status,
    400,
  );

  const appraisal = await api('/api/hr/appraisals/' + id, {
    token: tokens.admin,
    method: 'POST',
    body: {
      appraisal_date: '2025-04-01',
      new_salary: 36000,
    },
  });
  assert.equal(appraisal.response.status, 201, JSON.stringify(appraisal.data));
  assert.equal(Number(appraisal.data.old_salary), 30000);
  assert.equal(Number(appraisal.data.increase_amount), 6000);
  assert.equal(Number(appraisal.data.increase_percent), 20);
  const history = await api('/api/hr/appraisals/' + id, { token: tokens.admin });
  assert.equal(history.data.length, 1);
  assert.equal(
    (await api('/api/team/' + id + '/history', { token: tokens.admin })).data[0].field,
    'salary',
  );
  const after = await api('/api/hr', { token: tokens.admin });
  assert.equal(Number(after.data.staff.find((row) => row.id === id).salary), 36000);
  assert.equal(after.data.summary.monthly_salary - before.data.summary.monthly_salary, 6000);
  await assert.rejects(
    fixturePool.query('DELETE FROM hr_appraisals WHERE id = $1', [appraisal.data.id]),
    /read-only/i,
  );

  const teamSalaryChange = await api('/api/team/' + id, {
    token: tokens.admin,
    method: 'PATCH',
    body: { profile: { salary: 39000 } },
  });
  assert.equal(teamSalaryChange.response.status, 200, JSON.stringify(teamSalaryChange.data));
  assert.equal((await api('/api/hr/appraisals/' + id, { token: tokens.admin })).data.length, 2);
  assert.equal(
    (
      await api('/api/hr/appraisals/' + id, {
        token: tokens.admin,
        method: 'POST',
        body: {
          appraisal_date: '2025-05-01',
          new_salary: 41000,
        },
      })
    ).response.status,
    409,
  );
  const afterTeamChange = await api('/api/hr', { token: tokens.admin });
  assert.equal(Number(afterTeamChange.data.staff.find((row) => row.id === id).salary), 39000);

  const left = await api('/api/hr/staff/' + id, {
    token: tokens.admin,
    method: 'PATCH',
    body: { active: false },
  });
  assert.equal(left.response.status, 200);
  const summaryAfterLeave = await api('/api/hr', { token: tokens.admin });
  assert.equal(summaryAfterLeave.data.staff.find((row) => row.id === id).active, false);
  assert.equal(
    summaryAfterLeave.data.summary.monthly_salary,
    afterTeamChange.data.summary.monthly_salary - 39000,
  );
  assert.equal(
    (
      await api(`/api/hr/attendance/${id}/${before.data.today}`, {
        token: tokens.admin,
        method: 'PUT',
        body: { status: 'present' },
      })
    ).response.status,
    409,
  );
});

test('staff leave requests need admin approval and payroll calculates net pay', async () => {
  const day = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  const tomorrow = new Date(Date.now() + 330 * 60_000 + 86400000).toISOString().slice(0, 10);
  const later = new Date(Date.now() + 330 * 60_000 + 2 * 86400000).toISOString().slice(0, 10);
  const request = await api('/api/hr/leave-requests', {
    token: tokens.salesOne,
    method: 'POST',
    body: {
      start_day: day,
      end_day: tomorrow,
      leave_type: 'annual',
      reason: 'Family event',
    },
  });
  assert.equal(request.response.status, 201, JSON.stringify(request.data));
  assert.equal(
    (await api('/api/hr/leave-requests/mine', { token: tokens.salesOne })).data[0].id,
    request.data.id,
  );
  assert.equal(
    (await api('/api/hr/leave-requests/mine', { token: tokens.customerOne })).response.status,
    403,
  );
  assert.equal(
    (await api('/api/hr/leave-requests', { token: tokens.salesOne })).response.status,
    403,
  );
  assert.ok(
    (await api('/api/hr/leave-requests', { token: tokens.admin })).data.some(
      (row) => row.id === request.data.id,
    ),
  );
  const adminRequest = await api('/api/hr/leave-requests', {
    token: tokens.admin,
    method: 'POST',
    body: {
      start_day: day,
      end_day: tomorrow,
      leave_type: 'annual',
      reason: 'Admin own leave',
    },
  });
  assert.equal(adminRequest.response.status, 201);
  assert.equal(
    (
      await api(`/api/hr/leave-requests/${adminRequest.data.id}/cancel`, {
        token: tokens.admin,
        method: 'POST',
        body: {},
      })
    ).response.status,
    200,
  );
  assert.equal(
    (
      await api('/api/hr/leave-requests', {
        token: tokens.salesOne,
        method: 'POST',
        body: {
          start_day: tomorrow,
          end_day: later,
          leave_type: 'annual',
          reason: 'Overlap',
        },
      })
    ).response.status,
    409,
  );
  assert.equal(
    (
      await api(`/api/hr/leave-requests/${request.data.id}/decision`, {
        token: tokens.salesOne,
        method: 'POST',
        body: { decision: 'approved' },
      })
    ).response.status,
    403,
  );
  const approved = await api(`/api/hr/leave-requests/${request.data.id}/decision`, {
    token: tokens.admin,
    method: 'POST',
    body: { decision: 'approved' },
  });
  assert.equal(approved.response.status, 200, JSON.stringify(approved.data));
  assert.equal(approved.data.status, 'approved');
  assert.equal(
    (
      await api(`/api/hr/leave-requests/${request.data.id}/decision`, {
        token: tokens.admin,
        method: 'POST',
        body: { decision: 'approved' },
      })
    ).response.status,
    409,
  );
  const marked = await api(
    `/api/hr/attendance?month=${day.slice(0, 7)}&user_id=${fixtures.users.salesOne.id}`,
    { token: tokens.admin },
  );
  assert.ok(marked.data.some((row) => row.day === day && row.status === 'leave'));
  assert.equal(
    (
      await api(`/api/hr/attendance/${fixtures.users.salesOne.id}/${day}`, {
        token: tokens.admin,
        method: 'PUT',
        body: { status: 'present' },
      })
    ).response.status,
    409,
  );
  const rejectedRequest = await api('/api/hr/leave-requests', {
    token: tokens.salesOne,
    method: 'POST',
    body: {
      start_day: later,
      end_day: later,
      leave_type: 'sick',
      reason: 'Checkup',
    },
  });
  assert.equal(rejectedRequest.response.status, 201);
  assert.equal(
    (
      await api(`/api/hr/leave-requests/${rejectedRequest.data.id}/decision`, {
        token: tokens.admin,
        method: 'POST',
        body: { decision: 'rejected' },
      })
    ).response.status,
    400,
  );
  assert.equal(
    (
      await api(`/api/hr/leave-requests/${rejectedRequest.data.id}/decision`, {
        token: tokens.admin,
        method: 'POST',
        body: { decision: 'rejected', note: 'Insufficient cover' },
      })
    ).response.status,
    200,
  );
  const payroll = await api(`/api/hr/payroll?month=${day.slice(0, 7)}`, { token: tokens.admin });
  assert.equal(payroll.response.status, 200, JSON.stringify(payroll.data));
  assert.equal(payroll.data.salary_basis, 'current_at_export');
  const employee = payroll.data.rows.find((row) => row.id === fixtures.users.salesOne.id);
  assert.ok(employee);
  assert.ok(employee.leave_days >= 1);
  assert.equal(
    Number(employee.current_monthly_salary),
    Number(
      (
        await fixturePool.query("SELECT profile->>'salary' AS salary FROM users WHERE id=$1", [
          employee.id,
        ])
      ).rows[0].salary || 0,
    ),
  );
  assert.equal(
    (await api(`/api/hr/payroll?month=${day.slice(0, 7)}`, { token: tokens.salesOne })).response
      .status,
    403,
  );
  const payrollMonth = day.slice(0, 7);
  const deductionPath = `/api/hr/payroll/${payrollMonth}/${employee.id}/deductions`;
  const deductionInput = {
    pf: 1200,
    esi: 0,
    professional_tax: 200,
    tds: 300,
    other: 50,
    note: 'Staff advance recovery',
  };
  assert.equal(
    (await api(deductionPath, { token: tokens.salesOne, method: 'POST', body: deductionInput }))
      .response.status,
    403,
  );
  assert.equal(
    (
      await api(deductionPath, {
        token: tokens.admin,
        method: 'POST',
        body: { ...deductionInput, note: '' },
      })
    ).response.status,
    400,
  );
  assert.equal(
    (
      await api(deductionPath, {
        token: tokens.admin,
        method: 'POST',
        body: { ...deductionInput, pf: -1 },
      })
    ).response.status,
    400,
  );
  const savedDeductions = await api(deductionPath, {
    token: tokens.admin,
    method: 'POST',
    body: deductionInput,
  });
  assert.equal(savedDeductions.response.status, 201, JSON.stringify(savedDeductions.data));
  const calculated = (
    await api(`/api/hr/payroll?month=${payrollMonth}`, { token: tokens.admin })
  ).data.rows.find((row) => row.id === employee.id);
  assert.equal(Number(calculated.manual_deductions), 1750);
  assert.equal(Number(calculated.net_pay), Number(calculated.gross_pay) - 1750);
  assert.equal(Number(calculated.total_deductions), Number(calculated.attendance_deduction) + 1750);
  assert.equal(calculated.deduction_revision_id, savedDeductions.data.id);
  assert.equal((await api(deductionPath, { token: tokens.salesOne })).response.status, 403);
  const correction = await api(deductionPath, {
    token: tokens.admin,
    method: 'POST',
    body: { ...deductionInput, pf: 1000 },
  });
  assert.equal(correction.response.status, 201);
  const revisions = (await api(deductionPath, { token: tokens.admin })).data;
  assert.equal(revisions.length, 2);
  assert.equal(Number(revisions[0].pf), 1000);
  assert.equal(Number(revisions[1].pf), 1200);
  assert.equal(
    (
      await api(deductionPath, {
        token: tokens.admin,
        method: 'POST',
        body: { ...deductionInput, pf: 0.29 },
      })
    ).response.status,
    201,
  );
  assert.equal(
    (
      await api(deductionPath, {
        token: tokens.admin,
        method: 'POST',
        body: { ...deductionInput, pf: 0.291 },
      })
    ).response.status,
    400,
  );
  await assert.rejects(
    fixturePool.query('DELETE FROM hr_payroll_deductions WHERE id=$1', [savedDeductions.data.id]),
    /read-only/i,
  );
});

test('HR migration backfills older salary history and is safe to rerun', async () => {
  const user = (
    await fixturePool.query(`SELECT id,org_id FROM users WHERE email='accounts-hr@example.test'`)
  ).rows[0];
  assert.ok(user);
  const oldChange = (
    await fixturePool.query(
      `INSERT INTO team_member_history
    (org_id,user_id,field,old_value,new_value,changed_by,changed_by_name,changed_at)
    VALUES ($1,$2,'salary','25000'::jsonb,'30000'::jsonb,$3,'Migration test','2024-01-15T12:00:00Z') RETURNING id`,
      [user.org_id, user.id, fixtures.users.admin.id],
    )
  ).rows[0];
  await fixturePool.query(
    `DELETE FROM data_migration_markers WHERE key='hr_salary_history_backfill_v1'`,
  );
  const { runMigrations } = await import('../db/migrations.js');
  await runMigrations(fixturePool);
  const migrated = (
    await fixturePool.query(
      `SELECT old_salary,new_salary,appraisal_date::text AS day
    FROM hr_appraisals WHERE user_id=$1 AND created_at='2024-01-15T12:00:00Z'`,
      [user.id],
    )
  ).rows;
  assert.deepEqual(
    migrated.map((row) => [Number(row.old_salary), Number(row.new_salary), row.day]),
    [[25000, 30000, '2024-01-15']],
  );
  assert.ok(oldChange.id);
  await runMigrations(fixturePool);
  assert.equal(
    (
      await fixturePool.query(
        `SELECT count(*)::int AS n FROM hr_appraisals WHERE user_id=$1 AND created_at='2024-01-15T12:00:00Z'`,
        [user.id],
      )
    ).rows[0].n,
    1,
  );
});

test('finance upgrade preserves legacy closure waivers and restores immutable history', async (t) => {
  const upgradeSchema = `nivaas_upgrade_${process.pid}_${randomBytes(4).toString('hex')}`;
  await controlPool.query(`CREATE SCHEMA "${upgradeSchema}"`);
  const upgradeUrl = new URL(testDatabaseUrl);
  // pgcrypto was installed by the main fixture schema in this disposable database.
  upgradeUrl.searchParams.set('options', `-c search_path=${upgradeSchema},${schema},public`);
  const db = new pg.Client({ connectionString: upgradeUrl.toString() });
  await db.connect();
  t.after(async () => {
    await db.end();
    await controlPool.query(`DROP SCHEMA "${upgradeSchema}" CASCADE`);
  });

  // The base schema still defines the old one-closure-per-loan layout.
  await db.query(await readFile(new URL('../db/schema.sql', import.meta.url), 'utf8'));
  await db.query('DROP TABLE finance_receipt_reversals');
  const org = (await db.query(`INSERT INTO orgs (name) VALUES ('Upgrade Fixture') RETURNING id`))
    .rows[0];
  const buyer = (
    await db.query(
      `INSERT INTO users (org_id,role,name,email,password_hash)
      VALUES ($1,'customer','Legacy Buyer','legacy@example.test','hash') RETURNING id`,
      [org.id],
    )
  ).rows[0];
  const project = (
    await db.query(`INSERT INTO projects (org_id,name) VALUES ($1,'Legacy Project') RETURNING id`, [
      org.id,
    ])
  ).rows[0];
  const unit = (
    await db.query(
      `INSERT INTO units (project_id,unit_no,floor)
      VALUES ($1,'L-101',1) RETURNING id`,
      [project.id],
    )
  ).rows[0];
  const lead = (
    await db.query(`INSERT INTO leads (org_id,name) VALUES ($1,'Legacy Buyer') RETURNING id`, [
      org.id,
    ])
  ).rows[0];
  const booking = (
    await db.query(
      `INSERT INTO bookings (org_id,unit_id,lead_id,customer_id,deal_value)
      VALUES ($1,$2,$3,$4,1200) RETURNING id`,
      [org.id, unit.id, lead.id, buyer.id],
    )
  ).rows[0];
  const plan = (
    await db.query(
      `INSERT INTO finance_plans (org_id,name,months,annual_rate,down_payment_pct)
      VALUES ($1,'Legacy Plan',12,12,0) RETURNING id`,
      [org.id],
    )
  ).rows[0];
  const loan = (
    await db.query(
      `INSERT INTO finance_loans (org_id,booking_id,customer_id,plan_id,
      applicant_name,applicant_phone,applicant_email,sensitive_data,sale_value,down_payment,
      principal,annual_rate,months,total_interest,total_due,first_due_date,status)
      VALUES ($1,$2,$3,$4,'Legacy Buyer','919900000000','legacy@example.test','encrypted',
        1200,0,1200,12,12,144,1344,'2025-01-01','closed') RETURNING id`,
      [org.id, booking.id, buyer.id, plan.id],
    )
  ).rows[0];
  const installment = (
    await db.query(
      `INSERT INTO finance_installments
      (loan_id,installment_no,due_date,principal_due,interest_due,amount_due)
      VALUES ($1,1,'2025-01-01',100,12,112) RETURNING id`,
      [loan.id],
    )
  ).rows[0];
  await db.query(
    `INSERT INTO finance_loan_closures (loan_id,org_id,waived_interest,reason,closed_on)
    VALUES ($1,$2,12,'Legacy settlement','2025-01-01')`,
    [loan.id, org.id],
  );
  const waiver = (
    await db.query(
      `INSERT INTO finance_waiver_allocations (loan_id,installment_id,interest_amount)
      VALUES ($1,$2,12) RETURNING id`,
      [loan.id, installment.id],
    )
  ).rows[0];

  const { runMigrations } = await import('../db/migrations.js');
  await runMigrations(db);
  const upgraded = (
    await db.query(
      `SELECT w.closure_id,c.loan_id,w.interest_amount
      FROM finance_waiver_allocations w JOIN finance_loan_closures c ON c.id=w.closure_id
      WHERE w.id=$1`,
      [waiver.id],
    )
  ).rows[0];
  assert.equal(upgraded.loan_id, loan.id);
  assert.equal(Number(upgraded.interest_amount), 12);
  await assert.rejects(
    db.query('DELETE FROM finance_waiver_allocations WHERE id=$1', [waiver.id]),
    /cannot be changed or deleted/i,
  );
  await runMigrations(db);
  assert.equal(
    (await db.query('SELECT count(*)::int AS total FROM finance_waiver_allocations')).rows[0].total,
    1,
  );
});

test('builder finance keeps the booking Lead Number, protects identity data and records EMI receipts', async () => {
  const typeId = (
    await fixturePool.query('SELECT id FROM unit_types WHERE project_id=$1 LIMIT 1', [
      fixtures.project.id,
    ])
  ).rows[0].id;
  const unitId = (
    await fixturePool.query(
      `INSERT INTO units (project_id,unit_type_id,unit_no,floor,status)
    VALUES ($1,$2,'FIN-101',1,'booked') RETURNING id`,
      [fixtures.project.id, typeId],
    )
  ).rows[0].id;
  const lead = (
    await fixturePool.query(
      `INSERT INTO leads (org_id,project_id,unit_id,name,phone,stage)
    VALUES ($1,$2,$3,'Finance Buyer','919977770001','booked') RETURNING id,lead_number`,
      [fixtures.org.id, fixtures.project.id, unitId],
    )
  ).rows[0];
  const bookingId = (
    await fixturePool.query(
      `INSERT INTO bookings (org_id,unit_id,lead_id,customer_id,deal_value,booking_date,status)
    VALUES ($1,$2,$3,$4,1200000,'2025-01-01','booked') RETURNING id`,
      [fixtures.org.id, unitId, lead.id, fixtures.users.customerOne.id],
    )
  ).rows[0].id;
  assert.equal((await api('/api/finance', { token: tokens.salesOne })).response.status, 403);
  assert.equal(
    (await api('/api/finance/plans', { token: tokens.customerOne })).response.status,
    403,
  );
  const grant = await api(`/api/team/${fixtures.users.salesOne.id}/module-access`, {
    token: tokens.admin,
    method: 'PATCH',
    body: { hr: true, finance: true },
  });
  assert.equal(grant.response.status, 200, JSON.stringify(grant.data));
  assert.equal((await api('/api/finance', { token: tokens.salesOne })).response.status, 200);
  assert.equal((await api('/api/hr', { token: tokens.salesOne })).response.status, 200);
  assert.equal(
    (
      await api('/api/finance/plans', {
        token: tokens.salesOne,
        method: 'POST',
        body: {
          name: 'Not allowed',
          months: 12,
          annual_rate: 12,
          down_payment_pct: 20,
        },
      })
    ).response.status,
    403,
  );
  assert.equal(
    (
      await api(`/api/team/${fixtures.users.customerOne.id}/module-access`, {
        token: tokens.admin,
        method: 'PATCH',
        body: { finance: true },
      })
    ).response.status,
    404,
  );
  const plan = await api('/api/finance/plans', {
    token: tokens.admin,
    method: 'POST',
    body: {
      name: '12 month flat',
      months: 12,
      annual_rate: 12,
      down_payment_pct: 20,
      late_fee_flat: 500,
    },
  });
  assert.equal(plan.response.status, 201, JSON.stringify(plan.data));
  const createBody = {
    booking_id: bookingId,
    plan_id: plan.data.id,
    first_due_date: '2026-01-31',
    name: 'Finance Buyer',
    phone: '919977770001',
    email: fixtures.users.customerOne.email,
    pan: 'ABCDE1234F',
    aadhaar: '123456789012',
    address: '101 Finance Road, Jaipur',
    monthly_income: 85000,
    bank_name: 'Test Bank',
    bank_account: '123456789012',
    bank_ifsc: 'TEST0123456',
    whatsapp_consent: false,
  };
  const created = await api('/api/finance/loans', {
    token: tokens.admin,
    method: 'POST',
    body: createBody,
  });
  assert.equal(created.response.status, 201, JSON.stringify(created.data));
  assert.equal(created.data.lead_number, lead.lead_number);
  assert.equal(Number(created.data.principal), 960000);
  assert.equal(created.data.customer_login, null, 'existing buyer login must be reused');
  assert.equal(
    (await api('/api/finance/loans', { token: tokens.admin, method: 'POST', body: createBody }))
      .response.status,
    409,
  );
  const stored = (
    await fixturePool.query('SELECT sensitive_data FROM finance_loans WHERE id=$1', [
      created.data.id,
    ])
  ).rows[0].sensitive_data;
  assert.equal(stored.includes(createBody.aadhaar), false);
  assert.equal(stored.includes(createBody.bank_account), false);
  const detail = await api(`/api/finance/loans/${created.data.id}`, { token: tokens.admin });
  assert.equal(detail.response.status, 200, JSON.stringify(detail.data));
  assert.equal(detail.data.lead_number, lead.lead_number);
  assert.equal(detail.data.applicant.pan, createBody.pan);
  assert.equal(detail.data.installments.length, 12);
  assert.equal(detail.data.installments[1].due_date, '2026-02-28');
  const customerView = await api('/api/finance/mine', { token: tokens.customerOne });
  assert.equal(customerView.data[0].lead_number, lead.lead_number);
  assert.equal(customerView.data[0].applicant, undefined);
  assert.equal(customerView.data[0].sensitive_data, undefined);
  assert.equal(
    (await api(`/api/finance/loans/${created.data.id}`, { token: tokens.customerTwo })).response
      .status,
    403,
  );

  const docForm = new FormData();
  docForm.append('category', 'identity');
  docForm.append(
    'files',
    new Blob(['%PDF-1.4\nFinance identity test'], { type: 'application/pdf' }),
    'identity.pdf',
  );
  const upload = await api(`/api/finance/loans/${created.data.id}/documents`, {
    token: tokens.admin,
    method: 'POST',
    body: docForm,
  });
  assert.equal(upload.response.status, 201, JSON.stringify(upload.data));
  assert.equal(upload.data[0].category, 'identity');
  assert.equal(
    (await api('/api/finance/mine', { token: tokens.customerOne })).data[0].documents.length,
    1,
  );
  assert.equal((await fetch(baseUrl + upload.data[0].url)).status, 200);
  assert.equal((await fetch(baseUrl + upload.data[0].url.replace('sig=', 'sig=x'))).status, 404);

  const first = detail.data.installments[0];
  const paidOn = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  const payment = await api(`/api/finance/installments/${first.id}/pay`, {
    token: tokens.admin,
    method: 'POST',
    body: {
      paid_on: paidOn,
      mode: 'UPI',
      reference: 'UTR-FIN-101',
      late_fee: 500,
    },
  });
  assert.equal(payment.response.status, 201, JSON.stringify(payment.data));
  assert.equal(Number(payment.data.amount), 90100);
  assert.equal(
    (
      await api(`/api/finance/installments/${first.id}/pay`, {
        token: tokens.admin,
        method: 'POST',
        body: {
          paid_on: paidOn,
          mode: 'UPI',
          late_fee: 0,
        },
      })
    ).response.status,
    409,
  );
  assert.equal(
    (
      await api(`/api/finance/installments/${detail.data.installments[1].id}/pay`, {
        token: tokens.salesOne,
        method: 'POST',
        body: {
          paid_on: paidOn,
          mode: 'UPI',
          late_fee: 0,
        },
      })
    ).response.status,
    403,
  );
  const after = await api('/api/finance', { token: tokens.admin });
  assert.equal(Number(after.data.summary.total_given), 960000);
  assert.equal(Number(after.data.summary.total_collected), 90100);
  assert.equal(after.data.summary.overdue_customers[0].lead_number, lead.lead_number);
  const customerAfter = await api('/api/finance/mine', { token: tokens.customerOne });
  assert.equal(customerAfter.data[0].installments[0].status, 'paid');
  assert.equal(customerAfter.data[0].installments[0].reference, 'UTR-FIN-101');
  const { financeEmiReminders } = await import('../src/services/jobs.js');
  const restoreFinanceProviders = installWorkflowProviders(() => {});
  try {
    await financeEmiReminders();
  } finally {
    restoreFinanceProviders();
  }
  const reminderRows = (
    await fixturePool.query(
      `SELECT kind,channel,status FROM finance_reminder_deliveries
    WHERE org_id=$1 AND installment_id=$2`,
      [fixtures.org.id, detail.data.installments[1].id],
    )
  ).rows;
  assert.ok(
    reminderRows.some(
      (row) => row.kind === 'overdue' && row.channel === 'in_app' && row.status === 'sent',
    ),
  );
  assert.ok(
    reminderRows.some(
      (row) => row.kind === 'overdue' && row.channel === 'whatsapp' && row.status === 'skipped',
    ),
  );
  assert.ok(
    reminderRows.some(
      (row) => row.kind === 'overdue' && row.channel === 'email' && row.status === 'sent',
    ),
  );
  await financeEmiReminders();
  assert.equal(
    (
      await fixturePool.query(
        `SELECT count(*)::int AS n FROM finance_reminder_deliveries WHERE installment_id=$1`,
        [detail.data.installments[1].id],
      )
    ).rows[0].n,
    reminderRows.length,
    'reminders must be idempotent',
  );
  await api(`/api/team/${fixtures.users.salesOne.id}/module-access`, {
    token: tokens.admin,
    method: 'PATCH',
    body: { hr: false, finance: false },
  });
  assert.equal(
    (await api('/api/finance', { token: tokens.salesOne })).response.status,
    403,
    'access revocation must take effect on an existing token',
  );
});

test('finance registration creates a customer EMI login when the booking has none', async () => {
  const typeId = (
    await fixturePool.query('SELECT id FROM unit_types WHERE project_id=$1 LIMIT 1', [
      fixtures.project.id,
    ])
  ).rows[0].id;
  const unitId = (
    await fixturePool.query(
      `INSERT INTO units (project_id,unit_type_id,unit_no,floor,status)
    VALUES ($1,$2,'FIN-102',1,'booked') RETURNING id`,
      [fixtures.project.id, typeId],
    )
  ).rows[0].id;
  const lead = (
    await fixturePool.query(
      `INSERT INTO leads (org_id,project_id,unit_id,name,phone,stage)
    VALUES ($1,$2,$3,'New EMI Buyer','919977770002','booked') RETURNING id,lead_number`,
      [fixtures.org.id, fixtures.project.id, unitId],
    )
  ).rows[0];
  const bookingId = (
    await fixturePool.query(
      `INSERT INTO bookings (org_id,unit_id,lead_id,deal_value,booking_date,status)
    VALUES ($1,$2,$3,600000,'2026-01-01','booked') RETURNING id`,
      [fixtures.org.id, unitId, lead.id],
    )
  ).rows[0].id;
  const plan = await api('/api/finance/plans', {
    token: tokens.admin,
    method: 'POST',
    body: {
      name: '24 month flat',
      months: 24,
      annual_rate: 10,
      down_payment_pct: 25,
    },
  });
  assert.equal(plan.response.status, 201, JSON.stringify(plan.data));
  const created = await api('/api/finance/loans', {
    token: tokens.admin,
    method: 'POST',
    body: {
      booking_id: bookingId,
      plan_id: plan.data.id,
      first_due_date: '2027-01-15',
      name: 'New EMI Buyer',
      phone: '919977770002',
      email: 'new-emi-buyer@example.test',
      pan: 'ABCDE1234F',
      aadhaar: '123456789012',
      address: '102 Finance Road, Jaipur',
      monthly_income: 75000,
      bank_name: 'Test Bank',
      bank_account: '123456789012',
      bank_ifsc: 'TEST0123456',
    },
  });
  assert.equal(created.response.status, 201, JSON.stringify(created.data));
  assert.equal(created.data.lead_number, lead.lead_number);
  assert.ok(created.data.customer_login?.temp_password);
  assert.equal(
    (await fixturePool.query('SELECT customer_id FROM bookings WHERE id=$1', [bookingId])).rows[0]
      .customer_id,
    created.data.customer_id,
  );
  const login = await api('/auth/login', {
    method: 'POST',
    headers: { 'x-forwarded-for': '198.51.100.42' },
    body: {
      email: created.data.customer_login.email,
      password: created.data.customer_login.temp_password,
    },
  });
  assert.equal(login.response.status, 200, JSON.stringify(login.data));
  assert.equal(login.data.user.must_change_password, true);
  const mine = await api('/api/finance/mine', { token: login.data.token });
  assert.equal(mine.data[0].lead_number, lead.lead_number);
  assert.equal(mine.data[0].installments.length, 24);
  assert.equal(mine.data[0].applicant, undefined);
  const legacyPayment = (
    await fixturePool.query(
      `INSERT INTO finance_payments
    (org_id,installment_id,amount,late_fee,paid_on,mode,reference,recorded_by)
    VALUES ($1,$2,$3,0,'2027-01-15','UPI','LEGACY-FIN-102',$4) RETURNING id`,
      [
        fixtures.org.id,
        mine.data[0].installments[0].id,
        mine.data[0].installments[0].amount_due,
        fixtures.users.admin.id,
      ],
    )
  ).rows[0];
  const { runMigrations } = await import('../db/migrations.js');
  await runMigrations(fixturePool);
  await runMigrations(fixturePool);
  const migrated = (
    await fixturePool.query(
      `SELECT r.id,a.principal_amount,a.interest_amount FROM finance_receipts r
    JOIN finance_allocations a ON a.receipt_id=r.id WHERE r.id=$1`,
      [legacyPayment.id],
    )
  ).rows;
  assert.equal(migrated.length, 1, 'legacy receipt backfill must be idempotent');
  assert.equal(
    Number(migrated[0].principal_amount) + Number(migrated[0].interest_amount),
    Number(mine.data[0].installments[0].amount_due),
  );
  const afterMigration = await api(`/api/finance/loans/${created.data.id}`, {
    token: tokens.admin,
  });
  assert.equal(afterMigration.data.installments[0].status, 'paid');
});

test('upcoming EMI sends one email and one approved WhatsApp template', async () => {
  const todayIst = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  const tomorrowIst = new Date(Date.now() + 330 * 60_000 + 86_400_000).toISOString().slice(0, 10);
  const typeId = (
    await fixturePool.query('SELECT id FROM unit_types WHERE project_id=$1 LIMIT 1', [
      fixtures.project.id,
    ])
  ).rows[0].id;
  const unitId = (
    await fixturePool.query(
      `INSERT INTO units (project_id,unit_type_id,unit_no,floor,status)
    VALUES ($1,$2,'FIN-103',1,'booked') RETURNING id`,
      [fixtures.project.id, typeId],
    )
  ).rows[0].id;
  const lead = (
    await fixturePool.query(
      `INSERT INTO leads (org_id,project_id,unit_id,name,phone,stage)
    VALUES ($1,$2,$3,'Reminder Buyer','919977770003','booked') RETURNING id`,
      [fixtures.org.id, fixtures.project.id, unitId],
    )
  ).rows[0];
  const bookingId = (
    await fixturePool.query(
      `INSERT INTO bookings (org_id,unit_id,lead_id,customer_id,deal_value,booking_date,status)
    VALUES ($1,$2,$3,$4,500000,$5,'booked') RETURNING id`,
      [fixtures.org.id, unitId, lead.id, fixtures.users.customerTwo.id, todayIst],
    )
  ).rows[0].id;
  const plan = await api('/api/finance/plans', {
    token: tokens.admin,
    method: 'POST',
    body: {
      name: 'One month reminder test',
      months: 1,
      annual_rate: 12,
      down_payment_pct: 20,
    },
  });
  assert.equal(plan.response.status, 201, JSON.stringify(plan.data));
  const created = await api('/api/finance/loans', {
    token: tokens.admin,
    method: 'POST',
    body: {
      booking_id: bookingId,
      plan_id: plan.data.id,
      first_due_date: tomorrowIst,
      name: 'Reminder Buyer',
      phone: '919977770003',
      email: fixtures.users.customerTwo.email,
      pan: 'ABCDE1234F',
      aadhaar: '123456789012',
      address: '103 Finance Road, Jaipur',
      monthly_income: 75000,
      bank_name: 'Test Bank',
      bank_account: '123456789012',
      bank_ifsc: 'TEST0123456',
      whatsapp_consent: true,
    },
  });
  assert.equal(created.response.status, 201, JSON.stringify(created.data));
  const senders = (
    await fixturePool.query(
      `UPDATE wa_numbers SET waba_id='finance-test-waba',access_token='mock-token'
    WHERE org_id=$1 RETURNING id`,
      [fixtures.org.id],
    )
  ).rows;
  if (!senders.length)
    await fixturePool.query(
      `INSERT INTO wa_numbers (org_id,phone_number_id,waba_id,access_token)
    VALUES ($1,'finance-test-phone','finance-test-waba','mock-token')`,
      [fixtures.org.id],
    );
  const events = [];
  const restore = installWorkflowProviders((event) => events.push(event));
  try {
    const { financeEmiReminders } = await import('../src/services/jobs.js');
    await financeEmiReminders();
    await financeEmiReminders();
  } finally {
    restore();
  }
  const rows = (
    await fixturePool.query(
      `SELECT kind,channel,status,external_id FROM finance_reminder_deliveries
    WHERE installment_id=(SELECT id FROM finance_installments WHERE loan_id=$1) ORDER BY channel`,
      [created.data.id],
    )
  ).rows;
  assert.deepEqual(
    rows.map((row) => [row.kind, row.channel, row.status]),
    [
      ['before_1', 'email', 'sent'],
      ['before_1', 'in_app', 'sent'],
      ['before_1', 'whatsapp', 'sent'],
    ],
  );
  assert.ok(rows.find((row) => row.channel === 'email').external_id);
  const outgoing = events.filter(
    (event) => event.channel === 'whatsapp' && event.payload?.type === 'template',
  );
  assert.equal(outgoing.length, 1);
  assert.equal(outgoing[0].payload.to, '919977770003');
  assert.equal(outgoing[0].payload.template.name, 'integration_emi_reminder');
  assert.deepEqual(
    outgoing[0].payload.template.components[0].parameters.map((param) => param.text),
    ['Reminder Buyer', 'FIN-103', tomorrowIst, '404000.00'],
  );
  const { config } = await import('../src/config.js');
  const smtpHost = config.smtp.host;
  try {
    config.smtp.host = '';
    await fixturePool.query(
      `UPDATE finance_reminder_deliveries SET status='failed',updated_at=now()-interval '2 hours'
      WHERE installment_id=(SELECT id FROM finance_installments WHERE loan_id=$1) AND channel='email'`,
      [created.data.id],
    );
    const { financeEmiReminders } = await import('../src/services/jobs.js');
    await financeEmiReminders();
    const failedEmail = (
      await fixturePool.query(
        `SELECT status,error FROM finance_reminder_deliveries
      WHERE installment_id=(SELECT id FROM finance_installments WHERE loan_id=$1) AND channel='email'`,
        [created.data.id],
      )
    ).rows[0];
    assert.equal(failedEmail.status, 'failed');
    assert.match(failedEmail.error, /SMTP is not configured/);
  } finally {
    config.smtp.host = smtpHost;
  }
  await fixturePool.query(
    `UPDATE finance_reminder_deliveries SET updated_at=now()-interval '2 hours'
    WHERE installment_id=(SELECT id FROM finance_installments WHERE loan_id=$1) AND channel='email'`,
    [created.data.id],
  );
  const restoreRetryProviders = installWorkflowProviders(() => {});
  try {
    await (await import('../src/services/jobs.js')).financeEmiReminders();
  } finally {
    restoreRetryProviders();
  }
  const retriedEmail = (
    await fixturePool.query(
      `SELECT status FROM finance_reminder_deliveries
    WHERE installment_id=(SELECT id FROM finance_installments WHERE loan_id=$1) AND channel='email'`,
      [created.data.id],
    )
  ).rows[0];
  assert.equal(retriedEmail.status, 'sent');
});

test(
  'real browser creates a lead, reloads persisted data and retains its theme',
  { skip: process.env.TEST_REAL_BROWSER !== '1' },
  async () => {
    const { chromium, expect } =
      await import('../../client/node_modules/@playwright/test/index.mjs');
    const browser = await chromium.launch({ headless: true });
    // Isolate this browser client's login quota from the API harness's login tests.
    const page = await browser.newPage({
      viewport: { width: 1440, height: 900 },
      extraHTTPHeaders: { 'X-Forwarded-For': '198.51.100.89' },
    });
    try {
      await page.goto(baseUrl);
      await page.locator('#l-em').fill(fixtures.users.admin.email);
      await page.locator('input[type=password]').fill('IntegrationPass123');
      await page.getByRole('button', { name: 'Sign In to Workspace' }).click();
      await expect(page.locator('.shell')).toHaveAttribute('data-role', 'admin');
      await page.evaluate(() => (location.hash = '#/leads'));
      await page.getByRole('button', { name: 'Add lead', exact: true }).click();
      await page.locator('#al-n').fill('Persisted browser buyer');
      await page.locator('#al-p').fill('9922559990');
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(page).toHaveURL(/NIV-L-\d+/);
      await page.reload();
      await expect(page.locator('.content')).toContainText('Persisted browser buyer');
      await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();
      await page.locator('.topbar').getByRole('button', { name: 'Switch to dark mode' }).click();
      await page.reload();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
      await expect(page.locator('.content')).toContainText('Persisted browser buyer');
      assert.equal(
        (
          await fixturePool.query(
            "SELECT count(*)::int AS n FROM leads WHERE org_id=$1 AND phone='919922559990'",
            [fixtures.org.id],
          )
        ).rows[0].n,
        1,
      );
    } finally {
      await browser.close();
    }
  },
);

test('inventory rejects invalid unblock transitions and notifies the expired hold owner once', async () => {
  const unit = (
    await fixturePool.query(
      `INSERT INTO units (project_id,unit_no,floor,status)
    VALUES ($1,'TRANSITION-TEST',1,'available') RETURNING id`,
      [fixtures.project.id],
    )
  ).rows[0];
  const act = (action) =>
    api(`/api/units/${unit.id}`, { token: tokens.admin, method: 'PATCH', body: { action } });
  for (const status of ['available', 'booked', 'sold']) {
    await fixturePool.query('UPDATE units SET status=$2 WHERE id=$1', [unit.id, status]);
    assert.equal((await act('unblock')).response.status, 409, `unblock must reject ${status}`);
    assert.equal(
      (await fixturePool.query('SELECT status FROM units WHERE id=$1', [unit.id])).rows[0].status,
      status,
    );
  }
  await fixturePool.query("UPDATE units SET status='available' WHERE id=$1", [unit.id]);
  assert.equal((await act('block')).response.status, 200);
  assert.equal((await act('unblock')).response.status, 200);
  await fixturePool.query(
    `UPDATE units SET status='hold',hold_by=$2,hold_until=now()-interval '1 minute' WHERE id=$1`,
    [unit.id, fixtures.users.salesOne.id],
  );
  const { expireHolds } = await import('../src/services/jobs.js');
  await expireHolds();
  await expireHolds();
  const held = (await fixturePool.query('SELECT status,hold_by FROM units WHERE id=$1', [unit.id]))
    .rows[0];
  assert.deepEqual(held, { status: 'available', hold_by: null });
  const notifications = await fixturePool.query(
    "SELECT id FROM notifications WHERE user_id=$1 AND body LIKE '%TRANSITION-TEST expired%'",
    [fixtures.users.salesOne.id],
  );
  assert.equal(notifications.rowCount, 1);
});

test('reminders use outstanding balances, advance past 300 items and recover interrupted reservations', async () => {
  const customer = (
    await fixturePool.query(
      `INSERT INTO users (org_id,role,name,email,password_hash,active)
    VALUES ($1,'customer','Reminder Regression','reminder-regression@integration.test','unused',false) RETURNING id`,
      [fixtures.org.id],
    )
  ).rows[0];
  const unit = (
    await fixturePool.query(
      `INSERT INTO units (project_id,unit_no,floor,status) VALUES ($1,'REMINDER-REGRESSION',1,'booked') RETURNING id`,
      [fixtures.project.id],
    )
  ).rows[0];
  const lead = (
    await fixturePool.query(
      `INSERT INTO leads (org_id,project_id,unit_id,name,phone,stage)
    VALUES ($1,$2,$3,'Reminder Regression','919922334455','booked') RETURNING id`,
      [fixtures.org.id, fixtures.project.id, unit.id],
    )
  ).rows[0];
  const booking = (
    await fixturePool.query(
      `INSERT INTO bookings (org_id,unit_id,customer_id,lead_id,deal_value,status)
    VALUES ($1,$2,$3,$4,301000,'booked') RETURNING id`,
      [fixtures.org.id, unit.id, customer.id, lead.id],
    )
  ).rows[0];
  const plan = (
    await fixturePool.query(
      `INSERT INTO finance_plans (org_id,name,months,annual_rate,down_payment_pct)
    VALUES ($1,'Reminder regression',301,0,0) RETURNING id`,
      [fixtures.org.id],
    )
  ).rows[0];
  const loan = (
    await fixturePool.query(
      `INSERT INTO finance_loans
    (org_id,booking_id,customer_id,plan_id,applicant_name,applicant_phone,applicant_email,sensitive_data,sale_value,down_payment,principal,annual_rate,months,total_interest,total_due,first_due_date)
    VALUES ($1,$2,$3,$4,'Reminder Regression','919922334455','reminder-regression@integration.test','unused',301000,0,301000,0,301,0,301000,current_date-1) RETURNING id`,
      [fixtures.org.id, booking.id, customer.id, plan.id],
    )
  ).rows[0];
  await fixturePool.query(
    `INSERT INTO finance_installments (loan_id,installment_no,due_date,principal_due,interest_due,amount_due)
    SELECT $1,n,current_date-1,1000,0,1000 FROM generate_series(1,301) n`,
    [loan.id],
  );
  const installments = (
    await fixturePool.query('SELECT id FROM finance_installments WHERE loan_id=$1 ORDER BY id', [
      loan.id,
    ])
  ).rows;
  const receipt = (
    await fixturePool.query(
      `INSERT INTO finance_receipts (org_id,loan_id,amount,paid_on,mode)
    VALUES ($1,$2,400,current_date,'UPI') RETURNING id`,
      [fixtures.org.id, loan.id],
    )
  ).rows[0];
  await fixturePool.query(
    `INSERT INTO finance_allocations (receipt_id,installment_id,principal_amount,interest_amount)
    VALUES ($1,$2,400,0)`,
    [receipt.id, installments[0].id],
  );
  const { financeEmiReminders } = await import('../src/services/jobs.js');
  await financeEmiReminders();
  await financeEmiReminders();
  const delivered = await fixturePool.query(
    `SELECT d.id FROM finance_reminder_deliveries d JOIN finance_installments i ON i.id=d.installment_id
    WHERE i.loan_id=$1 AND d.channel='in_app' AND d.status='sent'`,
    [loan.id],
  );
  assert.equal(
    delivered.rowCount,
    301,
    'completed older installments must not starve the next page',
  );
  const notices = (
    await fixturePool.query(
      "SELECT body FROM notifications WHERE user_id=$1 AND body LIKE '%600.00 outstanding%'",
      [customer.id],
    )
  ).rows;
  assert.equal(
    notices.length,
    1,
    'part-paid installment reminder must use the effective remaining balance',
  );
  await fixturePool.query(
    `UPDATE finance_reminder_deliveries SET status=CASE WHEN channel='email' THEN 'reserved' ELSE 'sending' END,
    updated_at=now()-interval '20 minutes' WHERE installment_id=$1 AND channel IN ('email','whatsapp')`,
    [installments[0].id],
  );
  await financeEmiReminders();
  const rows = (
    await fixturePool.query(
      "SELECT id,channel,status FROM finance_reminder_deliveries WHERE installment_id=$1 AND channel IN ('email','whatsapp') ORDER BY channel",
      [installments[0].id],
    )
  ).rows;
  assert.equal(
    rows[0].status,
    'skipped',
    'abandoned unsent reservation should be reclaimed and re-evaluated',
  );
  assert.equal(rows[1].status, 'uncertain', 'a started send must not be blindly repeated');
  const reviewPath = `/api/finance/reminders/${rows[1].id}/review`;
  assert.equal(
    (
      await api(reviewPath, {
        token: tokens.salesOne,
        method: 'POST',
        body: { action: 'retry', note: 'test' },
      })
    ).response.status,
    403,
  );
  assert.equal(
    (
      await api(reviewPath, {
        token: tokens.admin,
        method: 'POST',
        body: { action: 'retry', note: 'test' },
      })
    ).response.status,
    400,
  );
  const reviewed = await api(reviewPath, {
    token: tokens.admin,
    method: 'POST',
    body: { action: 'confirmed_sent', note: 'Provider delivery confirmed', provider_checked: true },
  });
  assert.equal(reviewed.response.status, 200, JSON.stringify(reviewed.data));
  assert.equal(reviewed.data.status, 'sent');
  assert.equal(
    (
      await api(reviewPath, {
        token: tokens.admin,
        method: 'POST',
        body: { action: 'retry', note: 'already handled', provider_checked: true },
      })
    ).response.status,
    409,
  );
});

test('finance partial payments, settlements and newest-first reversals preserve an auditable ledger', async () => {
  const day = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  const tomorrow = new Date(Date.now() + 330 * 60_000 + 86_400_000).toISOString().slice(0, 10);
  const typeId = (
    await fixturePool.query('SELECT id FROM unit_types WHERE project_id=$1 LIMIT 1', [
      fixtures.project.id,
    ])
  ).rows[0].id;
  const unitId = (
    await fixturePool.query(
      `INSERT INTO units (project_id,unit_type_id,unit_no,floor,status)
    VALUES ($1,$2,'FIN-104',1,'booked') RETURNING id`,
      [fixtures.project.id, typeId],
    )
  ).rows[0].id;
  const lead = (
    await fixturePool.query(
      `INSERT INTO leads (org_id,project_id,unit_id,name,phone,stage)
    VALUES ($1,$2,$3,'Ledger Buyer','919977770004','booked') RETURNING id,lead_number`,
      [fixtures.org.id, fixtures.project.id, unitId],
    )
  ).rows[0];
  const bookingId = (
    await fixturePool.query(
      `INSERT INTO bookings (org_id,unit_id,lead_id,customer_id,deal_value,booking_date,status)
    VALUES ($1,$2,$3,$4,300000,$5,'booked') RETURNING id`,
      [fixtures.org.id, unitId, lead.id, fixtures.users.customerTwo.id, day],
    )
  ).rows[0].id;
  const plan = await api('/api/finance/plans', {
    token: tokens.admin,
    method: 'POST',
    body: {
      name: 'Three month ledger test',
      months: 3,
      annual_rate: 12,
      down_payment_pct: 0,
      late_fee_flat: 500,
    },
  });
  assert.equal(plan.response.status, 201, JSON.stringify(plan.data));
  const created = await api('/api/finance/loans', {
    token: tokens.admin,
    method: 'POST',
    body: {
      booking_id: bookingId,
      plan_id: plan.data.id,
      first_due_date: tomorrow,
      name: 'Ledger Buyer',
      phone: '919977770004',
      email: fixtures.users.customerTwo.email,
      pan: 'ABCDE1234F',
      aadhaar: '123456789012',
      address: '104 Finance Road, Jaipur',
      monthly_income: 75000,
      bank_name: 'Test Bank',
      bank_account: '123456789012',
      bank_ifsc: 'TEST0123456',
    },
  });
  assert.equal(created.response.status, 201, JSON.stringify(created.data));
  const id = created.data.id;
  assert.equal(
    (await api(`/api/finance/loans/${id}`, { token: tokens.customerOne })).response.status,
    403,
  );
  const requestId = randomUUID();
  const firstBody = {
    request_id: requestId,
    amount: 50000,
    late_fee: 0,
    paid_on: day,
    mode: 'UPI',
    reference: 'PART-104',
  };
  const partial = await api(`/api/finance/loans/${id}/payments`, {
    token: tokens.admin,
    method: 'POST',
    body: firstBody,
  });
  assert.equal(partial.response.status, 201, JSON.stringify(partial.data));
  const replay = await api(`/api/finance/loans/${id}/payments`, {
    token: tokens.admin,
    method: 'POST',
    body: firstBody,
  });
  assert.equal(replay.response.status, 200);
  assert.equal(replay.data.id, partial.data.id);
  let detail = await api(`/api/finance/loans/${id}`, { token: tokens.admin });
  assert.equal(detail.data.installments[0].status, 'partial');
  assert.equal(Number(detail.data.installments[0].remaining_amount), 53000);
  assert.equal(detail.data.ledger.length, 1);
  assert.equal(Number(detail.data.ledger[0].allocations[0].interest_amount), 3000);
  const advance = await api(`/api/finance/loans/${id}/payments`, {
    token: tokens.admin,
    method: 'POST',
    body: {
      request_id: randomUUID(),
      amount: 156000,
      late_fee: 0,
      paid_on: day,
      mode: 'NEFT',
      reference: 'ADV-104',
    },
  });
  assert.equal(advance.response.status, 201, JSON.stringify(advance.data));
  detail = await api(`/api/finance/loans/${id}`, { token: tokens.admin });
  assert.deepEqual(
    detail.data.installments.map((row) => row.status),
    ['paid', 'paid', 'pending'],
  );
  assert.deepEqual(
    detail.data.installments.map((row) => Number(row.amount_due)),
    [103000, 103000, 103000],
  );
  assert.equal(Number(detail.data.outstanding), 103000);
  assert.equal(detail.data.ledger.length, 2);
  assert.equal(
    (
      await api(`/api/finance/loans/${id}/payments`, {
        token: tokens.admin,
        method: 'POST',
        body: {
          request_id: randomUUID(),
          amount: 103000.01,
          paid_on: day,
          mode: 'UPI',
        },
      })
    ).response.status,
    409,
  );
  assert.equal(
    (
      await api(`/api/finance/loans/${id}/payments`, {
        token: tokens.salesOne,
        method: 'POST',
        body: {
          request_id: randomUUID(),
          amount: 100,
          paid_on: day,
          mode: 'UPI',
        },
      })
    ).response.status,
    403,
  );
  const settlementRequestId = randomUUID();
  const closure = await api(`/api/finance/loans/${id}/close`, {
    token: tokens.admin,
    method: 'POST',
    body: {
      request_id: settlementRequestId,
      final_amount: 100000,
      paid_on: day,
      mode: 'RTGS',
      reference: 'CLOSE-104',
      waive_interest: 3000,
      late_fee_due: 500,
      waive_late_fee: 500,
      reason: 'Early settlement approved by builder',
    },
  });
  assert.equal(closure.response.status, 201, JSON.stringify(closure.data));
  assert.equal(Number(closure.data.waived_interest), 3000);
  assert.equal(Number(closure.data.waived_late_fee), 500);
  detail = await api(`/api/finance/loans/${id}`, { token: tokens.admin });
  assert.equal(detail.data.status, 'closed');
  assert.equal(Number(detail.data.outstanding), 0);
  assert.equal(detail.data.installments[2].status, 'settled');
  assert.equal(detail.data.ledger.length, 3);
  assert.equal(detail.data.closure.reason, 'Early settlement approved by builder');
  assert.equal(
    (
      await api(`/api/finance/loans/${id}/close`, {
        token: tokens.admin,
        method: 'POST',
        body: {
          request_id: randomUUID(),
          final_amount: 0,
          reason: 'Again',
        },
      })
    ).response.status,
    409,
  );
  const customer = await api('/api/finance/mine', { token: tokens.customerTwo });
  const customerLoan = customer.data.find((row) => row.id === id);
  assert.equal(customerLoan.ledger.length, 3);
  assert.equal(Number(customerLoan.closure.waived_interest), 3000);
  assert.equal(customerLoan.applicant, undefined);
  const buyerJourney = (await api('/api/portal', { token: tokens.customerTwo })).data.bookings.find(
    (row) => row.id === bookingId,
  ).timeline;
  assert.ok(buyerJourney.some((row) => row.kind === 'lead' && row.detail === lead.lead_number));
  assert.ok(buyerJourney.some((row) => row.kind === 'emi' && row.detail.includes('FIN-104')));
  assert.ok(buyerJourney.some((row) => row.label === 'Finance closed'));
  await assert.rejects(
    fixturePool.query('UPDATE finance_receipts SET amount=1 WHERE id=$1', [partial.data.id]),
    /Finance ledger entries cannot be changed or deleted/,
  );
  await assert.rejects(
    fixturePool.query('DELETE FROM finance_allocations WHERE receipt_id=$1', [partial.data.id]),
    /Finance ledger entries cannot be changed or deleted/,
  );
  const reverseUrl = (receiptId) => `/api/finance/loans/${id}/receipts/${receiptId}/reverse`;
  assert.equal(
    (
      await api(reverseUrl(partial.data.id), {
        token: tokens.admin,
        method: 'POST',
        body: { reason: 'Wrong amount' },
      })
    ).response.status,
    409,
  );
  assert.equal(
    (
      await api(reverseUrl(closure.data.receipt.id), {
        token: tokens.salesOne,
        method: 'POST',
        body: { reason: 'Wrong amount' },
      })
    ).response.status,
    403,
  );
  assert.equal(
    (
      await api(reverseUrl(closure.data.receipt.id), {
        token: tokens.customerTwo,
        method: 'POST',
        body: { reason: 'Wrong amount' },
      })
    ).response.status,
    403,
  );
  assert.equal(
    (
      await api(reverseUrl(closure.data.receipt.id), {
        token: tokens.admin,
        method: 'POST',
        body: { reason: '  ' },
      })
    ).response.status,
    400,
  );
  const reversed = await api(reverseUrl(closure.data.receipt.id), {
    token: tokens.admin,
    method: 'POST',
    body: { reason: 'Settlement entered against wrong bank transfer' },
  });
  assert.equal(reversed.response.status, 201, JSON.stringify(reversed.data));
  assert.equal(reversed.data.closure_id, closure.data.id);
  assert.equal(Number(reversed.data.amount), 100000);
  assert.equal(
    (
      await api(reverseUrl(closure.data.receipt.id), {
        token: tokens.admin,
        method: 'POST',
        body: { reason: 'Again' },
      })
    ).response.status,
    409,
  );
  detail = await api(`/api/finance/loans/${id}`, { token: tokens.admin });
  assert.equal(detail.data.status, 'active');
  assert.equal(detail.data.closure, null);
  assert.equal(detail.data.closure_history.length, 1);
  assert.equal(
    detail.data.closure_history[0].reversal_reason,
    'Settlement entered against wrong bank transfer',
  );
  assert.equal(
    Number(detail.data.outstanding),
    103000,
    'reversal restores the settlement payment and waived interest',
  );
  assert.equal(
    Number(detail.data.ledger.find((row) => row.id === closure.data.receipt.id).amount),
    100000,
  );
  assert.equal(
    detail.data.ledger.find((row) => row.id === closure.data.receipt.id).reversal_id,
    reversed.data.id,
  );
  assert.equal(
    Number(
      (await api('/api/finance', { token: tokens.admin })).data.loans.find((row) => row.id === id)
        .collected,
    ),
    206000,
  );
  assert.equal(
    (
      await api(`/api/finance/loans/${id}/payments`, {
        token: tokens.admin,
        method: 'POST',
        body: {
          request_id: settlementRequestId,
          amount: 100000,
          paid_on: day,
          mode: 'RTGS',
        },
      })
    ).response.status,
    409,
    'a reversed receipt request ID cannot be replayed',
  );
  const secondClosure = await api(`/api/finance/loans/${id}/close`, {
    token: tokens.admin,
    method: 'POST',
    body: {
      request_id: randomUUID(),
      final_amount: 100000,
      paid_on: day,
      mode: 'RTGS',
      reference: 'CORRECT-CLOSE-104',
      waive_interest: 3000,
      late_fee_due: 0,
      waive_late_fee: 0,
      reason: 'Corrected early settlement',
    },
  });
  assert.equal(secondClosure.response.status, 201, JSON.stringify(secondClosure.data));
  assert.notEqual(secondClosure.data.id, closure.data.id);
  detail = await api(`/api/finance/loans/${id}`, { token: tokens.admin });
  assert.equal(detail.data.closure_history.length, 2);
  assert.equal(detail.data.closure.reason, 'Corrected early settlement');
  assert.equal(Number(detail.data.outstanding), 0);
  const reverseAgain = await api(reverseUrl(secondClosure.data.receipt.id), {
    token: tokens.admin,
    method: 'POST',
    body: { reason: 'Customer transfer was returned' },
  });
  assert.equal(reverseAgain.response.status, 201, JSON.stringify(reverseAgain.data));
  detail = await api(`/api/finance/loans/${id}`, { token: tokens.admin });
  assert.equal(detail.data.status, 'active');
  assert.equal(Number(detail.data.outstanding), 103000);
  const paidInFull = await api(`/api/finance/loans/${id}/payments`, {
    token: tokens.admin,
    method: 'POST',
    body: {
      request_id: randomUUID(),
      amount: 103000,
      paid_on: day,
      mode: 'NEFT',
      reference: 'FULL-104',
    },
  });
  assert.equal(paidInFull.response.status, 201, JSON.stringify(paidInFull.data));
  detail = await api(`/api/finance/loans/${id}`, { token: tokens.admin });
  assert.equal(detail.data.status, 'closed');
  assert.equal(detail.data.closure_history.length, 3);
  assert.equal(Number(detail.data.outstanding), 0);
  const customerAfter = (await api('/api/finance/mine', { token: tokens.customerTwo })).data.find(
    (row) => row.id === id,
  );
  assert.equal(customerAfter.ledger.filter((row) => row.reversal_id).length, 2);
  assert.equal(customerAfter.applicant, undefined);
  const afterJourney = (await api('/api/portal', { token: tokens.customerTwo })).data.bookings.find(
    (row) => row.id === bookingId,
  ).timeline;
  assert.ok(afterJourney.some((row) => row.label === 'Finance reopened; receipt reversed'));
  assert.equal(
    (
      await api(reverseUrl(paidInFull.data.id), {
        token: tokens.admin,
        method: 'POST',
        body: { reason: 'Final receipt was duplicated' },
      })
    ).response.status,
    201,
  );
  assert.equal(
    (
      await api(reverseUrl(advance.data.id), {
        token: tokens.admin,
        method: 'POST',
        body: { reason: 'Advance receipt was duplicated' },
      })
    ).response.status,
    201,
  );
  detail = await api(`/api/finance/loans/${id}`, { token: tokens.admin });
  assert.equal(detail.data.status, 'active');
  assert.equal(Number(detail.data.outstanding), 259000);
  assert.equal(
    Number(
      (await api('/api/finance', { token: tokens.admin })).data.loans.find((row) => row.id === id)
        .collected,
    ),
    50000,
  );
  assert.equal(
    (
      await api(reverseUrl(partial.data.id), {
        token: tokens.admin,
        method: 'POST',
        body: { reason: 'Initial amount was incorrect' },
      })
    ).response.status,
    201,
  );
  detail = await api(`/api/finance/loans/${id}`, { token: tokens.admin });
  assert.equal(Number(detail.data.outstanding), 309000);
  assert.deepEqual(
    detail.data.installments.map((row) => row.status),
    ['pending', 'pending', 'pending'],
  );
  assert.equal(
    Number(
      (await api('/api/finance', { token: tokens.admin })).data.loans.find((row) => row.id === id)
        .collected,
    ),
    0,
  );
  await assert.rejects(
    fixturePool.query('UPDATE finance_receipt_reversals SET reason=$2 WHERE id=$1', [
      reversed.data.id,
      'Change',
    ]),
    /Finance ledger entries cannot be changed or deleted/,
  );
  await assert.rejects(
    fixturePool.query('DELETE FROM finance_receipt_reversals WHERE id=$1', [reversed.data.id]),
    /Finance ledger entries cannot be changed or deleted/,
  );
});
