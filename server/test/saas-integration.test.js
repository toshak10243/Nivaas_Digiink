import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { createServer } from 'node:net';
import { request as httpRequest } from 'node:http';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import pg from 'pg';
import bcrypt from 'bcryptjs';
import { assertDedicatedIntegrationDatabase } from './lib/integration-db.js';
import { acceptTwoTenants } from './lib/two-tenant-acceptance.js';

const urls = [
  process.env.TEST_SAAS_MASTER_URL,
  process.env.TEST_SAAS_A_URL,
  process.env.TEST_SAAS_B_URL,
];
const cwd = fileURLToPath(new URL('..', import.meta.url));
const exec = promisify(execFile);
const domain = 'nivaas.test';

test('two builders and the platform use separate hosts, sessions, records and files', async (t) => {
  if (urls.every((url) => !url))
    return t.skip('Run npm run test:integration:local to create the three test databases');
  const names = urls.map(assertDedicatedIntegrationDatabase);
  assert.ok(names.every(Boolean));
  assert.equal(new Set(names).size, 3);
  const clients = urls.map((connectionString) => new pg.Pool({ connectionString, max: 2 }));
  const [master, a, b] = clients;
  const uploadDir = await mkdtemp(path.join(os.tmpdir(), 'nivaas-tenant-test-'));
  let server;
  const managedFixtures = new Set();
  const adminUrl = new URL(urls[1]);
  adminUrl.pathname = '/postgres';
  const root = new pg.Pool({ connectionString: adminUrl.href, max: 1 });
  t.after(async () => {
    if (server?.exitCode === null && server.signalCode === null) {
      const exited = once(server, 'exit');
      server.kill();
      await exited;
    }
    for (const name of managedFixtures) {
      assert.match(name, /^nivaas_t_[a-f0-9]{32}$/);
      await root.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    }
    await root.end();
    await Promise.all(clients.map((client) => client.end()));
    await rm(uploadDir, { force: true, recursive: true });
  });
  const [masterSchema, tenantSchema] = await Promise.all(
    ['master-schema.sql', 'schema.sql'].map((file) =>
      readFile(new URL('../db/' + file, import.meta.url), 'utf8'),
    ),
  );
  await Promise.all([master.query(masterSchema), a.query(tenantSchema), b.query(tenantSchema)]);
  const password = 'TenantFixture123!';
  const hash = await bcrypt.hash(password, 4);
  const email = 'builder@example.test';
  async function seed(db, name) {
    const org = (await db.query('INSERT INTO orgs (name) VALUES ($1) RETURNING id', [name])).rows[0]
      .id;
    const file = randomUUID() + '.png';
    const avatar = 'private/' + org + '/' + file;
    for (const [directory, content] of [
      [path.join(uploadDir, 'private', org), name + ' avatar'],
      [path.join(uploadDir, org), name + ' public'],
    ]) {
      await mkdir(directory, { recursive: true });
      await writeFile(path.join(directory, file), content);
    }
    await db.query(
      "INSERT INTO users (org_id,role,name,email,password_hash,profile) VALUES ($1,'admin',$2,$3,$4,$5)",
      [org, name + ' owner', email, hash, { avatar_path: avatar }],
    );
    const project = (
      await db.query('INSERT INTO projects (org_id,name) VALUES ($1,$2) RETURNING id', [
        org,
        name + ' project',
      ])
    ).rows[0].id;
    const asset = name.toLowerCase();
    await db.query(
      `INSERT INTO wa_numbers (org_id,phone_number_id,waba_id,access_token) VALUES ($1,$2,'fixture-waba','fixture')`,
      [org, asset + '-wa'],
    );
    await db.query(
      `INSERT INTO meta_pages (org_id,page_id,instagram_account_id,access_token) VALUES ($1,$2,$3,'fixture')`,
      [org, asset + '-page', asset + '-ig'],
    );
    const unit = (
      await db.query(
        `INSERT INTO units (project_id,unit_no,floor,status,hold_until)
      VALUES ($1,'101',1,'hold',now() - interval '1 minute') RETURNING id`,
        [project],
      )
    ).rows[0].id;
    const lead = (
      await db.query(
        `INSERT INTO leads (org_id,project_id,name,phone,whatsapp_consent)
      VALUES ($1,$2,'Visit reminder fixture','919923450010','opted_in') RETURNING id`,
        [org, project],
      )
    ).rows[0].id;
    const visit = (
      await db.query(
        `INSERT INTO site_visits (org_id,lead_id,project_id,scheduled_at)
      VALUES ($1,$2,$3,now() + interval '48 hours' - interval '2 seconds') RETURNING id`,
        [org, lead, project],
      )
    ).rows[0].id;
    const buyer = (
      await db.query(
        `INSERT INTO users (org_id,role,name,email,password_hash)
      VALUES ($1,'customer','Buyer fixture','buyer@example.test',$2) RETURNING id`,
        [org, hash],
      )
    ).rows[0].id;
    const booked = (
      await db.query(
        `INSERT INTO units (project_id,unit_no,floor,status)
      VALUES ($1,'102',1,'booked') RETURNING id`,
        [project],
      )
    ).rows[0].id;
    await db.query(
      `INSERT INTO bookings (org_id,unit_id,lead_id,customer_id,deal_value,schedule)
      VALUES ($1,$2,$3,$4,100000,jsonb_build_array(jsonb_build_object('milestone','Fixture payment','amount',20000,'due',CURRENT_DATE::text)))`,
      [org, booked, lead, buyer],
    );
    return { org, project, unit, visit, buyer, upload: '/uploads/' + org + '/' + file };
  }
  const [alpha, beta] = await Promise.all([seed(a, 'Alpha'), seed(b, 'Beta')]);
  await b.query('ALTER TABLE leads DROP COLUMN followup_at');
  await master.query('INSERT INTO super_admins (name,email,password_hash) VALUES ($1,$2,$3)', [
    'Platform admin',
    'platform@example.test',
    hash,
  ]);
  const expiry = new Date(Date.now() + 10 * 86_400_000).toISOString();
  await master.query(
    `INSERT INTO tenants (name,slug,db_name,admin_email,admin_name,subscription_ends_at,custom_domain)
    VALUES ('Beta','beta',$1,$2,'Beta owner',$3,'crm.beta.test')`,
    [names[2], email, expiry],
  );

  const env = {
    ...process.env,
    NODE_ENV: 'test',
    DATABASE_URL: urls[1],
    MASTER_DATABASE_URL: urls[0],
    BASE_DOMAIN: domain,
    SAAS_MODE: 'true',
    SAAS_DEFAULT_TENANT: '',
    UPLOAD_DIR: uploadDir,
    PUBLIC_URL: 'https://' + domain,
    JWT_SECRET: 'tenant-test-secret-at-least-32-chars',
  };
  const register = () =>
    exec(
      process.execPath,
      ['src/scripts/register-existing-tenant.js', 'alpha', email, 'yearly', expiry],
      { cwd, env },
    );
  await register();
  assert.match((await register()).stdout, /already registered/);
  assert.equal((await a.query('SELECT count(*)::int AS count FROM orgs')).rows[0].count, 1);
  const tenants = (await master.query('SELECT id,slug FROM tenants')).rows;
  assert.equal(tenants.length, 2);
  const alphaTenant = tenants.find((row) => row.slug === 'alpha');
  await master.query("UPDATE tenants SET subscription_status='pending_verification' WHERE id=$1", [
    alphaTenant.id,
  ]);
  await a.query(
    "INSERT INTO users (org_id,role,name,email,password_hash) VALUES ($1,'sales','Sales fixture','sales@example.test',$2)",
    [alpha.org, hash],
  );

  const listener = createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address();
  await new Promise((resolve) => listener.close(resolve));
  const signingSecret = 'saas-fixture-signing-secret';
  const serverEnv = {
    ...env,
    PORT: String(port),
    SMTP_HOST: '',
    SMTP_USER: '',
    MAIL_HOST: '',
    MAIL_USER: '',
    META_APP_SECRET: signingSecret,
    WHATSAPP_WEBHOOK_ENABLED: 'true',
    WA_VISIT_REMINDER_TEMPLATE: 'integration_visit_reminder',
    WA_VISIT_REMINDER_TEMPLATE_LANG: 'en',
  };
  server = spawn(
    process.execPath,
    ['--import', './test/lib/preload-workflow-providers.js', 'src/index.js'],
    { cwd, env: serverEnv },
  );
  let logs = '';
  server.stdout.on('data', (chunk) => {
    logs += chunk;
  });
  server.stderr.on('data', (chunk) => {
    logs += chunk;
  });

  const request = (
    host,
    route,
    { method = 'GET', body, rawBody, token, binary = false, headers = {} } = {},
  ) =>
    new Promise((resolve, reject) => {
      // Connect to loopback while preserving the Host header that a reverse proxy would forward.
      const outgoing = httpRequest(
        {
          hostname: '127.0.0.1',
          port,
          path: route,
          method,
          headers: {
            host,
            ...(body && { 'content-type': 'application/json' }),
            ...(token && { authorization: 'Bearer ' + token }),
            ...headers,
          },
        },
        (response) => {
          const chunks = [];
          response.on('data', (chunk) => {
            chunks.push(chunk);
          });
          response.on('error', reject);
          response.on('end', () => {
            try {
              const bytes = Buffer.concat(chunks);
              const data = binary
                ? bytes
                : response.headers['content-type']?.includes('application/json')
                  ? JSON.parse(bytes.toString())
                  : bytes.toString();
              resolve({ status: response.statusCode, data, headers: response.headers });
            } catch (error) {
              reject(error);
            }
          });
        },
      );
      outgoing.on('error', reject);
      outgoing.end(rawBody ?? (body && JSON.stringify(body)));
    });
  let ready = false;
  for (let i = 0; i < 100 && server.exitCode === null; i += 1) {
    try {
      ready = (await request(domain, '/health/ready')).status === 200;
    } catch {}
    if (ready) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(ready, logs);
  assert.equal(
    (
      await b.query(`SELECT count(*)::int AS n FROM information_schema.columns
    WHERE table_schema='public' AND table_name='leads' AND column_name='followup_at'`)
    ).rows[0].n,
    1,
  );
  const aHost = 'alpha.' + domain;
  const bHost = 'beta.' + domain;
  const adminHost = 'admin.' + domain;
  const login = (host, loginEmail = email, route = '/auth/login') =>
    request(host, route, { method: 'POST', body: { email: loginEmail, password } });
  const authA = await login(aHost);
  const authB = await login(bHost);
  assert.equal(authA.status, 200, JSON.stringify(authA.data));
  assert.equal(authB.status, 200, JSON.stringify(authB.data));
  const tokenA = authA.data.token;
  const tokenB = authB.data.token;
  async function waitFor(read, expected) {
    let result;
    for (let i = 0; i < 100; i += 1) {
      result = await read();
      if (result === expected) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(result, expected, logs);
  }
  const completedJobs = async (db, fixture) =>
    (
      await db.query(
        `SELECT count(*)::int AS n FROM units u
    JOIN visit_reminder_deliveries r ON r.org_id=$3 WHERE u.id=$1 AND u.status='available'
      AND r.visit_id=$2 AND r.hours_before=48 AND r.status='accepted'
      AND EXISTS (SELECT 1 FROM notifications WHERE org_id=$3 AND user_id=$4 AND kind='payment')`,
        [fixture.unit, fixture.visit, fixture.org, fixture.buyer],
      )
    ).rows[0].n;
  await Promise.all([
    waitFor(() => completedJobs(a, alpha), 1),
    waitFor(() => completedJobs(b, beta), 1),
  ]);

  const integrationA = (await request(aHost, '/api/integrations', { token: tokenA })).data;
  const integrationB = (await request(bHost, '/api/integrations', { token: tokenB })).data;
  assert.equal(integrationA.whatsapp.webhook_url, `https://${aHost}/webhooks/whatsapp`);
  assert.equal(integrationB.meta.webhook_url, 'https://crm.beta.test/webhooks/meta');
  assert.equal(integrationB.meta.shared_webhook_url, `https://${domain}/webhooks/meta`);
  const leadSathi = (host, settings, phone) => {
    const url = new URL(settings.leadsathi.webhook_url);
    return request(host, url.pathname, {
      method: 'POST',
      headers: { 'x-nivaas-secret': url.searchParams.get('secret') },
      body: { event: 'new_lead', lead: { name: 'LeadSathi tenant fixture', phone } },
    });
  };
  assert.equal((await leadSathi(aHost, integrationB, '919923450085')).status, 401);
  assert.equal((await leadSathi('crm.beta.test', integrationB, '919923450085')).status, 200);
  assert.equal((await leadSathi(domain, integrationA, '919923450084')).status, 200);

  const signed = (host, channel, body, signature) =>
    request(host, '/webhooks/' + channel, {
      method: 'POST',
      body,
      headers: {
        'x-hub-signature-256':
          signature ||
          'sha256=' +
            createHmac('sha256', signingSecret).update(JSON.stringify(body)).digest('hex'),
      },
    });
  const whatsappChange = (asset, id, from) => ({
    value: {
      metadata: { phone_number_id: asset + '-wa' },
      messages: [{ id, from, type: 'text', text: { body: 'Tenant WhatsApp fixture' } }],
    },
  });
  const mixed = {
    entry: [
      {
        changes: [
          whatsappChange('alpha', 'fixture-wa-a', '919923450081'),
          whatsappChange('beta', 'fixture-wa-b', '919923450082'),
        ],
      },
    ],
  };
  assert.equal((await signed(domain, 'whatsapp', mixed, 'sha256=invalid')).status, 401);
  assert.equal((await signed(domain, 'whatsapp', mixed)).status, 200);
  assert.equal(
    (
      await signed(bHost, 'whatsapp', {
        entry: [{ changes: [whatsappChange('alpha', 'wrong-host-wa', '919923450080')] }],
      })
    ).status,
    200,
  );
  const reminderStatus = async (db, fixture) =>
    (
      await db.query(
        `SELECT status, external_id FROM visit_reminder_deliveries
    WHERE visit_id=$1 AND hours_before=48`,
        [fixture.visit],
      )
    ).rows[0];
  const delivery = (asset, id) => ({
    entry: [
      {
        changes: [
          {
            value: {
              metadata: { phone_number_id: asset + '-wa' },
              statuses: [{ id, status: 'delivered' }],
            },
          },
        ],
      },
    ],
  });
  const alphaReminder = await reminderStatus(a, alpha);
  assert.equal(
    (await signed(domain, 'whatsapp', delivery('beta', alphaReminder.external_id))).status,
    200,
  );
  assert.equal((await reminderStatus(a, alpha)).status, 'accepted');
  assert.equal((await reminderStatus(b, beta)).status, 'accepted');
  assert.equal(
    (await signed(domain, 'whatsapp', delivery('alpha', alphaReminder.external_id))).status,
    200,
  );
  await waitFor(async () => (await reminderStatus(a, alpha)).status, 'delivered');
  const metaMessage = (account, id) => ({
    id: account,
    messaging: [
      { sender: { id: 'tenant-meta-contact' }, message: { mid: id, text: 'Tenant Meta fixture' } },
    ],
  });
  assert.equal(
    (
      await signed(domain, 'meta', {
        object: 'page',
        entry: [
          {
            id: 'alpha-page',
            changes: [
              {
                field: 'leadgen',
                value: { page_id: 'alpha-page', leadgen_id: 'tenant-test-lead-ad' },
              },
            ],
          },
          metaMessage('beta-page', 'fixture-msg-b'),
        ],
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await signed(domain, 'meta', {
        object: 'instagram',
        entry: [metaMessage('alpha-ig', 'fixture-ig-a')],
      })
    ).status,
    200,
  );
  const externalIds = async (db, channel) =>
    (
      await db.query(
        channel === 'whatsapp'
          ? `SELECT ext_id AS id FROM chat_messages WHERE ext_id LIKE 'fixture-wa-%' OR ext_id='wrong-host-wa' ORDER BY id`
          : `SELECT external_id AS id FROM meta_messages WHERE external_id LIKE 'fixture-%' ORDER BY id`,
      )
    ).rows
      .map((row) => row.id)
      .join(',');
  await Promise.all([
    waitFor(() => externalIds(a, 'whatsapp'), 'fixture-wa-a'),
    waitFor(() => externalIds(b, 'whatsapp'), 'fixture-wa-b'),
    waitFor(() => externalIds(a, 'meta'), 'fixture-ig-a'),
    waitFor(() => externalIds(b, 'meta'), 'fixture-msg-b'),
  ]);
  const leadSources = async (db) =>
    (
      await db.query(
        `SELECT source,phone FROM leads WHERE source IN ('leadsathi','meta_lead_ads') ORDER BY source`,
      )
    ).rows;
  assert.deepEqual(await leadSources(a), [
    { source: 'leadsathi', phone: '919923450084' },
    { source: 'meta_lead_ads', phone: '919923450086' },
  ]);
  assert.deepEqual(await leadSources(b), [{ source: 'leadsathi', phone: '919923450085' }]);
  const me = (host, token, headers) => request(host, '/api/me', { token, headers });
  assert.equal((await me(aHost, tokenA)).data.org.name, 'Alpha');
  assert.equal((await me(bHost, tokenB)).data.org.name, 'Beta');
  assert.equal((await me('crm.beta.test', tokenB)).data.org.name, 'Beta');
  assert.equal((await me(bHost, tokenA)).data.code, 'AUTH_REQUIRED');
  assert.equal((await me(aHost, tokenB)).status, 401);
  assert.equal(
    (await me(bHost, tokenB, { 'x-forwarded-host': aHost, 'x-tenant-slug': 'alpha' })).data.org
      .name,
    'Beta',
  );
  assert.equal(
    (
      await request(bHost, '/auth/refresh', {
        method: 'POST',
        body: { refreshToken: authA.data.refreshToken },
      })
    ).status,
    401,
  );
  assert.equal(
    (
      await request(aHost, '/auth/refresh', {
        method: 'POST',
        body: { refreshToken: authA.data.refreshToken },
      })
    ).status,
    200,
  );
  assert.equal((await me(domain, tokenA)).status, 404);
  assert.equal((await me('missing.' + domain, tokenA)).status, 404);

  assert.equal((await login(adminHost)).status, 404);
  assert.equal((await login(aHost, 'platform@example.test', '/api/superadmin/login')).status, 404);
  const platform = await login(adminHost, 'platform@example.test', '/api/superadmin/login');
  assert.equal(platform.status, 200, JSON.stringify(platform.data));
  assert.equal(
    (await request(adminHost, '/api/superadmin/tenants', { token: platform.data.token })).status,
    200,
  );
  assert.equal(
    (await request(adminHost, '/api/superadmin/tenants', { token: tokenA })).status,
    401,
  );
  assert.equal(
    (await request(adminHost, `/api/superadmin/me?token=${platform.data.token}`)).status,
    401,
  );
  assert.equal((await me(aHost, platform.data.token)).status, 401);
  assert.equal((await request(aHost, '/auth/setup', { method: 'POST', body: {} })).status, 403);

  const share = await request(aHost, '/api/share', {
    method: 'POST',
    token: tokenA,
    body: { project_id: alpha.project },
  });
  assert.equal(share.status, 200);
  assert.equal(share.data.url, `https://${aHost}/s/${share.data.token}`);
  assert.equal((await request(aHost, '/p/' + share.data.token)).status, 200);
  assert.equal((await request(bHost, '/p/' + share.data.token)).status, 404);
  const betaShare = await request(bHost, '/api/share', {
    method: 'POST',
    token: tokenB,
    body: { project_id: beta.project },
  });
  assert.equal(betaShare.data.url, `https://crm.beta.test/s/${betaShare.data.token}`);
  assert.equal((await request('crm.beta.test', '/p/' + betaShare.data.token)).status, 200);
  assert.equal((await request(aHost, '/p/' + betaShare.data.token)).status, 404);
  assert.equal((await request(aHost, alpha.upload)).data, 'Alpha public');
  const foreignUpload = await request(bHost, alpha.upload);
  assert.equal(foreignUpload.status, 404);
  assert.equal((await request(bHost, beta.upload)).data, 'Beta public');
  const avatar = (await me(aHost, tokenA)).data.user.profile.avatar_url;
  assert.equal((await request(aHost, avatar)).data, 'Alpha avatar');
  assert.equal((await request(bHost, avatar)).status, 404);
  assert.equal((await request(adminHost, avatar)).status, 404);

  const platformToken = platform.data.token;
  const manage = (route, method = 'GET', body) =>
    request(adminHost, '/api/superadmin' + route, { token: platformToken, method, body });
  const billing = (route, token = tokenA, host = aHost) =>
    request(host, '/api/billing' + route, { token });
  assert.equal(
    (await billing('/status')).data.subscription_status,
    'active',
    'legacy pending review must not lock an active plan',
  );
  const sales = await login(aHost, 'sales@example.test');
  assert.equal(sales.status, 200);
  assert.equal((await billing('/status', sales.data.token)).data.payment_methods, null);
  assert.equal((await billing('/history', sales.data.token)).status, 403);
  assert.equal((await billing('/plans', sales.data.token)).status, 403);
  assert.equal(
    (
      await manage('/settings', 'PUT', {
        upi_id: 'fixture@bank',
        bank_name: 'Test Bank',
        account_name: 'Nivaas Fixture',
        account_number: '1234567890',
        ifsc_code: 'TEST0123456',
        payment_details_verified: true,
      })
    ).status,
    200,
  );
  assert.equal(
    (await manage('/plans/professional', 'PUT', { price: 23950, duration_days: 180 })).status,
    200,
  );
  const plan = (await billing('/plans')).data.plans.find((item) => item.id === 'professional');
  assert.deepEqual([plan.price, plan.durationDays], [23950, 180]);

  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jU1sAAAAASUVORK5CYII=',
    'base64',
  );
  const submit = async (fields = {}, token = tokenA, host = aHost, bytes = png) => {
    const boundary = 'nivaas-billing-' + randomUUID();
    const values = {
      plan_type: 'half_yearly',
      amount: '23950',
      duration_days: '180',
      payment_mode: 'upi',
      utr_number: 'BILLFIX001',
      ...fields,
    };
    const form = Object.entries(values).map(([key, val]) =>
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${val}\r\n`,
      ),
    );
    form.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="screenshot"; filename="receipt.png"\r\nContent-Type: image/png\r\n\r\n`,
      ),
      bytes,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    );
    const rawBody = Buffer.concat(form);
    return request(host, '/api/billing/submit-proof', {
      token,
      method: 'POST',
      rawBody,
      headers: {
        'content-type': 'multipart/form-data; boundary=' + boundary,
        'content-length': rawBody.length,
      },
    });
  };
  assert.equal((await submit({}, sales.data.token)).status, 403);
  assert.equal((await submit({ amount: '1' })).status, 409);
  assert.equal((await submit({}, tokenA, aHost, Buffer.from('invalid PNG'))).status, 400);
  const submissions = (await Promise.all([submit(), submit()])).sort(
    (left, right) => left.status - right.status,
  );
  assert.equal(submissions[0].status, 201, JSON.stringify(submissions[0].data));
  assert.equal(submissions[1].status, 409);
  const payment = submissions[0].data.payment;
  assert.deepEqual(
    [payment.plan_type, payment.amount, payment.duration_days],
    ['professional', 23950, 180],
  );
  assert.equal(payment.screenshot_url, undefined);
  assert.equal((await billing('/status')).data.pending_payment.id, payment.id);
  assert.equal((await billing('/status')).data.is_expired, false);
  assert.equal(
    (
      await request(aHost, '/api/leads', {
        method: 'POST',
        token: tokenA,
        body: { name: 'Active during review', phone: '919923450011' },
      })
    ).status,
    200,
  );
  const rawReceipt = (
    await master.query('SELECT screenshot_url FROM subscription_payments WHERE id=$1', [payment.id])
  ).rows[0].screenshot_url;
  assert.match(rawReceipt, /^private\/payment-proofs\//);
  assert.equal((await request(aHost, '/uploads/' + rawReceipt)).status, 404);
  assert.equal((await request(aHost, payment.receipt_url)).status, 401);
  assert.equal(
    (await request(aHost, payment.receipt_url, { token: sales.data.token })).status,
    403,
  );
  assert.equal((await request(bHost, payment.receipt_url, { token: tokenB })).status, 404);
  const ownerReceipt = await request(aHost, payment.receipt_url, { token: tokenA });
  assert.equal(ownerReceipt.status, 200);
  assert.equal(ownerReceipt.headers['cache-control'], 'private, no-store');
  assert.equal(ownerReceipt.headers['cross-origin-resource-policy'], 'same-origin');
  assert.equal(ownerReceipt.headers['content-type'], 'image/png');
  const platformReceipt = '/files/payment-proof/' + payment.id;
  assert.equal((await manage(platformReceipt)).status, 200);
  assert.equal(
    (await request(adminHost, '/api/superadmin/files/payment-proof/' + payment.id)).status,
    401,
  );
  const adminLogin = () => login(adminHost, 'platform@example.test', '/api/superadmin/login');
  const sessionRequest = (route, token, method) =>
    request(adminHost, '/api/superadmin' + route, { token, method });
  const anotherSession = (await adminLogin()).data.token;
  assert.equal((await sessionRequest('/logout', anotherSession, 'POST')).status, 204);
  assert.equal((await sessionRequest(platformReceipt, anotherSession)).status, 401);
  const legacyFolder = path.join(uploadDir, 'payment-proofs');
  const legacyFile = path.basename(rawReceipt);
  await mkdir(legacyFolder);
  await writeFile(path.join(legacyFolder, legacyFile), png);
  await master.query('UPDATE subscription_payments SET screenshot_url=$2 WHERE id=$1', [
    payment.id,
    '/uploads/payment-proofs/' + legacyFile,
  ]);
  assert.equal((await manage(platformReceipt)).status, 200);
  assert.equal((await request(aHost, '/uploads/payment-proofs/' + legacyFile)).status, 404);
  await master.query('UPDATE subscription_payments SET screenshot_url=$2 WHERE id=$1', [
    payment.id,
    rawReceipt.replace(alphaTenant.id, randomUUID()),
  ]);
  assert.equal(
    (await manage(platformReceipt)).status,
    404,
    'a receipt key must belong to the payment workspace',
  );
  await master.query('UPDATE subscription_payments SET screenshot_url=$2 WHERE id=$1', [
    payment.id,
    rawReceipt,
  ]);

  // Change the catalog after payment submission. The paid duration is already locked in.
  assert.equal((await manage('/plans/professional', 'PUT', { duration_days: 200 })).status, 200);
  const approvePath = '/payments/' + payment.id + '/approve';
  const expiryOf = async () =>
    (
      await master.query('SELECT subscription_ends_at FROM tenants WHERE id=$1', [alphaTenant.id])
    ).rows[0].subscription_ends_at.getTime();
  const priorExpiry = await expiryOf();
  await master.query(
    `ALTER TABLE subscription_payments ADD CONSTRAINT fixture_no_approval CHECK (id<>'${payment.id}' OR status<>'approved')`,
  );
  try {
    assert.equal((await manage(approvePath, 'POST')).status, 500);
    assert.equal(await expiryOf(), priorExpiry, 'tenant extension must roll back');
    assert.equal((await billing('/status')).data.pending_payment.id, payment.id);
  } finally {
    await master.query('ALTER TABLE subscription_payments DROP CONSTRAINT fixture_no_approval');
  }
  const approvals = await Promise.all([manage(approvePath, 'POST'), manage(approvePath, 'POST')]);
  assert.deepEqual(
    approvals.map((item) => item.status),
    [200, 200],
  );
  assert.equal(approvals.filter((item) => item.data.alreadyReviewed).length, 1);
  assert.equal(await expiryOf(), priorExpiry + 180 * 86_400_000);
  assert.equal((await billing('/status')).data.pending_payment, null);
  assert.equal(
    (await manage('/payments/' + payment.id + '/reject', 'POST', { notes: 'Too late' })).status,
    409,
  );

  await master.query(
    "UPDATE tenants SET subscription_ends_at=now()-interval '1 day' WHERE slug='beta'",
  );
  const expiredProof = await submit(
    { duration_days: '200', utr_number: 'BILLFIX002' },
    tokenB,
    bHost,
  );
  assert.equal(expiredProof.status, 201);
  assert.equal((await billing('/status', tokenB, bHost)).data.is_expired, true);
  assert.equal(
    (
      await request(bHost, '/api/leads', {
        method: 'POST',
        token: tokenB,
        body: { name: 'Expired', phone: '919923450012' },
      })
    ).status,
    402,
  );
  const rejectPath = '/payments/' + expiredProof.data.payment.id + '/reject';
  const rejection = await manage(rejectPath, 'POST', {
    notes: 'Receipt needs a clearer reference',
  });
  assert.equal(rejection.status, 200);
  const history = await billing('/history', tokenB, bHost);
  assert.equal(history.data.payments[0].review_notes, 'Receipt needs a clearer reference');
  assert.equal(
    (await manage('/payments/' + expiredProof.data.payment.id + '/approve', 'POST')).status,
    409,
  );

  const suspended = await request(adminHost, '/api/superadmin/tenants/' + alphaTenant.id, {
    method: 'PATCH',
    token: platform.data.token,
    body: { status: 'suspended' },
  });
  assert.equal(suspended.status, 200);
  assert.equal((await me(aHost, tokenA)).status, 403);
  assert.equal((await me(bHost, tokenB)).status, 200);

  const unclaimed = 'nivaas_t_' + randomUUID().replaceAll('-', '');
  await root.query(`CREATE DATABASE "${unclaimed}"`);
  managedFixtures.add(unclaimed);
  await root.query(`COMMENT ON DATABASE "${unclaimed}" IS 'unrelated-fixture'`);
  const collision = (
    await master.query(
      `INSERT INTO tenants
    (name,slug,db_name,admin_email,admin_name,subscription_status,provisioning_state,managed_database,provisioning_duration_days)
    VALUES ('Collision fixture','collision-fixture',$1,'collision@example.test','Fixture owner','suspended','failed',true,7) RETURNING id`,
      [unclaimed],
    )
  ).rows[0];
  const resumed = await manage('/tenants/' + collision.id + '/retry', 'POST');
  const retryReservation = (
    await master.query('SELECT db_name FROM tenants WHERE id=$1', [collision.id])
  ).rows[0];
  managedFixtures.add(retryReservation.db_name);
  assert.equal(resumed.status, 200, JSON.stringify(resumed.data.error || logs.slice(-2000)));
  assert.notEqual(resumed.data.tenant.db_name, unclaimed);
  const marker = await root.query(
    "SELECT shobj_description(oid,'pg_database') AS marker FROM pg_database WHERE datname=$1",
    [unclaimed],
  );
  assert.equal(marker.rows[0].marker, 'unrelated-fixture');

  const signup = {
    name: 'Managed Tenant',
    slug: 'managed-tenant',
    adminEmail: 'managed@example.test',
    durationDays: 7,
  };
  const [create, duplicate] = (
    await Promise.all([manage('/tenants', 'POST', signup), manage('/tenants', 'POST', signup)])
  ).sort((left, right) => right.status - left.status);
  const reserved = (await master.query('SELECT * FROM tenants WHERE slug=$1', [signup.slug]))
    .rows[0];
  if (reserved?.managed_database) managedFixtures.add(reserved.db_name);
  assert.equal(create.status, 201, JSON.stringify(create.data.error || logs.slice(-2000)));
  assert.equal(duplicate.status, 200);
  assert.equal(duplicate.data.alreadyProvisioned, true);
  assert.equal(duplicate.data.tempPassword, undefined);
  assert.equal(duplicate.data.tenant.id, reserved.id);
  const resource = '/tenants/' + reserved.id;
  const managedDatabase = new URL(urls[1]);
  managedDatabase.pathname = '/' + reserved.db_name;
  const managed = new pg.Client({ connectionString: managedDatabase.href });
  await managed.connect();
  try {
    // Simulate interruption after seeding and before publishing the workspace as ready.
    await master.query(
      "UPDATE tenants SET provisioning_state='failed', subscription_status='suspended' WHERE id=$1",
      [reserved.id],
    );
    assert.equal((await login(signup.slug + '.' + domain, signup.adminEmail)).status, 503);
    const retry = await manage(resource + '/retry', 'POST');
    assert.equal(retry.status, 200, JSON.stringify(retry.data.error || logs.slice(-2000)));
    assert.equal(retry.data.tenant.db_name, reserved.db_name);
    assert.equal(
      (
        await managed.query(
          'SELECT (SELECT count(*)::int FROM orgs) AS orgs, (SELECT count(*)::int FROM users) AS users',
        )
      ).rows[0].orgs,
      1,
    );
    assert.equal((await managed.query('SELECT count(*)::int AS n FROM users')).rows[0].n, 1);
    assert.equal(
      (
        await request(signup.slug + '.' + domain, '/auth/login', {
          method: 'POST',
          body: { email: signup.adminEmail, password: retry.data.tempPassword },
        })
      ).status,
      200,
    );
  } finally {
    await managed.end();
  }

  const confirmation = { slug: signup.slug, backup_ref: 'fixture-backup-verified' };
  assert.equal((await manage(resource, 'DELETE')).status, 409);
  assert.equal((await manage(resource, 'PATCH', { status: 'suspended' })).status, 200);
  const scheduled = await manage(resource, 'DELETE');
  assert.equal(scheduled.status, 202);
  assert.equal(scheduled.data.tenant.deletion_state, 'scheduled');
  assert.equal((await manage(resource + '/deletion/finalize', 'POST', confirmation)).status, 409);
  assert.equal((await manage(resource, 'PATCH', { status: 'active' })).status, 409);
  const canceled = await manage(resource + '/deletion/cancel', 'POST');
  assert.equal(canceled.status, 200);
  assert.equal(canceled.data.tenant.subscription_status, 'suspended');
  assert.equal((await manage(resource, 'DELETE')).status, 202);
  await master.query("UPDATE tenants SET delete_after=now()-interval '1 second' WHERE id=$1", [
    reserved.id,
  ]);
  assert.equal(
    (await manage(resource + '/deletion/finalize', 'POST', { ...confirmation, slug: 'wrong-slug' }))
      .status,
    400,
  );
  const deleted = await manage(resource + '/deletion/finalize', 'POST', confirmation);
  assert.equal(deleted.status, 200, JSON.stringify(deleted.data));
  assert.equal(deleted.data.database_removed, true);
  assert.equal(deleted.data.tenant.deletion_state, 'deleted');
  assert.equal(
    (await root.query('SELECT datname FROM pg_database WHERE datname=$1', [reserved.db_name]))
      .rowCount,
    0,
  );
  assert.equal((await login(signup.slug + '.' + domain, signup.adminEmail)).status, 404);
  assert.equal((await manage(resource + '/deletion/finalize', 'POST', confirmation)).status, 200);
  const imported = '/tenants/' + alphaTenant.id;
  assert.equal((await manage(imported, 'DELETE')).status, 202);
  await master.query("UPDATE tenants SET delete_after=now()-interval '1 second' WHERE id=$1", [
    alphaTenant.id,
  ]);
  const retired = await manage(imported + '/deletion/finalize', 'POST', {
    slug: 'alpha',
    backup_ref: 'fixture-backup',
  });
  assert.equal(retired.status, 200);
  assert.equal(retired.data.database_removed, false);
  assert.equal(
    (await a.query('SELECT name FROM orgs WHERE id=$1', [alpha.org])).rows[0].name,
    'Alpha',
  );
  assert.equal((await me(bHost, tokenB)).status, 200);

  if (process.env.TEST_SAAS_ACCEPTANCE === '1') {
    await t.test('two newly provisioned builders operate and recover independently', (subtest) =>
      acceptTwoTenants(subtest, {
        domain,
        request,
        manage,
        signed,
        leadSathi,
        submit,
        png,
        root,
        master,
        managedFixtures,
        uploadDir,
        masterUrl: urls[0],
        tenantUrl: urls[1],
        adminLogin,
        waitFor,
        cwd,
        serverEnv,
      }),
    );
  }

  const expiredSession = (await adminLogin()).data.token;
  await master.query(
    `UPDATE super_admin_sessions SET expires_at=now()-interval '1 second' WHERE token_hash=$1`,
    [createHash('sha256').update(expiredSession).digest('hex')],
  );
  assert.equal((await sessionRequest('/me', expiredSession)).status, 401);
  const platformId = platform.data.superAdmin.id;
  await master.query('UPDATE super_admins SET active=false WHERE id=$1', [platformId]);
  assert.equal((await manage(platformReceipt)).status, 401);
  assert.equal((await adminLogin()).status, 401);
  await master.query('UPDATE super_admins SET active=true WHERE id=$1', [platformId]);
  assert.equal(
    (await manage('/tenants')).status,
    401,
    'reactivation must not restore an old session',
  );
  const rotatedSession = (await adminLogin()).data.token;
  assert.equal((await sessionRequest('/me', rotatedSession)).status, 200);
  await master.query('UPDATE super_admins SET password_hash=$2 WHERE id=$1', [
    platformId,
    await bcrypt.hash('New fixture password', 4),
  ]);
  assert.equal((await sessionRequest('/me', rotatedSession)).status, 401);
});
