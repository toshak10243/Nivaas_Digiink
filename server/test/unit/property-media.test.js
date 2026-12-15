import test from 'node:test';
import assert from 'node:assert/strict';
import {
  detectMediaIntent,
  deliverPropertyMedia,
  findMatchingMedia,
  resolveMediaProject,
} from '../../src/services/property-media.js';

test('recognizes a project-specific 2 BHK photo and video request', () => {
  const history = [{ sender: 'customer', body: 'Send Saffron Residency 2 BHK photos and videos.' }];
  assert.deepEqual(detectMediaIntent(history), {
    requested: true,
    emailRequested: false,
    whatsappRequested: true,
    bhk: 2,
    kinds: ['image', 'video'],
  });
  const projects = [
    { id: 'saffron', name: 'Saffron Residency' },
    { id: 'aravali', name: 'Aravali Heights' },
  ];
  assert.equal(resolveMediaProject(projects, history, 'aravali')?.id, 'saffron');
});

test('resolves an email follow-up against the prior media request', () => {
  const history = [
    { sender: 'customer', body: 'Please send me the Saffron Residency 2 BHK photos and videos.' },
    { sender: 'ai', body: '[Photo sent: Living room]' },
    { sender: 'ai', body: '[Video sent: Walkthrough]' },
    { sender: 'customer', body: 'Email them too.' },
  ];
  assert.deepEqual(detectMediaIntent(history), {
    requested: true,
    emailRequested: true,
    whatsappRequested: false,
    bhk: 2,
    kinds: ['image', 'video'],
  });
});

test('uses the latest explicitly requested project and rejects ambiguous project requests', () => {
  const projects = [
    { id: 'saffron', name: 'Saffron Residency' },
    { id: 'aravali', name: 'Aravali Heights' },
  ];
  const history = [
    { sender: 'customer', body: 'Show me Saffron Residency 3 BHK photos.' },
    { sender: 'customer', body: 'Actually, send Aravali Heights 2 BHK photos and layouts.' },
  ];
  assert.equal(resolveMediaProject(projects, history, 'saffron')?.id, 'aravali');
  assert.equal(
    resolveMediaProject(
      projects,
      [{ sender: 'customer', body: 'Show photos for Aravali Heights and Saffron Residency' }],
      'saffron',
    ),
    null,
  );
});

test('keeps media limited to the selected project, BHK, and requested kinds', async () => {
  const calls = [];
  const mediaRows = [
    [{ url: '/uploads/saffron/photo.jpg', kind: 'image', type_name: '2 BHK' }],
    [{ url: '/uploads/saffron/tour.mp4', kind: 'video', type_name: '2 BHK' }],
  ];
  const found = await findMatchingMedia(
    async (sql, params) => {
      calls.push({ sql, params });
      return mediaRows[calls.length - 1];
    },
    'saffron',
    2,
    ['image', 'video'],
    3,
  );
  assert.equal(found.length, 2);
  assert.deepEqual(
    calls.map((call) => call.params),
    [
      ['saffron', 2, 'image', 3],
      ['saffron', 2, 'video', 3],
    ],
  );
  assert.ok(
    calls.every((call) => call.sql.includes('m.project_id = $1 AND t.bhk = $2 AND m.kind = $3')),
  );
});

test('sends matching media through WhatsApp and emails only when requested', async () => {
  const sent = [];
  const assets = [
    { url: '/uploads/saffron/photo.jpg', title: 'Living room', kind: 'image', type_name: '2 BHK' },
    { url: '/uploads/saffron/tour.mp4', title: 'Walkthrough', kind: 'video', type_name: '2 BHK' },
    {
      url: '/uploads/saffron/plan.png',
      title: 'Floor plan',
      kind: 'floorplan',
      type_name: '2 BHK',
    },
  ];
  const result = await deliverPropertyMedia({
    assets,
    phone: '919876543210',
    email: 'buyer@example.com',
    emailRequested: true,
    projectName: 'Saffron Residency',
    bhk: 2,
    publicUrl: 'https://crm.example.com',
    emailConfigured: true,
    sendImage: async (...args) => {
      sent.push(['image', ...args]);
      return { messages: [{ id: 'wa-photo' }] };
    },
    sendVideo: async (...args) => {
      sent.push(['video', ...args]);
      return { messages: [{ id: 'wa-video' }] };
    },
    sendEmail: async (message) => {
      sent.push(['email', message]);
      return { ok: true, messageId: 'mail-1' };
    },
  });
  assert.deepEqual(
    result.whatsapp.map((item) => [item.label, item.status, item.externalId]),
    [
      ['Photo', 'accepted', 'wa-photo'],
      ['Video', 'accepted', 'wa-video'],
      ['Floor plan', 'accepted', 'wa-photo'],
    ],
  );
  assert.deepEqual(result.email, { status: 'accepted', to: 'buyer@example.com' });
  assert.equal(sent.filter((item) => item[0] === 'email').length, 1);
  assert.match(sent.find((item) => item[0] === 'email')[1].text, /Saffron Residency 2 BHK/);
  assert.match(
    sent.find((item) => item[0] === 'email')[1].text,
    /https:\/\/crm\.example\.com\/uploads\/saffron\/plan\.png/,
  );
});

test('email-only follow-up does not resend assets already sent in the chat', async () => {
  let chatSends = 0;
  const result = await deliverPropertyMedia({
    assets: [{ url: 'https://cdn.example.com/photo.jpg', kind: 'image', type_name: '2 BHK' }],
    phone: '919876543210',
    email: 'buyer@example.com',
    emailRequested: true,
    whatsappRequested: false,
    publicUrl: 'https://crm.example.com',
    emailConfigured: true,
    sendImage: async () => {
      chatSends += 1;
      return {};
    },
    sendVideo: async () => ({}),
    sendEmail: async () => ({ ok: true }),
  });
  assert.equal(chatSends, 0);
  assert.deepEqual(result.whatsapp, []);
  assert.equal(result.email.status, 'accepted');
});

test('records a failed email recipient and does not call the mail provider', async () => {
  let emailCalls = 0;
  const result = await deliverPropertyMedia({
    assets: [{ url: 'https://cdn.example.com/photo.jpg', kind: 'image', type_name: '1 BHK' }],
    phone: '919876543210',
    email: 'not-an-email',
    emailRequested: true,
    publicUrl: 'https://crm.example.com',
    emailConfigured: true,
    sendImage: async () => ({ messages: [{ id: 'wa-photo' }] }),
    sendVideo: async () => ({}),
    sendEmail: async () => {
      emailCalls += 1;
      return { ok: true };
    },
  });
  assert.equal(emailCalls, 0);
  assert.equal(result.whatsapp[0].status, 'accepted');
  assert.equal(result.email.status, 'failed');
  assert.match(result.email.error, /valid buyer email/i);
});

test('records WhatsApp failures per asset while continuing with other media', async () => {
  const result = await deliverPropertyMedia({
    assets: [
      { url: 'photo.jpg', kind: 'image', type_name: '3 BHK' },
      { url: 'tour.mp4', kind: 'video', type_name: '3 BHK' },
    ],
    phone: '919876543210',
    publicUrl: 'https://crm.example.com',
    emailConfigured: false,
    sendImage: async () => {
      throw new Error('Meta unavailable');
    },
    sendVideo: async () => ({ messages: [{ id: 'wa-video' }] }),
  });
  assert.deepEqual(
    result.whatsapp.map((item) => item.status),
    ['failed', 'accepted'],
  );
  assert.match(result.whatsapp[0].error, /Meta unavailable/);
});
