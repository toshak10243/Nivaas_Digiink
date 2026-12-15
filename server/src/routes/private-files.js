import { Router } from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { config } from '../config.js';
import { masterDb, one, tenantStorage } from '../db.js';

const r = Router();
const signaturePayload = (kind, id, org, exp) => {
  const tenantId = tenantStorage.getStore()?.tenant?.id;
  return tenantId
    ? `tenant:${tenantId}:${kind}:${id}:${org}:${exp}`
    : `${kind}:${id}:${org}:${exp}`;
};

export function signPrivateUrl(kind, id, orgId, expiresInSeconds = 86400 * 7) {
  const exp = Math.floor(Date.now() / 1000) + expiresInSeconds;
  const payload = signaturePayload(kind, id, orgId, exp);
  const sig = crypto.createHmac('sha256', config.jwtSecret).update(payload).digest('hex');
  return `/private-files/${kind}/${id}?exp=${exp}&sig=${sig}&org=${orgId}`;
}

export function privateFileUrl(kind, id, viewer) {
  const orgId = viewer?.org || '';
  return signPrivateUrl(kind, id, orgId);
}

function verifySignature(kind, id, org, exp, sig) {
  if (
    typeof sig !== 'string' ||
    !/^[a-f0-9]{64}$/.test(sig) ||
    typeof org !== 'string' ||
    typeof exp !== 'string' ||
    !/^\d+$/.test(exp)
  )
    return false;
  if (Number(exp) < Math.floor(Date.now() / 1000)) return false;
  const payload = signaturePayload(kind, id, org, exp);
  const expectedSig = crypto.createHmac('sha256', config.jwtSecret).update(payload).digest('hex');
  if (sig.length !== expectedSig.length) return false;
  return crypto.timingSafeEqual(Buffer.from(sig, 'hex'), Buffer.from(expectedSig, 'hex'));
}

r.get('/:kind/:id', async (req, res) => {
  const { kind, id } = req.params;
  const { exp, sig, org } = req.query;

  try {
    if (!verifySignature(kind, id, org, exp, sig)) {
      return res.status(404).send('Not found');
    }

    let relPath = null;
    if (kind === 'avatars') {
      const u = await one(`SELECT profile FROM users WHERE id = $1 AND org_id = $2`, [id, org]);
      relPath = u?.profile?.avatar_path;
    } else if (kind === 'tickets') {
      const f = await one(
        `SELECT f.url FROM ticket_files f JOIN tickets t ON t.id=f.ticket_id WHERE f.id=$1 AND t.org_id=$2`,
        [id, org],
      );
      relPath = f?.url;
    } else if (kind === 'booking-documents') {
      const document = await one(
        `SELECT storage_key FROM booking_documents WHERE id = $1 AND org_id = $2`,
        [id, org],
      );
      relPath = document?.storage_key;
    } else if (kind === 'lead-documents') {
      const document = await one(
        `SELECT storage_key FROM lead_documents WHERE id = $1 AND org_id = $2`,
        [id, org],
      );
      relPath = document?.storage_key;
    } else if (kind === 'finance-documents') {
      const document = await one(
        `SELECT storage_key FROM finance_documents WHERE id = $1 AND org_id = $2`,
        [id, org],
      );
      relPath = document?.storage_key;
    }

    if (!relPath) {
      return res.status(404).send('Not found');
    }

    const fullPath = path.resolve(config.uploadDir, relPath);
    if (
      !fullPath.startsWith(path.resolve(config.uploadDir, 'private', org) + path.sep) ||
      !fs.existsSync(fullPath) ||
      !fs.statSync(fullPath).isFile()
    ) {
      return res.status(404).send('Not found');
    }

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
    return res.sendFile(fullPath);
  } catch (err) {
    console.error('[private-files error]', err);
    return res.status(404).send('Not found');
  }
});

function proofStorageKey(value, tenantId) {
  if (typeof value !== 'string') return null;
  const filename = value.split('/').at(-1);
  if (!/^proof-\d+-[a-f0-9]{8}\.(?:jpe?g|png|webp|pdf)$/i.test(filename)) return null;
  if (value === `/uploads/payment-proofs/${filename}`) return `payment-proofs/${filename}`;
  if (tenantId && value === `private/payment-proofs/${tenantId}/${filename}`) return value;
  return null;
}

export function paymentView(payment, prefix = '/api/billing/receipts') {
  const { screenshot_url, ...data } = payment;
  return {
    ...data,
    amount: Number(data.amount),
    receipt_url: proofStorageKey(screenshot_url, data.tenant_id) ? `${prefix}/${data.id}` : null,
  };
}

export async function servePaymentProof(req, res, tenantId = null) {
  if (!req.get('authorization')) return res.sendStatus(401);
  const id = req.params.id;
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) return res.sendStatus(404);
  const payment = await masterDb.one(
    `SELECT screenshot_url,tenant_id FROM subscription_payments
    WHERE id=$1 AND ($2::uuid IS NULL OR tenant_id=$2)`,
    [id, tenantId],
  );
  const key = proofStorageKey(payment?.screenshot_url, payment?.tenant_id);
  if (!key) return res.sendStatus(404);
  let file;
  try {
    const root = await fs.promises.realpath(config.uploadDir);
    const expected = path.join(root, key);
    if ((await fs.promises.realpath(expected)) !== expected) return res.sendStatus(404);
    file = await fs.promises.open(expected, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    const stat = await file.stat();
    if (!stat.isFile()) return res.sendStatus(404);
    res.set({
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Content-Length': String(stat.size),
    });
    res.type(path.extname(key));
    if (req.method === 'HEAD') return res.end();
    await pipeline(file.createReadStream(), res);
  } catch (error) {
    if (res.headersSent || res.destroyed) return;
    if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code)) return res.sendStatus(404);
    throw error;
  } finally {
    if (file) await file.close();
  }
}

export default r;
