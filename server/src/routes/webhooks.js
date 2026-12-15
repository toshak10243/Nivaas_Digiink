// WhatsApp Cloud API webhook — one URL for the builder's main number and every agent number.
import { Router } from 'express';
import { config } from '../config.js';
import { one, runWithTenant } from '../db.js';
import { verifySignature } from '../services/meta.js';
import { inbound } from '../services/twin.js';
import { notify, notifyAdminsOnce, logLead } from '../services/notify.js';
import { assignLead } from '../services/routing.js';
import { phone as validPhone } from '../lib/validate.js';
import { parseMetaWebhook } from '../services/meta-events.js';
import { workspaceCanAutomate } from '../lib/tenant-catalog.js';
import { findSharedOwners, integrationKey } from '../services/tenant-integrations.js';
import { h } from '../lib/auth.js';

const r = Router();

async function eventRouter(req, assets) {
  if (!req.sharedIntegration) {
    return (_channel, _id, work) => (workspaceCanAutomate(req.tenant) ? work() : undefined);
  }
  const owners = await findSharedOwners(assets);
  return (channel, id, work) => {
    const tenant = owners.get(integrationKey(channel, id));
    if (tenant && workspaceCanAutomate(tenant)) return runWithTenant(tenant, work);
  };
}

// Facebook Lead Ads webhook verification (the same app-level verification token as WhatsApp).
r.get('/meta', (req, res) =>
  req.query['hub.mode'] === 'subscribe' && req.query['hub.verify_token'] === config.meta.verifyToken
    ? res.send(req.query['hub.challenge'])
    : res.sendStatus(403),
);

async function graphLead(leadgenId, token) {
  const url = new URL(
    `https://graph.facebook.com/${config.meta.graph.split('/').at(-1)}/${encodeURIComponent(leadgenId)}`,
  );
  url.searchParams.set('fields', 'id,created_time,field_data,ad_id,form_id,campaign_id,adset_id');
  url.searchParams.set('access_token', token);
  const response = await fetch(url, { signal: AbortSignal.timeout(20000) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.error)
    throw new Error(data.error?.message || `Meta lead fetch failed (${response.status})`);
  const fields = Object.fromEntries(
    (data.field_data || []).map((field) => [
      String(field.name || '').toLowerCase(),
      Array.isArray(field.values) ? field.values[0] : field.values,
    ]),
  );
  return { data, fields };
}

async function graphAd(adId, token) {
  if (!adId) return {};
  try {
    const url = new URL(
      `https://graph.facebook.com/${config.meta.graph.split('/').at(-1)}/${encodeURIComponent(adId)}`,
    );
    url.searchParams.set('fields', 'name,adset{name,campaign{name}}');
    url.searchParams.set('access_token', token);
    const response = await fetch(url, { signal: AbortSignal.timeout(12000) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.error) return {};
    return {
      ad_name: data.name || null,
      adset_name: data.adset?.name || null,
      campaign_name: data.adset?.campaign?.name || null,
    };
  } catch {
    return {};
  }
}

async function receiveLeadAd(pageId, leadgenId) {
  const page = await one(`SELECT * FROM meta_pages WHERE page_id=$1`, [String(pageId)]);
  if (!page) return;
  const { data, fields } = await graphLead(leadgenId, page.access_token);
  const ad = await graphAd(data.ad_id, page.access_token);
  const campaignName =
    ad.campaign_name || (data.campaign_id ? `Campaign ${data.campaign_id}` : null);
  const adsetName = ad.adset_name || (data.adset_id ? `Ad set ${data.adset_id}` : null);
  const adName = ad.ad_name || (data.ad_id ? `Ad ${data.ad_id}` : null);
  let phone = null;
  const rawPhone = fields.phone_number || fields.phone || fields.mobile_number || fields.mobile;
  if (rawPhone) {
    try {
      phone = validPhone(String(rawPhone), 'Phone', { optional: false })
        .replace(/\D/g, '')
        .replace(/^0+/, '');
    } catch {}
    if (phone && /^\d{10}$/.test(phone)) phone = `91${phone}`;
    if (phone && (phone.length < 10 || phone.length > 15)) phone = null;
  }
  if (!phone) {
    await notifyAdminsOnce(
      page.org_id,
      'integration_error',
      `Meta Lead Ad ${leadgenId} did not include a valid phone number; it needs manual review.`,
      '/leads',
    );
    await one(
      `INSERT INTO meta_lead_events (leadgen_id,org_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`,
      [String(leadgenId), page.org_id],
    );
    return;
  }
  const event = await one(
    `INSERT INTO meta_lead_events (leadgen_id,org_id) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING leadgen_id`,
    [String(leadgenId), page.org_id],
  );
  if (!event) return;
  try {
    let lead = await one(
      `SELECT id FROM leads WHERE org_id=$1 AND phone=$2 AND stage <> 'lost' ORDER BY created_at LIMIT 1`,
      [page.org_id, phone],
    );
    if (lead) {
      await one(
        `UPDATE leads SET campaign_name=COALESCE(campaign_name,$2), adset_name=COALESCE(adset_name,$3), ad_name=COALESCE(ad_name,$4),
        source_ref=COALESCE(source_ref,$2), updated_at=now() WHERE id=$1 RETURNING id`,
        [lead.id, campaignName, adsetName, adName],
      );
      await notifyAdminsOnce(
        page.org_id,
        'duplicate_lead',
        `Meta lead matched an existing customer (${phone}). Review the existing lead for campaign attribution.`,
        `/leads/${lead.id}`,
      );
    } else {
      const name =
        fields.full_name ||
        [fields.first_name, fields.last_name].filter(Boolean).join(' ') ||
        fields.name ||
        null;
      const email = fields.email || fields.email_address || null;
      lead = await one(
        `INSERT INTO leads (org_id,name,phone,email,source,source_ref,campaign_name,adset_name,ad_name,stage,temperature,notes)
        VALUES ($1,$2,$3,$4,'meta_lead_ads',$5,$5,$6,$7,'new','warm',$8) RETURNING id`,
        [
          page.org_id,
          name ? String(name).slice(0, 160) : null,
          phone,
          email ? String(email).slice(0, 254) : null,
          campaignName || (data.campaign_id ? String(data.campaign_id) : null),
          adsetName,
          adName,
          `Received from Facebook Lead Ads · Page: ${page.page_name || page.page_id} · Form: ${data.form_id || 'unknown'}`,
        ],
      );
      await logLead(
        lead.id,
        null,
        'created',
        `Imported from Facebook Lead Ads${campaignName ? ` campaign ${campaignName}` : ''}`,
      );
      await assignLead(lead.id, { reason: 'meta_lead_ads' });
    }
    await one(`UPDATE meta_lead_events SET lead_id=$2 WHERE leadgen_id=$1`, [
      String(leadgenId),
      lead.id,
    ]);
  } catch (error) {
    await one(`DELETE FROM meta_lead_events WHERE leadgen_id=$1`, [String(leadgenId)]);
    throw error;
  }
}

async function receiveMetaMessage(platform, accountId, event) {
  const page =
    platform === 'instagram'
      ? await one(
          `SELECT * FROM meta_pages WHERE instagram_account_id=$1
        AND (SELECT count(*) FROM meta_pages WHERE instagram_account_id=$1)=1`,
          [String(accountId)],
        )
      : await one(`SELECT * FROM meta_pages WHERE page_id=$1`, [String(accountId)]);
  const senderId = event.sender?.id;
  const message = event.message;
  if (!page || !senderId || !message || message.is_echo || senderId === String(accountId)) return;
  const body =
    message.text?.trim() ||
    (message.attachments || []).map((item) => `[${item.type || 'attachment'}]`).join(' ') ||
    '[Message]';
  let conversation = await one(
    `SELECT c.*, l.name, l.assigned_to FROM meta_conversations c JOIN leads l ON l.id=c.lead_id
    WHERE c.meta_page_id=$1 AND c.platform=$2 AND c.contact_id=$3`,
    [page.id, platform, String(senderId)],
  );
  if (!conversation) {
    let lead = await one(
      `INSERT INTO leads (org_id,name,source,source_ref,meta_contact_id,stage,temperature,notes)
      VALUES ($1,$2,$3,$4,$5,'new','warm',$6)
      ON CONFLICT (org_id,source,meta_contact_id) WHERE meta_contact_id IS NOT NULL DO NOTHING
      RETURNING id,name,assigned_to`,
      [
        page.org_id,
        `${platform === 'instagram' ? 'Instagram' : 'Messenger'} contact`,
        platform,
        page.page_name || page.page_id,
        String(senderId),
        `Inbound ${platform} conversation. Contact ID: ${senderId}`,
      ],
    );
    let assigned = null;
    if (lead) {
      await logLead(lead.id, null, 'created', `New inbound ${platform} conversation`);
      assigned = await assignLead(lead.id, { reason: `meta_${platform}`, handoff: false });
    } else {
      lead = await one(
        `SELECT id,name,assigned_to FROM leads WHERE org_id=$1 AND source=$2 AND meta_contact_id=$3`,
        [page.org_id, platform, String(senderId)],
      );
    }
    conversation = await one(
      `INSERT INTO meta_conversations (org_id,meta_page_id,lead_id,platform,contact_id)
      VALUES ($1,$2,$3,$4,$5) ON CONFLICT (meta_page_id,platform,contact_id) DO UPDATE SET contact_id=EXCLUDED.contact_id RETURNING *`,
      [page.org_id, page.id, lead.id, platform, String(senderId)],
    );
    conversation.name = lead.name;
    conversation.assigned_to = assigned?.id || lead.assigned_to || null;
  }
  const inserted = await one(
    `INSERT INTO meta_messages (conversation_id,sender,body,external_id,delivery_status,status_updated_at)
    VALUES ($1,'customer',$2,$3,'received',now()) ON CONFLICT (external_id) DO NOTHING RETURNING id`,
    [conversation.id, body.slice(0, 4000), message.mid || null],
  );
  if (!inserted) return;
  await one(`UPDATE meta_conversations SET last_customer_at=now() WHERE id=$1 RETURNING id`, [
    conversation.id,
  ]);
  await one(
    `UPDATE leads SET updated_at=now(), first_touch_at=COALESCE(first_touch_at,now()) WHERE id=$1 RETURNING id`,
    [conversation.lead_id],
  );
  await logLead(
    conversation.lead_id,
    null,
    'message',
    `${platform === 'instagram' ? 'Instagram' : 'Messenger'}: ${body.slice(0, 500)}`,
  );
  if (conversation.assigned_to)
    await notify(
      page.org_id,
      conversation.assigned_to,
      'meta_message',
      `New ${platform} message from ${conversation.name || 'a lead'}.`,
      `/chats?meta=${conversation.id}`,
    );
}

const metaChannel = (platform) => (platform === 'instagram' ? 'instagram' : 'page');

async function recordMetaDelivery({ platform, accountId, id }) {
  await one(
    `UPDATE meta_messages m SET delivery_status='delivered', status_updated_at=now()
    FROM meta_conversations c JOIN meta_pages p ON p.id=c.meta_page_id
    WHERE m.conversation_id=c.id AND m.external_id=$1 AND c.platform=$2 AND m.sender='agent'
      AND (CASE WHEN $2='instagram' THEN p.instagram_account_id ELSE p.page_id END)=$3 RETURNING m.id`,
    [id, platform, accountId],
  );
}

async function reportMetaFailure(channel, accountId, error) {
  const page = await one(
    `SELECT org_id FROM meta_pages WHERE
    (CASE WHEN $1='instagram' THEN instagram_account_id ELSE page_id END)=$2`,
    [channel, accountId],
  ).catch(() => null);
  if (page)
    await notifyAdminsOnce(
      page.org_id,
      'integration_error',
      `Meta webhook import failed: ${String(error.message).slice(0, 350)}`,
      '/settings',
    ).catch(() => {});
  console.error('[meta webhook]', channel, error.message);
}

r.post(
  '/meta',
  h(async (req, res) => {
    if (!verifySignature(req.rawBody, req.get('x-hub-signature-256'))) return res.sendStatus(401);
    const { leadAds, messages, deliveries } = parseMetaWebhook(req.body);
    const route = await eventRouter(req, [
      ...leadAds.map(({ pageId }) => ({ channel: 'page', id: pageId })),
      ...[...messages, ...deliveries].map(({ platform, accountId }) => ({
        channel: metaChannel(platform),
        id: accountId,
      })),
    ]);
    res.sendStatus(200);
    for (const { pageId, leadgenId } of leadAds)
      await route('page', pageId, async () => {
        try {
          await receiveLeadAd(pageId, leadgenId);
        } catch (error) {
          await reportMetaFailure('page', pageId, error);
        }
      });
    for (const { platform, accountId, event } of messages)
      await route(metaChannel(platform), accountId, async () => {
        try {
          await receiveMetaMessage(platform, accountId, event);
        } catch (error) {
          await reportMetaFailure(metaChannel(platform), accountId, error);
        }
      });
    for (const delivery of deliveries)
      await route(metaChannel(delivery.platform), delivery.accountId, async () => {
        try {
          await recordMetaDelivery(delivery);
        } catch (error) {
          await reportMetaFailure(metaChannel(delivery.platform), delivery.accountId, error);
        }
      });
  }),
);

r.use('/whatsapp', (_req, res, next) =>
  config.meta.whatsappWebhookEnabled ? next() : res.sendStatus(404),
);

r.get('/whatsapp', (req, res) =>
  req.query['hub.mode'] === 'subscribe' && req.query['hub.verify_token'] === config.meta.verifyToken
    ? res.send(req.query['hub.challenge'])
    : res.sendStatus(403),
);

async function receiveWhatsAppBatch(value, senderId, allowLegacyStatus) {
  const number = senderId
    ? await one('SELECT * FROM wa_numbers WHERE phone_number_id=$1', [senderId])
    : null;
  if (!number && !allowLegacyStatus) return;
  for (const status of value.statuses || []) {
    const delivery = String(status.status || '').toLowerCase();
    if (!status.id || !['sent', 'delivered', 'read', 'failed', 'deleted'].includes(delivery))
      continue;
    const error =
      (status.errors || [])
        .map((item) => [item.code, item.title || item.message].filter(Boolean).join(': '))
        .join('; ')
        .slice(0, 1000) || null;
    const updated = await one(
      `UPDATE chat_messages m SET delivery_status=$2, delivery_error=$3, status_updated_at=now()
      FROM chats c WHERE m.chat_id=c.id AND m.ext_id=$1
        AND ($4::uuid IS NULL OR c.wa_number_id=$4) RETURNING c.org_id,c.id AS chat_id`,
      [status.id, delivery, error, number?.id || null],
    );
    if (updated)
      await one(
        `UPDATE visit_reminder_deliveries SET status=$2,error=$3,updated_at=now()
      WHERE external_id=$1 AND org_id=$4 RETURNING id`,
        [status.id, delivery === 'deleted' ? 'failed' : delivery, error, updated.org_id],
      );
    if (delivery === 'failed' && updated) {
      await notifyAdminsOnce(
        updated.org_id,
        'integration_error',
        `WhatsApp reported a failed message${error ? `: ${error}` : '.'}`,
        `/chats/${updated.chat_id}`,
      );
    }
  }
  if (!number) return;
  const names = Object.fromEntries(
    (value.contacts || []).map((contact) => [contact.wa_id, contact.profile?.name]),
  );
  for (const message of value.messages || []) {
    const text =
      message.text?.body ||
      message.button?.text ||
      message.interactive?.button_reply?.title ||
      message.interactive?.list_reply?.title ||
      `[${message.type}]`;
    await inbound(number, {
      from: message.from,
      name: names[message.from],
      text,
      extId: message.id,
    });
  }
}

r.post(
  '/whatsapp',
  h(async (req, res) => {
    if (!verifySignature(req.rawBody, req.get('x-hub-signature-256'))) return res.sendStatus(401);
    const entries = Array.isArray(req.body?.entry) ? req.body.entry : [];
    const batches = entries.flatMap((entry) =>
      (Array.isArray(entry?.changes) ? entry.changes : []).map((change) => {
        const value = change?.value || {};
        return { value, senderId: String(value.metadata?.phone_number_id || '') };
      }),
    );
    const route = await eventRouter(
      req,
      batches.map(({ senderId }) => ({ channel: 'whatsapp', id: senderId })),
    );
    res.sendStatus(200);
    for (const { value, senderId } of batches)
      await route('whatsapp', senderId, async () => {
        try {
          // Older standalone delivery callbacks may omit the sender ID.
          await receiveWhatsAppBatch(
            value,
            senderId,
            !senderId && !req.sharedIntegration && !req.tenant,
          );
        } catch (error) {
          console.error('[whatsapp webhook]', error.message);
        }
      });
  }),
);

export default r;
