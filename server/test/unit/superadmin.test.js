import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { requireSuperAdmin } from '../../src/routes/superadmin.js';
import { config } from '../../src/config.js';
import { masterDb } from '../../src/db.js';

const session = 'sa_' + 'a'.repeat(64);

async function authenticate(authorization, query = {}) {
  const req = { get: () => authorization, query };
  const res = {
    status(code) {
      this.code = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
    set() {
      return this;
    },
  };
  let accepted = false;
  await requireSuperAdmin(req, res, () => {
    accepted = true;
  });
  return { req, res, accepted };
}

test('platform sessions require a platform bearer token and reject previous JWTs', async () => {
  const oldToken = jwt.sign({ id: 1, role: 'super_admin' }, config.jwtSecret);
  for (const auth of [null, 'Bearer ' + oldToken, session]) {
    const result = await authenticate(auth, { token: session });
    assert.equal(result.res.code, 401);
    assert.equal(result.accepted, false);
  }
});

test('platform middleware resolves the account from the hashed session on every request', async (t) => {
  const admin = { id: 'fixture-id', email: 'platform@example.test', role: 'superadmin' };
  const lookup = t.mock.method(masterDb, 'one', async (_sql, [hash]) => {
    assert.equal(hash, createHash('sha256').update(session).digest('hex'));
    return admin;
  });
  const active = await authenticate('Bearer ' + session);
  assert.equal(active.accepted, true);
  assert.equal(active.req.superAdmin, admin);
  lookup.mock.mockImplementation(async () => null);
  assert.equal((await authenticate('Bearer ' + session)).res.code, 401);
  assert.equal(lookup.mock.callCount(), 2);
});
