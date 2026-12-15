import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMetaWebhook } from '../../src/services/meta-events.js';

test('parses Facebook and Instagram Lead Ads notifications with Page attribution', () => {
  const parsed = parseMetaWebhook({
    object: 'page',
    entry: [
      {
        id: 'page-1',
        changes: [
          {
            field: 'leadgen',
            value: { page_id: 'page-1', leadgen_id: 'lead-22', form_id: 'form-3', ad_id: 'ad-4' },
          },
        ],
      },
    ],
  });
  assert.deepEqual(parsed.leadAds, [{ pageId: 'page-1', leadgenId: 'lead-22' }]);
  assert.deepEqual(parsed.messages, []);
});

test('routes Messenger and Instagram inbound messages and delivery IDs separately', () => {
  const messenger = { sender: { id: 'psid' }, message: { mid: 'm1', text: 'Hi' } };
  const instagram = { sender: { id: 'igsid' }, message: { mid: 'i1', text: 'Hello' } };
  const parsed = parseMetaWebhook({
    object: 'instagram',
    entry: [{ id: 'ig-account', messaging: [instagram] }],
  });
  assert.deepEqual(parsed.messages, [
    { platform: 'instagram', accountId: 'ig-account', event: instagram },
  ]);
  assert.deepEqual(
    parseMetaWebhook({
      object: 'page',
      entry: [{ id: 'page', messaging: [messenger, { delivery: { mids: ['m1'] } }] }],
    }),
    {
      leadAds: [],
      messages: [{ platform: 'messenger', accountId: 'page', event: messenger }],
      deliveries: [{ platform: 'messenger', accountId: 'page', id: 'm1' }],
    },
  );
});

test('ignores unsupported envelope types and echoes', () => {
  const parsed = parseMetaWebhook({
    object: 'instagram',
    entry: [
      {
        id: 'ig',
        messaging: [
          { sender: { id: 'ig' }, message: { mid: 'echo', is_echo: true, text: 'outbound' } },
        ],
      },
    ],
  });
  assert.deepEqual(parsed.messages, []);
});
