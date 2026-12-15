import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { config } from '../../src/config.js';
import { listTemplates, sendApprovedTemplate } from '../../src/services/meta.js';

function withFetch(t, handler) {
  const original = globalThis.fetch;
  globalThis.fetch = handler;
  t.after(() => {
    globalThis.fetch = original;
  });
}

test('loads and caches templates scoped to the WABA and requests template components', async (t) => {
  const wabaId = randomUUID();
  const number = { waba_id: wabaId, phone_number_id: randomUUID(), access_token: 'test-token' };
  let requests = 0;
  withFetch(t, async (url, options) => {
    requests += 1;
    const parsed = new URL(url);
    assert.equal(
      parsed.pathname,
      `/${config.meta.graph.split('/').at(-1)}/${wabaId}/message_templates`,
    );
    assert.equal(
      parsed.searchParams.get('fields'),
      'id,name,status,category,language,components,quality_score',
    );
    assert.equal(options.headers.Authorization, 'Bearer test-token');
    return Response.json({
      data: [
        {
          id: 'template-id',
          name: 'approved_intro',
          status: 'APPROVED',
          language: 'en',
          components: [],
        },
      ],
    });
  });

  const first = await listTemplates(number);
  const second = await listTemplates(number);
  assert.deepEqual(first, second);
  assert.equal(first[0].status, 'APPROVED');
  assert.equal(requests, 1, 'repeat reads should use the short-lived cache');
});

test('sends an approved template using the chosen name, language, and body values', async (t) => {
  const phoneNumberId = randomUUID();
  let captured;
  withFetch(t, async (url, options) => {
    captured = { url: String(url), options, body: JSON.parse(options.body) };
    return Response.json({ messages: [{ id: 'wamid.test' }] });
  });

  const result = await sendApprovedTemplate(
    { phone_number_id: phoneNumberId, access_token: 'test-token' },
    '919876543210',
    'approved_intro',
    'hi',
    ['Asha', 'Saffron Residency'],
  );
  assert.equal(result.messages[0].id, 'wamid.test');
  assert.equal(captured.url, `${config.meta.graph}/${phoneNumberId}/messages`);
  assert.equal(captured.options.method, 'POST');
  assert.equal(captured.options.headers.Authorization, 'Bearer test-token');
  assert.deepEqual(captured.body.template, {
    name: 'approved_intro',
    language: { code: 'hi' },
    components: [
      {
        type: 'body',
        parameters: [
          { type: 'text', text: 'Asha' },
          { type: 'text', text: 'Saffron Residency' },
        ],
      },
    ],
  });
});

test('refuses template lookup without a WABA ID', async () => {
  await assert.rejects(
    () => listTemplates({ phone_number_id: 'phone', access_token: 'token' }),
    /Business Account ID/,
  );
});
