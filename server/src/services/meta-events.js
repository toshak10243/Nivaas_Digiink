/** Normalize webhook envelopes from Facebook Pages and Instagram Messaging. */
export function parseMetaWebhook(body) {
  const leadAds = [];
  const messages = [];
  const deliveryIds = [];
  for (const entry of body?.entry || []) {
    for (const change of entry.changes || []) {
      if (change.field === 'leadgen' && change.value?.leadgen_id && change.value?.page_id) {
        leadAds.push({ pageId: String(change.value.page_id), leadgenId: String(change.value.leadgen_id) });
      }
    }
    const platform = body?.object === 'instagram' ? 'instagram' : body?.object === 'page' ? 'messenger' : null;
    if (!platform) continue;
    for (const event of entry.messaging || []) {
      for (const id of event.delivery?.mids || []) if (id) deliveryIds.push(String(id));
      if (event.message && !event.message.is_echo) messages.push({ platform, accountId: String(entry.id), event });
    }
  }
  return { leadAds, messages, deliveryIds };
}
