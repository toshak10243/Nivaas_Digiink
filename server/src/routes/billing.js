import { Router } from 'express';
import multer from 'multer';
import path from 'node:path';
import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import { masterDb, masterTx } from '../db.js';
import { config } from '../config.js';
import { allow, fail, h } from '../lib/auth.js';
import { paymentMethodsFromSettings } from '../lib/payment-settings.js';
import {
  checkoutPlan,
  hasSubscriptionAccess,
  isLifetimePlan,
  requireCatalogPlan,
} from '../lib/subscription-plans.js';
import { number, oneOf, text } from '../lib/validate.js';
import { matchesFileType } from './projects.js';
import { paymentView, servePaymentProof } from './private-files.js';

const r = Router();
const extensions = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
};
const uploadProof = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 6, fieldSize: 1024 },
  fileFilter: (_req, file, cb) => {
    if (!Object.hasOwn(extensions, file.mimetype))
      return cb(fail(400, 'Upload a JPG, PNG, WebP, or PDF receipt.'));
    cb(null, true);
  },
});

function workspace(req) {
  if (!req.tenant?.id) throw fail(404, 'Billing is available for registered tenant workspaces.');
  return req.tenant.id;
}

r.get(
  '/plans',
  allow('admin'),
  h(async (req, res) => {
    workspace(req);
    const plans = await masterDb.many(
      `SELECT * FROM subscription_plans WHERE id<>'trial' AND price>0 ORDER BY price,id`,
    );
    res.json({ plans: plans.map(checkoutPlan) });
  }),
);

r.get(
  '/status',
  h(async (req, res) => {
    const tenant = await masterDb.one('SELECT * FROM tenants WHERE id=$1', [workspace(req)]);
    if (!tenant) throw fail(404, 'Workspace not found.');
    const lifetime = isLifetimePlan(tenant.plan_type);
    const billingAdmin = req.user.role === 'admin';
    const now = Date.now();
    let pendingPayment = null;
    let methods = null;
    if (billingAdmin) {
      const [pending, settings] = await Promise.all([
        masterDb.one(
          `SELECT * FROM subscription_payments WHERE tenant_id=$1 AND status='pending' ORDER BY created_at DESC LIMIT 1`,
          [tenant.id],
        ),
        masterDb.one("SELECT value FROM platform_settings WHERE key='bank_upi'"),
      ]);
      pendingPayment = pending ? paymentView(pending) : null;
      methods = paymentMethodsFromSettings(settings?.value);
    }
    res.json({
      tenant_name: tenant.name,
      subdomain: tenant.slug,
      plan_type: tenant.plan_type,
      subscription_status: tenant.subscription_status,
      trial_ends_at: tenant.trial_ends_at,
      subscription_ends_at: tenant.subscription_ends_at,
      is_expired: !hasSubscriptionAccess(tenant, now),
      days_left: lifetime
        ? null
        : Math.max(0, Math.ceil((Date.parse(tenant.subscription_ends_at) - now) / 86_400_000)),
      is_lifetime: lifetime,
      can_manage_billing: billingAdmin,
      pending_payment: pendingPayment,
      payment_methods: methods,
      payment_configuration_required: billingAdmin && !methods,
    });
  }),
);

r.post(
  '/submit-proof',
  allow('admin'),
  uploadProof.single('screenshot'),
  h(async (req, res) => {
    const tenantId = workspace(req);
    const { plan_type, amount, duration_days, utr_number, payment_mode = 'upi' } = req.body || {};
    const expectedAmount = number(amount, 'Displayed amount', {
      min: 0.01,
      max: 99_999_999.99,
      optional: false,
    });
    const expectedDays = number(duration_days, 'Displayed duration', {
      min: 1,
      max: 36500,
      integer: true,
      optional: false,
    });
    const reference = text(utr_number, 'Transaction reference', {
      max: 64,
      optional: false,
    }).toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9-]{5,63}$/.test(reference))
      throw fail(400, 'Enter a valid UTR or payment reference.');
    const mode = oneOf(payment_mode, 'Payment method', ['upi', 'neft', 'imps', 'card'], {
      optional: false,
    });
    const receipt = req.file;
    if (!receipt || !matchesFileType(receipt.mimetype, receipt.buffer))
      throw fail(400, 'Attach a valid receipt that matches the selected file type.');
    const filename = `proof-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${extensions[receipt.mimetype]}`;
    const storageKey = `private/payment-proofs/${tenantId}/${filename}`;
    const directory = path.join(config.uploadDir, 'private', 'payment-proofs', tenantId);
    const target = path.join(directory, filename);
    let createdFile = false;
    let payment;
    try {
      payment = await masterTx(async (db) => {
        const tenant = await db.one('SELECT * FROM tenants WHERE id=$1 FOR UPDATE', [tenantId]);
        if (
          !tenant ||
          tenant.provisioning_state !== 'ready' ||
          tenant.deletion_state !== 'none' ||
          tenant.subscription_status === 'suspended'
        ) {
          throw fail(409, 'This workspace cannot submit billing requests right now.');
        }
        if (isLifetimePlan(tenant.plan_type) && hasSubscriptionAccess(tenant))
          throw fail(409, 'This workspace already has lifetime access.');
        const plan = await requireCatalogPlan(db, plan_type, { paid: true });
        if (Number(plan.price) !== expectedAmount || plan.duration_days !== expectedDays) {
          throw fail(
            409,
            'The plan price or duration changed. Refresh the plans and contact support if you already paid.',
          );
        }
        const settings = await db.one("SELECT value FROM platform_settings WHERE key='bank_upi'");
        if (!paymentMethodsFromSettings(settings?.value))
          throw fail(503, 'Subscription payment details are not configured and verified yet.');
        if (
          await db.one(
            "SELECT id FROM subscription_payments WHERE tenant_id=$1 AND status='pending' LIMIT 1",
            [tenantId],
          )
        ) {
          throw fail(409, 'A receipt is already under review for this workspace.');
        }
        await db.q("SELECT pg_advisory_xact_lock(hashtext('nivaas:payment:' || $1))", [reference]);
        if (
          await db.one(
            `SELECT id FROM subscription_payments WHERE upper(trim(utr_number))=$1
        AND status IN ('pending','approved') LIMIT 1`,
            [reference],
          )
        )
          throw fail(409, 'This transaction reference has already been submitted.');
        await fs.mkdir(directory, { recursive: true, mode: 0o700 });
        await fs.writeFile(target, receipt.buffer, { flag: 'wx', mode: 0o600 });
        createdFile = true;
        return db.one(
          `INSERT INTO subscription_payments
        (tenant_id,plan_type,amount,duration_days,payment_mode,utr_number,screenshot_url,status)
        VALUES ($1,$2,$3,$4,$5,$6,$7,'pending') RETURNING *`,
          [tenantId, plan.id, plan.price, plan.duration_days, mode, reference, storageKey],
        );
      });
    } catch (error) {
      if (createdFile) {
        // Keep the receipt if the connection was lost after PostgreSQL committed.
        const stored = await masterDb
          .one('SELECT id FROM subscription_payments WHERE screenshot_url=$1', [storageKey])
          .catch(() => undefined);
        if (stored === null) await fs.unlink(target).catch(() => {});
      }
      throw error;
    }
    res
      .status(201)
      .json({ ok: true, message: 'Receipt submitted for review.', payment: paymentView(payment) });
  }),
);

r.get(
  '/history',
  allow('admin'),
  h(async (req, res) => {
    const rows = await masterDb.many(
      'SELECT * FROM subscription_payments WHERE tenant_id=$1 ORDER BY created_at DESC LIMIT 20',
      [workspace(req)],
    );
    res.json({ payments: rows.map((payment) => paymentView(payment)) });
  }),
);

r.get(
  '/receipts/:id',
  allow('admin'),
  h((req, res) => servePaymentProof(req, res, workspace(req))),
);

export default r;
