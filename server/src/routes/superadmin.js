// Super Admin Control Plane API Router
import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { createHash, randomBytes } from 'node:crypto';
import { masterDb, tenantPoolManager } from '../lib/tenant-db.js';
import {
  generateTempPassword,
  provisionTenant,
  retryTenantProvisioning,
  withTenantLifecycle,
} from '../services/tenant-provisioner.js';
import {
  cancelTenantDeletion,
  finalizeTenantDeletion,
  scheduleTenantDeletion,
} from '../services/tenant-deletion.js';
import { number, oneOf, record, text, uuid } from '../lib/validate.js';
import { sendPaymentApprovedEmail } from '../services/mailer.js';
import { rateLimit } from '../lib/rate-limit.js';
import { config } from '../config.js';
import { h, fail } from '../lib/auth.js';
import { validatePaymentSettings } from '../lib/payment-settings.js';
import { paymentView, servePaymentProof } from './private-files.js';
import { masterTx } from '../db.js';
import {
  hasSubscriptionAccess,
  isLifetimePlan,
  requireCatalogPlan,
} from '../lib/subscription-plans.js';

const r = Router();

const hashSession = (token) => createHash('sha256').update(token).digest('hex');
const authRequired = (res) =>
  res.status(401).json({
    error: 'Super Admin session is invalid or expired. Please sign in again.',
    code: 'SUPERADMIN_AUTH_REQUIRED',
  });

export const requireSuperAdmin = h(async (req, res, next) => {
  const token = /^Bearer (sa_[a-f0-9]{64})$/i.exec(req.get('authorization') || '')?.[1];
  if (!token) return authRequired(res);
  const hash = hashSession(token);
  const admin = await masterDb.one(
    `SELECT a.id,a.name,a.email,a.role,a.created_at
    FROM super_admin_sessions s JOIN super_admins a ON a.id=s.admin_id
    WHERE s.token_hash=$1 AND s.expires_at>now() AND a.active AND a.role IN ('superadmin','super_admin')`,
    [hash],
  );
  if (!admin) return authRequired(res);
  res.set('Cache-Control', 'private, no-store');
  req.superAdmin = admin;
  req.superAdminSession = hash;
  next();
});

const limitLogin = rateLimit({
  windowMs: 15 * 60_000,
  limit: 12,
  key: (req) => `superadmin-login:${req.ip}`,
});
const dummyPasswordHash = bcrypt.hashSync(randomBytes(24).toString('hex'), 10);

r.post(
  '/login',
  limitLogin,
  h(async (req, res) => {
    const { email, password } = req.body || {};
    if (
      typeof email !== 'string' ||
      !email.trim() ||
      email.length > 254 ||
      typeof password !== 'string' ||
      !password ||
      password.length > 1024
    ) {
      throw fail(400, 'Valid email and password are required');
    }
    const admin = await masterDb.one(
      `SELECT id,password_hash FROM super_admins
    WHERE lower(email)=$1 AND active AND role IN ('superadmin','super_admin')`,
      [email.trim().toLowerCase()],
    );
    const matches = await bcrypt.compare(password, admin?.password_hash || dummyPasswordHash);
    if (!admin || !matches) throw fail(401, 'Invalid Super Admin email or password');

    const token = 'sa_' + randomBytes(32).toString('hex');
    const superAdmin = await masterTx(async (db) => {
      const account = await db.one(
        `SELECT id,email,name,role FROM super_admins
      WHERE id=$1 AND password_hash=$2 AND active AND role IN ('superadmin','super_admin') FOR UPDATE`,
        [admin.id, admin.password_hash],
      );
      if (!account) throw fail(401, 'Invalid Super Admin email or password');
      await db.q('DELETE FROM super_admin_sessions WHERE expires_at<=now()');
      await db.q(
        "INSERT INTO super_admin_sessions (token_hash,admin_id,expires_at) VALUES ($1,$2,now()+interval '1 hour')",
        [hashSession(token), account.id],
      );
      return account;
    });
    res.set('Cache-Control', 'private, no-store').json({ ok: true, token, superAdmin });
  }),
);

r.post(
  '/logout',
  requireSuperAdmin,
  h(async (req, res) => {
    await masterDb.q('DELETE FROM super_admin_sessions WHERE token_hash=$1', [
      req.superAdminSession,
    ]);
    res.sendStatus(204);
  }),
);

r.get('/me', requireSuperAdmin, (req, res) => res.json({ superAdmin: req.superAdmin }));

/**
 * GET /api/superadmin/metrics
 * Overview stats for the dashboard header
 */
r.get(
  '/metrics',
  requireSuperAdmin,
  h(async (req, res) => {
    const stats = await masterDb.one(`
    SELECT
      COUNT(*)::int AS total_tenants,
      COUNT(CASE WHEN subscription_status = 'active' THEN 1 END)::int AS active_tenants,
      COUNT(CASE WHEN subscription_status = 'trial' AND subscription_ends_at > NOW() THEN 1 END)::int AS trial_tenants,
      COUNT(CASE WHEN subscription_ends_at <= NOW() THEN 1 END)::int AS expired_tenants
    FROM tenants
  `);

    const pendingPayments = await masterDb.one(`
    SELECT COUNT(*)::int AS pending_count
    FROM subscription_payments
    WHERE status = 'pending'
  `);

    const revenue = await masterDb.one(`
    SELECT COALESCE(SUM(amount), 0)::int AS total_revenue
    FROM subscription_payments
    WHERE status = 'approved'
  `);

    res.json({
      tenants: stats || {
        total_tenants: 0,
        active_tenants: 0,
        trial_tenants: 0,
        expired_tenants: 0,
      },
      pendingPaymentsCount: pendingPayments?.pending_count || 0,
      totalRevenue: revenue?.total_revenue || 0,
    });
  }),
);

/**
 * GET /api/superadmin/tenants
 * Lists all registered tenants/clients
 */
r.get(
  '/tenants',
  requireSuperAdmin,
  h(async (req, res) => {
    const tenants = await masterDb.many(`
    SELECT 
      id, name, slug, custom_domain, db_name, 
      admin_email, admin_name, phone, plan_type, 
      subscription_status, trial_ends_at, subscription_ends_at, provisioning_state, deletion_state, delete_after,
      created_at, updated_at
    FROM tenants
    ORDER BY created_at DESC
  `);
    res.json({ tenants });
  }),
);

/**
 * POST /api/superadmin/tenants
 * Provisions a brand new tenant with an isolated database
 */
r.post(
  '/tenants',
  requireSuperAdmin,
  h(async (req, res) => {
    const { name, slug, adminEmail, adminName, phone, planType } = req.body || {};

    const result = await provisionTenant({
      name,
      slug,
      adminEmail,
      adminName,
      phone,
      planType: planType || 'trial',
    });

    res.status(result.alreadyProvisioned ? 200 : 201).json(result);
  }),
);

/**
 * PATCH /api/superadmin/tenants/:id
 * Quick actions to extend subscription, change status, or plan
 */
r.patch(
  '/tenants/:id',
  requireSuperAdmin,
  h(async (req, res) => {
    const { id } = req.params;
    const { status, extendDays, planType } = req.body || {};

    const tenant = await masterDb.one(`SELECT * FROM tenants WHERE id = $1`, [id]);
    if (!tenant) throw fail(404, 'Tenant not found');

    let updateFields = [];
    let params = [id];
    let pIdx = 2;

    if (status) {
      updateFields.push(`subscription_status = $${pIdx++}`);
      params.push(status);
    }

    if (planType) {
      updateFields.push(`plan_type = $${pIdx++}`);
      params.push((await requireCatalogPlan(masterDb, planType)).id);
    }

    if (extendDays && Number(extendDays) > 0) {
      const days = number(extendDays, 'Extension days', {
        min: 1,
        max: 36500,
        integer: true,
        optional: false,
      });
      updateFields.push(
        `subscription_ends_at = GREATEST(subscription_ends_at, NOW()) + ($${pIdx++} || ' days')::interval`,
      );
      params.push(days);
      if (!status) {
        updateFields.push(`subscription_status = 'active'`);
      }
    }

    if (updateFields.length === 0) {
      throw fail(400, 'No updates specified');
    }

    updateFields.push(`updated_at = NOW()`);

    const updated = await masterDb.one(
      `UPDATE tenants SET ${updateFields.join(', ')} WHERE id=$1 AND provisioning_state='ready' AND deletion_state='none' RETURNING *`,
      params,
    );

    if (!updated) throw fail(409, 'Workspace setup or deletion must be resolved first.');

    res.json({ ok: true, tenant: updated });
  }),
);

r.post(
  '/tenants/:id/retry',
  requireSuperAdmin,
  h(async (req, res) => {
    res.json(await retryTenantProvisioning(uuid(req.params.id, 'Workspace ID')));
  }),
);
r.delete(
  '/tenants/:id',
  requireSuperAdmin,
  h(async (req, res) => {
    const tenant = await scheduleTenantDeletion(req.params.id, req.superAdmin.id);
    res.status(202).json({ ok: true, tenant });
  }),
);
r.post(
  '/tenants/:id/deletion/cancel',
  requireSuperAdmin,
  h(async (req, res) => {
    res.json({ ok: true, tenant: await cancelTenantDeletion(req.params.id) });
  }),
);
r.post(
  '/tenants/:id/deletion/finalize',
  requireSuperAdmin,
  h(async (req, res) => {
    const tenant = await finalizeTenantDeletion(req.params.id, req.body || {});
    res.json({ ok: true, tenant, database_removed: tenant.managed_database });
  }),
);

/**
 * GET /api/superadmin/tenants/:id
 * Detailed profile of a single tenant including its isolated DB status and audit payments
 */
r.get(
  '/tenants/:id',
  requireSuperAdmin,
  h(async (req, res) => {
    const { id } = req.params;
    const tenant = await masterDb.one(`SELECT * FROM tenants WHERE id = $1`, [id]);
    if (!tenant) throw fail(404, 'Tenant not found');

    const payments = await masterDb.many(
      `SELECT * FROM subscription_payments WHERE tenant_id = $1 ORDER BY created_at DESC`,
      [id],
    );

    res.json({
      ok: true,
      tenant,
      payments: payments.map((payment) =>
        paymentView(payment, '/api/superadmin/files/payment-proof'),
      ),
    });
  }),
);

/**
 * POST /api/superadmin/tenants/:id/reset-password
 * Hard resets tenant admin credentials directly in the client's isolated physical database
 */
r.post(
  '/tenants/:id/reset-password',
  requireSuperAdmin,
  h(async (req, res) => {
    const id = uuid(req.params.id, 'Workspace ID');
    const tempPassword = generateTempPassword();
    const hash = await bcrypt.hash(tempPassword, 10);
    const tenant = await withTenantLifecycle(async (one) => {
      const target = await one('SELECT * FROM tenants WHERE id=$1', [id]);
      if (!target) throw fail(404, 'Tenant not found');
      if (target.provisioning_state !== 'ready' || target.deletion_state !== 'none')
        throw fail(409, 'Workspace setup or deletion must be resolved first.');
      const db = tenantPoolManager.getPool(target.db_name);
      const changed = await db.query(
        `UPDATE users SET password_hash=$1, must_change_password=true
      WHERE id=(SELECT id FROM users WHERE lower(email)=lower($2) AND role='admin' AND active
        ORDER BY created_at LIMIT 1) RETURNING id`,
        [hash, target.admin_email],
      );
      if (changed.rowCount !== 1) throw fail(404, 'Workspace administrator not found.');
      return target;
    });

    res.json({
      success: true,
      data: {
        businessName: tenant.name,
        adminUsername: tenant.admin_email,
        tempPassword,
        portalUrl: `https://${tenant.slug}.${config.baseDomain}`,
        generatedAt: new Date().toISOString(),
      },
    });
  }),
);

/**
 * POST /api/superadmin/tenants/:id/renew
 * Extends client subscription duration with plan selection and records audit log
 */
function assertRenewable(tenant, planId) {
  if (
    tenant.provisioning_state !== 'ready' ||
    tenant.deletion_state !== 'none' ||
    tenant.subscription_status === 'suspended'
  ) {
    throw fail(409, 'Workspace setup, suspension, or deletion must be resolved before renewal.');
  }
  if (
    isLifetimePlan(tenant.plan_type) &&
    hasSubscriptionAccess(tenant) &&
    !isLifetimePlan(planId)
  ) {
    throw fail(409, 'Lifetime access cannot be replaced by a recurring plan.');
  }
}

async function extendSubscription(db, tenant, planType, days) {
  return db.one(
    `UPDATE tenants SET subscription_ends_at=GREATEST(subscription_ends_at,now()) + make_interval(days=>$2),
    subscription_status='active',plan_type=$3,updated_at=now() WHERE id=$1 RETURNING *`,
    [tenant.id, days, planType],
  );
}

r.post(
  '/tenants/:id/renew',
  requireSuperAdmin,
  h(async (req, res) => {
    const id = uuid(req.params.id, 'Workspace ID');
    const amount =
      number(req.body?.amount_paid, 'Amount received', { min: 0, max: 99_999_999.99 }) ?? 0;
    const notes =
      text(req.body?.notes, 'Review notes', { max: 1000 }) || 'Manual renewal by Super Admin';
    const updated = await masterTx(async (db) => {
      const tenant = await db.one('SELECT * FROM tenants WHERE id=$1 FOR UPDATE', [id]);
      if (!tenant) throw fail(404, 'Workspace not found.');
      const plan = await requireCatalogPlan(db, req.body?.plan_type || tenant.plan_type);
      assertRenewable(tenant, plan.id);
      const next = await extendSubscription(db, tenant, plan.id, plan.duration_days);
      await db.q(
        `INSERT INTO subscription_payments (tenant_id,plan_type,amount,duration_days,payment_mode,screenshot_url,status,review_notes,reviewed_by,reviewed_at)
      VALUES ($1,$2,$3,$4,'manual_admin','','approved',$5,$6,now())`,
        [id, plan.id, amount, plan.duration_days, notes, req.superAdmin.id],
      );
      return next;
    });
    res.json({ ok: true, tenant: updated });
  }),
);

/**
 * GET /api/superadmin/payments
 * Lists all subscription payment proofs submitted by tenants
 */
r.get(
  '/files/payment-proof/:id',
  requireSuperAdmin,
  h((req, res) => servePaymentProof(req, res)),
);
r.get(
  '/payments',
  requireSuperAdmin,
  h(async (req, res) => {
    const status = oneOf(req.query.status, 'Payment status', ['pending', 'approved', 'rejected']);
    let query = `
    SELECT 
      p.id, p.tenant_id, p.plan_type, p.amount, 
      p.utr_number, p.screenshot_url, p.status, p.duration_days,
      COALESCE(p.review_notes, p.rejection_reason) AS review_notes, p.created_at, p.reviewed_at,
      t.name AS tenant_name, t.slug AS tenant_slug, t.admin_email, t.admin_name,
      sa.name AS reviewer_name
    FROM subscription_payments p
    JOIN tenants t ON t.id = p.tenant_id
    LEFT JOIN super_admins sa ON sa.id = p.reviewed_by
  `;

    const params = [];
    if (status) {
      query += ` WHERE p.status = $1`;
      params.push(status);
    }

    query += ` ORDER BY p.created_at DESC`;

    const payments = await masterDb.many(query, params);
    res.json({
      payments: payments.map((payment) =>
        paymentView(payment, '/api/superadmin/files/payment-proof'),
      ),
    });
  }),
);

/**
 * POST /api/superadmin/payments/:id/approve
 * Approves a payment proof, extends tenant subscription, and sends email notification
 */
async function reviewPayment(id, adminId, decision, notes) {
  return masterTx(async (db) => {
    const index = await db.one('SELECT tenant_id FROM subscription_payments WHERE id=$1', [id]);
    if (!index) throw fail(404, 'Payment submission not found.');
    // Checkout and review take the workspace lock first.
    const tenant = await db.one('SELECT * FROM tenants WHERE id=$1 FOR UPDATE', [index.tenant_id]);
    const payment = await db.one('SELECT * FROM subscription_payments WHERE id=$1 FOR UPDATE', [
      id,
    ]);
    if (!tenant || !payment) throw fail(404, 'Payment submission not found.');
    if (payment.status === decision) return { tenant, payment, alreadyReviewed: true };
    if (payment.status !== 'pending') throw fail(409, 'This receipt has already been reviewed.');
    let updated = tenant;
    if (decision === 'approved') {
      assertRenewable(tenant, payment.plan_type);
      if (!Number.isInteger(payment.duration_days) || payment.duration_days < 1)
        throw fail(409, 'The recorded payment duration needs correction.');
      updated = await extendSubscription(db, tenant, payment.plan_type, payment.duration_days);
    }
    const reviewed = await db.one(
      `UPDATE subscription_payments SET status=$2,review_notes=$3,
      rejection_reason=CASE WHEN $2='rejected' THEN $3 ELSE NULL END, reviewed_by=$4,reviewed_at=now(),updated_at=now()
      WHERE id=$1 RETURNING *`,
      [id, decision, notes, adminId],
    );
    return { tenant: updated, payment: reviewed, alreadyReviewed: false };
  });
}

r.post(
  '/payments/:id/approve',
  requireSuperAdmin,
  h(async (req, res) => {
    const result = await reviewPayment(
      uuid(req.params.id, 'Payment ID'),
      req.superAdmin.id,
      'approved',
      null,
    );
    const tenant = result.tenant;
    if (!result.alreadyReviewed && config.smtp.host && config.smtp.user) {
      try {
        await sendPaymentApprovedEmail({
          email: tenant.admin_email,
          name: tenant.admin_name || tenant.name,
          planType: tenant.plan_type,
          newExpiryDate: tenant.subscription_ends_at,
          subdomain: tenant.slug,
        });
      } catch (error) {
        console.error('[superadmin] Approval email failed:', error.message);
      }
    }
    res.json({
      ok: true,
      tenant,
      alreadyReviewed: result.alreadyReviewed,
      message: result.alreadyReviewed
        ? 'Payment was already approved.'
        : 'Payment approved and subscription extended.',
    });
  }),
);

r.post(
  '/payments/:id/reject',
  requireSuperAdmin,
  h(async (req, res) => {
    const notes =
      text(req.body?.notes, 'Rejection reason', { max: 1000 }) ||
      'Invalid payment receipt or transaction reference.';
    const result = await reviewPayment(
      uuid(req.params.id, 'Payment ID'),
      req.superAdmin.id,
      'rejected',
      notes,
    );
    res.json({
      ok: true,
      alreadyReviewed: result.alreadyReviewed,
      message: 'Payment marked as rejected.',
    });
  }),
);

/**
 * GET /api/superadmin/plans
 * Lists all customizable subscription plans from nivaas_master
 */
r.get(
  '/plans',
  requireSuperAdmin,
  h(async (req, res) => {
    const plans = await masterDb.many(`SELECT * FROM subscription_plans ORDER BY price ASC`);
    res.json({ ok: true, plans });
  }),
);

/**
 * PUT /api/superadmin/plans/:id
 * Updates pricing, features, and quotas for a plan
 */
r.put(
  '/plans/:id',
  requireSuperAdmin,
  h(async (req, res) => {
    const { id } = req.params;
    const body = record(req.body, 'Plan settings');
    const price = number(body.price, 'Price', { min: 0, max: 99_999_999.99 });
    if (price !== undefined && Math.round(price * 100) / 100 !== price)
      throw fail(400, 'Price can have at most two decimal places.');
    if (id === 'trial' && price > 0) throw fail(400, 'The trial plan must remain free.');
    const days = number(body.duration_days, 'Duration', { min: 1, max: 36500, integer: true });
    if (
      body.features !== undefined &&
      Object.values(record(body.features, 'Features')).some((value) => typeof value !== 'boolean')
    ) {
      throw fail(400, 'Plan features must be true or false.');
    }

    const existing = await masterDb.one(`SELECT id FROM subscription_plans WHERE id = $1`, [id]);
    if (!existing) throw fail(404, 'Plan not found');

    const updated = await masterDb.one(
      `UPDATE subscription_plans
     SET 
       name = COALESCE($1, name),
       tier_subtitle = COALESCE($2, tier_subtitle),
       price = COALESCE($3, price),
       duration_text = COALESCE($4, duration_text),
       duration_days = COALESCE($5, duration_days),
       user_limit = COALESCE($6, user_limit),
       leads_limit = COALESCE($7, leads_limit),
       features = COALESCE($8, features),
       updated_at = NOW()
     WHERE id = $9
     RETURNING *`,
      [
        text(body.name, 'Plan name'),
        text(body.tier_subtitle, 'Subtitle'),
        price,
        text(body.duration_text, 'Duration label'),
        days,
        text(body.user_limit, 'User allowance'),
        text(body.leads_limit, 'Lead allowance'),
        body.features === undefined ? null : JSON.stringify(body.features),
        id,
      ],
    );

    res.json({ ok: true, plan: updated });
  }),
);

/**
 * GET /api/superadmin/settings
 * Retrieves master platform settings
 */
r.get(
  '/settings',
  requireSuperAdmin,
  h(async (req, res) => {
    const row = await masterDb.one(`SELECT value FROM platform_settings WHERE key = 'bank_upi'`);
    res.json({ ok: true, settings: row?.value || {} });
  }),
);

/**
 * PUT /api/superadmin/settings
 * Updates master platform settings (UPI ID, bank account, support contact)
 */
r.put(
  '/settings',
  requireSuperAdmin,
  h(async (req, res) => {
    const settings = validatePaymentSettings(req.body || {});
    await masterDb.q(
      `INSERT INTO platform_settings (key, value, updated_at)
     VALUES ('bank_upi', $1, NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
      [JSON.stringify(settings)],
    );
    res.json({ ok: true, settings });
  }),
);

export default r;
