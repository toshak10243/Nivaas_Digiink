import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import pg from 'pg';
import { assertDedicatedIntegrationDatabase } from './integration-db.js';

const exec = promisify(execFile);
const hour = 3600_000;
const day = 24 * hour;
const buyerEmail = 'buyer@acceptance.test';
const ownerPassword = 'TenantAcceptance123!';

async function postgresBin() {
  if (process.env.PG_BIN) return process.env.PG_BIN;
  if (process.platform !== 'win32' || !process.env.ProgramFiles) return '';
  const installed = path.join(process.env.ProgramFiles, 'PostgreSQL');
  const versions = await readdir(installed).catch(() => []);
  const latest = versions
    .filter((version) => /^\d+$/.test(version))
    .sort((a, b) => Number(b) - Number(a))[0];
  return latest ? path.join(installed, latest, 'bin') : '';
}

function postgresTools(bin, connection) {
  return async (tool, args, database) => {
    const url = new URL(connection);
    const env = {
      ...process.env,
      PGHOST: url.hostname.replace(/^\[|\]$/g, ''),
      PGPORT: url.port || '5432',
      PGUSER: decodeURIComponent(url.username),
      PGPASSWORD: decodeURIComponent(url.password),
      PGDATABASE: database,
    };
    const executable = process.platform === 'win32' ? tool + '.exe' : tool;
    try {
      await exec(bin ? path.join(bin, executable) : executable, [...args, '--no-password'], {
        env,
      });
    } catch (error) {
      if (error.code === 'ENOENT')
        throw new Error('Install pg_dump and pg_restore or set PG_BIN to their directory.');
      throw error;
    }
  };
}

async function expect(pending, status = 200) {
  const response = await pending;
  assert.equal(response.status, status, response.data?.error || 'Unexpected HTTP status');
  return response.data;
}

export async function acceptTwoTenants(t, context) {
  const {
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
    masterUrl,
    tenantUrl,
    waitFor,
    cwd,
    serverEnv,
  } = context;
  for (const connection of [masterUrl, tenantUrl]) {
    assertDedicatedIntegrationDatabase(connection);
    assert.ok(['localhost', '127.0.0.1', '::1', '[::1]'].includes(new URL(connection).hostname));
  }

  const points = [];
  const pools = [];
  t.after(async () => {
    await Promise.all(pools.map((pool) => pool.end()));
    for (const name of points) {
      assert.match(name, /^nivaas_it_restore_[a-f0-9]{32}_integration$/);
      await root.query('DROP DATABASE IF EXISTS "' + name + '" WITH (FORCE)');
    }
  });
  function poolFor(database, connection = tenantUrl) {
    const url = new URL(connection);
    url.pathname = '/' + database;
    const pool = new pg.Pool({ connectionString: url.href, max: 2 });
    pools.push(pool);
    return pool;
  }

  const tenants = [];
  await t.test('provision both builders and verify CRM and buyer access', async () => {
    for (const label of ['Cedar', 'Maple']) {
      const slug = label.toLowerCase() + '-acceptance';
      const email = slug + '@acceptance.test';
      const setup = await expect(
        manage('/tenants', 'POST', {
          name: label,
          slug,
          adminEmail: email,
          adminName: label + ' owner',
        }),
        201,
      );
      const { id, db_name: database } = setup.tenant;
      assert.match(database, /^nivaas_t_[a-f0-9]{32}$/);
      managedFixtures.add(database);
      assert.equal(setup.tenant.provisioning_state, 'ready');
      const {
        rows: [dbMarker],
      } = await root.query(
        "SELECT shobj_description(oid,'pg_database') AS marker FROM pg_database WHERE datname=$1",
        [database],
      );
      assert.equal(dbMarker.marker, 'nivaas:tenant:' + id);
      const host = slug + '.' + domain;
      const at = (route, opts) => request(host, route, opts);
      const login = (email, password) =>
        at('/auth/login', { method: 'POST', body: { email, password } });
      const initial = await expect(login(email, setup.tempPassword));
      assert.equal(initial.user.must_change_password, true);
      await expect(
        at('/auth/password', {
          method: 'POST',
          token: initial.token,
          body: { current: setup.tempPassword, next: ownerPassword },
        }),
        204,
      );
      const session = await expect(login(email, ownerPassword));
      const token = session.token;
      const api = (route, method = 'GET', body) => at('/api' + route, { token, method, body });
      assert.equal((await expect(api('/me'))).org.name, label);
      const project = await expect(
        api('/projects', 'POST', { name: label + ' Residences', rate_sqft: 4900 }),
      );
      await expect(
        api('/projects/' + project.id, 'PUT', {
          location: label + ' Site Road',
          map_url: 'https://maps.example.test/' + slug,
        }),
      );
      const type = await expect(
        api('/projects/' + project.id + '/unit-types', 'POST', {
          name: '2 BHK',
          bhk: 2,
          carpet_sqft: 800,
          builtup_sqft: 920,
          super_sqft: 1040,
        }),
      );
      const db = poolFor(database);
      const unit = (
        await db.query(
          "INSERT INTO units (project_id,unit_type_id,unit_no,floor) VALUES ($1,$2,'101',1) RETURNING id",
          [project.id, type.id],
        )
      ).rows[0].id;
      const lead = await expect(
        api('/leads', 'POST', {
          name: label + ' buyer',
          phone: '919919120101',
          email: buyerEmail,
          project_id: project.id,
        }),
      );
      const booking = await expect(
        api('/bookings', 'POST', {
          unit_id: unit,
          lead_id: lead.id,
          booking_amount: 50000,
          payment_mode: 'UPI',
        }),
      );
      const buyer = await expect(login(buyerEmail, booking.customer_login.temp_password));
      const portal = await expect(at('/api/portal', { token: buyer.token }));
      assert.deepEqual(
        portal.bookings.map((row) => row.project_name),
        [project.name],
      );
      const share = await expect(api('/share', 'POST', { project_id: project.id }));
      assert.equal(share.url, 'https://' + host + '/s/' + share.token);
      tenants.push({
        id,
        label,
        slug,
        database,
        db,
        token,
        buyer,
        session,
        host,
        at,
        api,
        project,
        lead,
        booking,
        share,
      });
    }
    assert.notEqual(tenants[0].database, tenants[1].database);
    for (const [i, tenant] of tenants.entries()) {
      const other = tenants[1 - i];
      await expect(tenant.at('/api/me', { token: other.token }), 401);
      await expect(tenant.at('/api/portal', { token: other.buyer.token }), 401);
      await expect(
        tenant.at('/auth/refresh', {
          method: 'POST',
          body: { refreshToken: other.session.refreshToken },
        }),
        401,
      );
      await expect(tenant.api('/leads/' + other.lead.id), 404);
      await expect(tenant.api('/bookings/' + other.booking.id), 404);
      await expect(tenant.api('/projects/' + other.project.id), 404);
      await expect(
        tenant.api('/projects/' + other.project.id, 'PUT', { name: 'Cross-tenant edit' }),
        404,
      );
      await expect(tenant.at('/p/' + other.share.token), 404);
      assert.equal(
        (await expect(tenant.at('/p/' + tenant.share.token))).project.name,
        tenant.project.name,
      );
    }
  });
  if (tenants.length !== 2) return;

  const expiry = async (tenant) =>
    (
      await master.query('SELECT subscription_ends_at FROM tenants WHERE id=$1', [tenant.id])
    ).rows[0].subscription_ends_at.getTime();
  await t.test('renew each subscription and keep billing and receipts isolated', async () => {
    await master.query('UPDATE tenants SET subscription_ends_at=$2 WHERE id=$1', [
      tenants[1].id,
      new Date(Date.now() - day),
    ]);
    for (const [i, tenant] of tenants.entries()) {
      const other = tenants[1 - i];
      const prior = await expiry(tenant);
      const otherPrior = await expiry(other);
      const response = await expect(
        submit({ duration_days: '200', utr_number: 'ACCEPTANCE00' + i }, tenant.token, tenant.host),
        201,
      );
      tenant.payment = response.payment;
      const own = await expect(tenant.api('/billing/status'));
      assert.equal(own.pending_payment.id, tenant.payment.id);
      assert.equal(own.is_expired, i === 1);
      await expect(
        tenant.api('/leads', 'POST', { name: 'Subscription write check', phone: '919919120121' }),
        i === 1 ? 402 : 200,
      );
      await expect(other.at(tenant.payment.receipt_url, { token: other.token }), 404);
      assert.deepEqual(
        await expect(tenant.at(tenant.payment.receipt_url, { token: tenant.token, binary: true })),
        png,
      );
      const started = Date.now();
      await expect(manage('/payments/' + tenant.payment.id + '/approve', 'POST'));
      const after = await expiry(tenant);
      const finished = Date.now();
      if (i === 0) assert.equal(after, prior + 200 * day);
      else
        assert.ok(
          after >= started + 200 * day && after <= finished + 200 * day,
          'expired tenant renews from approval time',
        );
      assert.equal(await expiry(other), otherPrior);
      assert.equal((await expect(tenant.api('/billing/status'))).is_expired, false);
      assert.deepEqual(
        (await expect(tenant.api('/billing/history'))).payments.map((row) => row.id),
        [tenant.payment.id],
      );
    }
  });

  await t.test(
    'route all webhook channels and deliver both visit reminders per tenant',
    async () => {
      for (const tenant of tenants) {
        await expect(
          tenant.api('/integrations/whatsapp', 'POST', {
            phone_number_id: tenant.slug + '-wa',
            waba_id: tenant.slug + '-waba',
            access_token: 'test-token',
          }),
        );
        await expect(
          tenant.api('/integrations/meta-pages', 'POST', {
            page_id: tenant.slug + '-page',
            instagram_account_id: tenant.slug + '-ig',
            access_token: 'test-token',
          }),
        );
        const settings = await expect(tenant.api('/integrations'));
        assert.ok((await expect(leadSathi(tenant.host, settings, '919919120141'))).ok);
      }
      const whatsapp = {
        entry: [
          {
            changes: tenants.map((tenant) => ({
              value: {
                metadata: { phone_number_id: tenant.slug + '-wa' },
                messages: [
                  {
                    id: tenant.slug + '-inbound',
                    from: '919919120142',
                    type: 'text',
                    text: { body: tenant.label + ' enquiry' },
                  },
                ],
              },
            })),
          },
        ],
      };
      await expect(signed(domain, 'whatsapp', whatsapp));
      await expect(signed(domain, 'whatsapp', whatsapp));
      const metaEntry = (tenant, suffix) => ({
        id: tenant.slug + suffix,
        messaging: [
          {
            sender: { id: 'acceptance-contact' },
            message: { mid: tenant.slug + suffix, text: tenant.label + ' DM' },
          },
        ],
      });
      await expect(
        signed(domain, 'meta', {
          object: 'page',
          entry: tenants.map((tenant) => ({
            ...metaEntry(tenant, '-page'),
            changes: [
              {
                field: 'leadgen',
                value: { page_id: tenant.slug + '-page', leadgen_id: 'tenant-test-lead-ad' },
              },
            ],
          })),
        }),
      );
      await expect(
        signed(domain, 'meta', {
          object: 'instagram',
          entry: tenants.map((tenant) => metaEntry(tenant, '-ig')),
        }),
      );
      for (const tenant of tenants) {
        await waitFor(
          async () =>
            (await tenant.db.query('SELECT count(*)::int AS n FROM meta_messages')).rows[0].n,
          2,
        );
        const messages = await tenant.db.query(
          'SELECT external_id FROM meta_messages ORDER BY external_id',
        );
        assert.deepEqual(
          messages.rows.map((row) => row.external_id),
          [tenant.slug + '-ig', tenant.slug + '-page'],
        );
        await waitFor(
          async () =>
            (
              await tenant.db.query(
                "SELECT count(*)::int AS n FROM chat_messages WHERE ext_id LIKE '%-inbound'",
              )
            ).rows[0].n,
          1,
        );
        assert.deepEqual(
          (
            await tenant.db.query(
              "SELECT ext_id,body FROM chat_messages WHERE ext_id LIKE '%-inbound'",
            )
          ).rows,
          [{ ext_id: tenant.slug + '-inbound', body: tenant.label + ' enquiry' }],
        );
        assert.deepEqual(
          (
            await tenant.db.query(
              "SELECT source FROM leads WHERE source IN ('meta_lead_ads','leadsathi','whatsapp') ORDER BY source",
            )
          ).rows.map((row) => row.source),
          ['leadsathi', 'meta_lead_ads', 'whatsapp'],
        );
        tenant.visits = [];
        for (const hours of [48, 24]) {
          const lead = await expect(
            tenant.api('/leads', 'POST', {
              name: tenant.label + ' visit ' + hours,
              phone: '9199191201' + hours,
              project_id: tenant.project.id,
              whatsapp_consent: 'opted_in',
            }),
          );
          const visit = await expect(
            tenant.api('/visits', 'POST', {
              lead_id: lead.id,
              project_id: tenant.project.id,
              scheduled_at: new Date(Date.now() + hours * hour - 5000).toISOString(),
            }),
          );
          tenant.visits.push({ id: visit.id, hours, scheduledAt: visit.scheduled_at });
        }
      }
      const jobsScript = [
        "const {runScheduledJobs}=await import('./src/services/jobs.js');",
        "const {defaultPool,masterPool,tenantPoolManager}=await import('./src/lib/tenant-db.js');",
        'await runScheduledJobs(); await runScheduledJobs();',
        'await Promise.all([defaultPool.end(),masterPool.end(),tenantPoolManager.closeAll()]);',
      ].join('\n');
      async function runJobs() {
        const jobs = await exec(
          process.execPath,
          [
            '--import',
            './test/lib/preload-workflow-providers.js',
            '--input-type=module',
            '-e',
            jobsScript,
          ],
          { cwd, env: serverEnv },
        );
        assert.doesNotMatch(jobs.stderr, /\[job\]|\[visit reminder\]/);
      }
      const [active, paused] = tenants;
      const pausePath = '/tenants/' + paused.id;
      await expect(manage(pausePath, 'PATCH', { status: 'suspended' }));
      try {
        await expect(paused.api('/me'), 403);
        await expect(active.api('/me'));
        await runJobs();
        assert.equal(
          (await active.db.query('SELECT count(*)::int AS n FROM visit_reminder_deliveries'))
            .rows[0].n,
          2,
        );
        assert.equal(
          (await paused.db.query('SELECT count(*)::int AS n FROM visit_reminder_deliveries'))
            .rows[0].n,
          0,
        );
      } finally {
        await expect(manage(pausePath, 'PATCH', { status: 'active' }));
      }
      await runJobs();
      for (const tenant of tenants) {
        const reminders = (
          await tenant.db.query(
            'SELECT visit_id, hours_before, external_id, status FROM visit_reminder_deliveries ORDER BY hours_before DESC',
          )
        ).rows;
        assert.deepEqual(
          reminders.map(({ visit_id, hours_before, status }) => [visit_id, hours_before, status]),
          tenant.visits.map((visit) => [visit.id, visit.hours, 'accepted']),
        );
        const bodies = (
          await tenant.db.query("SELECT body FROM chat_messages WHERE body LIKE '[Template:%'")
        ).rows.map((row) => row.body);
        assert.equal(bodies.length, 2);
        assert.ok(
          bodies.every(
            (body) =>
              body.includes(tenant.label + ' Site Road') &&
              body.includes('https://maps.example.test/' + tenant.slug),
          ),
        );
        for (const visit of tenant.visits) {
          const when = new Date(visit.scheduledAt).toLocaleString('en-IN', {
            timeZone: 'Asia/Kolkata',
            dateStyle: 'medium',
            timeStyle: 'short',
          });
          assert.ok(
            bodies.some((body) => body.includes(when)),
            'the outgoing reminder includes the visit date and time',
          );
        }
        assert.equal(
          (
            await tenant.db.query(
              "SELECT count(*)::int AS n FROM notifications WHERE body LIKE 'Site visit reminder (%'",
            )
          ).rows[0].n,
          2,
        );
        const event = {
          entry: [
            {
              changes: [
                {
                  value: {
                    metadata: { phone_number_id: tenant.slug + '-wa' },
                    statuses: reminders.map((row) => ({
                      id: row.external_id,
                      status: 'delivered',
                    })),
                  },
                },
              ],
            },
          ],
        };
        await expect(signed(domain, 'whatsapp', event));
        await waitFor(
          async () =>
            (
              await tenant.db.query(
                "SELECT count(*)::int AS n FROM visit_reminder_deliveries WHERE status='delivered'",
              )
            ).rows[0].n,
          2,
        );
      }
    },
  );

  if (!tenants.every((tenant) => tenant.payment)) return;
  await t.test(
    'restore the master and recover each tenant while the other stays online',
    async () => {
      const archiveDir = path.join(uploadDir, '.acceptance');
      await mkdir(archiveDir);
      const bin = await postgresBin();
      const tools = postgresTools(bin, tenantUrl);
      const masterTools = postgresTools(bin, masterUrl);
      async function restore(archive, runTool) {
        const name = 'nivaas_it_restore_' + randomUUID().replaceAll('-', '') + '_integration';
        await root.query('CREATE DATABASE "' + name + '" TEMPLATE template0');
        points.push(name);
        await runTool('pg_restore', ['--single-transaction', '--dbname', name, archive], name);
        return name;
      }
      for (const tenant of tenants) {
        const archive = path.join(archiveDir, tenant.slug + '.dump');
        await tools('pg_dump', ['--format=custom', '--file', archive], tenant.database);
        tenant.restored = await restore(archive, tools);
        const {
          rows: [proof],
        } = await master.query('SELECT screenshot_url FROM subscription_payments WHERE id=$1', [
          tenant.payment.id,
        ]);
        tenant.proof = path.join(uploadDir, proof.screenshot_url);
        tenant.savedProof = path.join(archiveDir, tenant.slug + '.png');
        await copyFile(tenant.proof, tenant.savedProof);
        await expect(
          tenant.api('/projects/' + tenant.project.id, 'PUT', {
            name: tenant.label + ' post-backup edit',
          }),
        );
      }
      const catalogArchive = path.join(archiveDir, 'master.dump');
      await masterTools(
        'pg_dump',
        [
          '--format=custom',
          '--exclude-table-data=public.super_admin_sessions',
          '--file',
          catalogArchive,
        ],
        assertDedicatedIntegrationDatabase(masterUrl),
      );
      const catalog = poolFor(await restore(catalogArchive, masterTools), masterUrl);
      for (const tenant of tenants) {
        const restored = (
          await catalog.query(
            'SELECT t.db_name,p.status,p.screenshot_url FROM tenants t JOIN subscription_payments p ON p.tenant_id=t.id WHERE t.id=$1 AND p.id=$2',
            [tenant.id, tenant.payment.id],
          )
        ).rows[0];
        assert.equal(restored.db_name, tenant.database);
        assert.equal(restored.status, 'approved');
        assert.equal(path.join(uploadDir, restored.screenshot_url), tenant.proof);
      }
      assert.equal(
        (await catalog.query('SELECT count(*)::int AS n FROM super_admin_sessions')).rows[0].n,
        0,
      );
      for (const [i, tenant] of tenants.entries()) {
        const other = tenants[1 - i];
        const otherTitle = (await expect(other.api('/projects/' + other.project.id))).name;
        const otherExpiry = await expiry(other);
        await rm(tenant.proof);
        try {
          await expect(tenant.at(tenant.payment.receipt_url, { token: tenant.token }), 404);
          assert.deepEqual(
            await expect(other.at(other.payment.receipt_url, { token: other.token, binary: true })),
            png,
          );
        } finally {
          await copyFile(tenant.savedProof, tenant.proof);
        }
        await master.query('UPDATE tenants SET db_name=$2 WHERE id=$1', [
          tenant.id,
          tenant.restored,
        ]);
        try {
          assert.equal(
            (await expect(tenant.api('/projects/' + tenant.project.id))).name,
            tenant.project.name,
          );
          assert.equal(
            (await expect(tenant.api('/leads/' + tenant.lead.id))).name,
            tenant.label + ' buyer',
          );
          const portal = await expect(tenant.at('/api/portal', { token: tenant.buyer.token }));
          assert.deepEqual(
            portal.bookings.map((row) => row.id),
            [tenant.booking.id],
          );
          assert.deepEqual(
            await expect(
              tenant.at(tenant.payment.receipt_url, { token: tenant.token, binary: true }),
            ),
            png,
          );
          await expect(other.at(tenant.payment.receipt_url, { token: other.token }), 404);
          assert.equal((await expect(other.api('/projects/' + other.project.id))).name, otherTitle);
          assert.equal(await expiry(other), otherExpiry);
        } finally {
          await master.query('UPDATE tenants SET db_name=$2 WHERE id=$1', [
            tenant.id,
            tenant.database,
          ]);
        }
      }
    },
  );
}
