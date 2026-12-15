import { email as validEmail } from '../lib/validate.js';

const photoTerms =
  /\b(photo(?:s)?|picture(?:s)?|image(?:s)?|pics?|interior|sample\s*flat)\b|फोटो|तस्वीर/i;
const layoutTerms = /\b(layout|floor\s*plans?|floorplans?|blueprint)\b|नक्शा|naksha/i;
const videoTerms = /\b(videos?|clip)\b|वीडियो/i;
const emailTerms = /\b(email|e-mail|mail me|by mail|to my mail)\b/i;
const followupTerms =
  /\b(send|bhej(?:o|na)?|dikha(?:o|na)?|show|share|yes|haan|ha|please|sure|them|these|it|email|e-mail|mail|also|[1-4]\s*bhk)\b/i;

export function detectMediaIntent(history, modelBhk = '', preference = '') {
  const turns = history.slice(-12);
  const customers = turns
    .map((message, i) => ({ ...message, i }))
    .filter((message) => message.sender === 'customer');
  const latest = customers.at(-1);
  if (!latest) return { requested: false, emailRequested: false, bhk: 0, kinds: [] };
  const hasTerms = (body) =>
    photoTerms.test(body) || layoutTerms.test(body) || videoTerms.test(body);
  const request = hasTerms(latest.body)
    ? latest
    : [...customers].reverse().find((message) => hasTerms(message.body));
  if (!request || (request !== latest && !followupTerms.test(latest.body)))
    return { requested: false, emailRequested: false, bhk: 0, kinds: [] };
  const text = `${request.body} ${request === latest ? '' : latest.body}`;
  const alreadySent = turns
    .slice(request.i + 1)
    .some(
      (message) =>
        message.sender === 'ai' && /^\[(?:photo|floor plan|video) sent:/i.test(message.body),
    );
  const emailRequested = emailTerms.test(text);
  if (alreadySent && !emailRequested && !hasTerms(latest.body))
    return { requested: false, emailRequested: false, whatsappRequested: false, bhk: 0, kinds: [] };
  const kinds = [
    ...(photoTerms.test(text) ? ['image'] : []),
    ...(layoutTerms.test(text) ? ['floorplan'] : []),
    ...(videoTerms.test(text) ? ['video'] : []),
  ];
  const bhkPattern = /\b([1-4])\s*(?:bhk|bed(?:room)?s?)\b/i;
  const requestedBhk = text.match(bhkPattern)?.[1];
  const modelMatch = String(modelBhk || '').match(/^\s*([1-4])\s*(?:bhk)?\s*$/i)?.[1];
  const preferenceBhk = String(preference || '').match(bhkPattern)?.[1];
  const historyBhk = [...turns]
    .reverse()
    .map((message) => String(message.body || '').match(bhkPattern)?.[1])
    .find(Boolean);
  return {
    requested: true,
    emailRequested,
    whatsappRequested: !alreadySent || hasTerms(latest.body),
    bhk: Number(requestedBhk || modelMatch || preferenceBhk || historyBhk || 0),
    kinds,
  };
}

const normalize = (value) =>
  String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** Match an explicit project name in customer messages; otherwise keep the lead's project. */
export function resolveMediaProject(projects, history, fallbackId) {
  const named = projects.map((project) => ({ project, name: normalize(project.name) }));
  for (const message of [...history].reverse()) {
    if (message.sender !== 'customer') continue;
    const customerText = ` ${normalize(message.body)} `;
    const matches = named.filter((item) => item.name && customerText.includes(` ${item.name} `));
    // Multiple distinct project names in the same message need clarification.
    const distinct = matches.filter(
      (item) =>
        !matches.some(
          (other) => other.name !== item.name && ` ${other.name} `.includes(` ${item.name} `),
        ),
    );
    if (distinct.length) return distinct.length === 1 ? distinct[0].project : null;
  }
  return projects.find((project) => project.id === fallbackId) || null;
}

export async function findMatchingMedia(many, projectId, bhk, kinds, limitPerKind = 3) {
  if (!projectId || !Number.isInteger(bhk) || bhk < 1 || bhk > 4) return [];
  const results = await Promise.all(
    kinds.map((kind) =>
      many(
        `SELECT m.url, m.title, m.kind, t.name AS type_name
      FROM media m JOIN unit_types t ON t.id = m.unit_type_id
      WHERE m.project_id = $1 AND t.bhk = $2 AND m.kind = $3
      ORDER BY m.sort, m.created_at LIMIT $4`,
        [projectId, bhk, kind, limitPerKind],
      ),
    ),
  );
  const seen = new Set();
  return results.flat().filter((item) => item?.url && !seen.has(item.url) && seen.add(item.url));
}

export async function deliverPropertyMedia({
  assets,
  phone,
  email,
  emailRequested = false,
  whatsappRequested = true,
  projectName = 'Property',
  bhk,
  publicUrl,
  emailConfigured,
  sendImage,
  sendVideo,
  sendEmail,
}) {
  const whatsapp = [];
  for (const asset of whatsappRequested ? assets : []) {
    const label =
      asset.kind === 'floorplan' ? 'Floor plan' : asset.kind === 'video' ? 'Video' : 'Photo';
    try {
      const caption =
        asset.kind === 'floorplan'
          ? `${asset.type_name} floor plan`
          : asset.kind === 'video'
            ? `${asset.type_name} video`
            : `${asset.type_name} sample flat`;
      const response =
        asset.kind === 'video'
          ? await sendVideo(phone, asset.url, caption)
          : await sendImage(phone, asset.url, caption);
      whatsapp.push({
        asset,
        label,
        status: 'accepted',
        externalId: response?.messages?.[0]?.id || null,
      });
    } catch (error) {
      whatsapp.push({
        asset,
        label,
        status: 'failed',
        error: String(error.message || error).slice(0, 800),
      });
    }
  }

  let emailResult = null;
  if (emailRequested) {
    try {
      if (!email) throw new Error('The lead has no email address on file');
      const to = validEmail(email, 'Buyer email', { optional: false });
      if (!emailConfigured) throw new Error('Email provider is not configured');
      const links = assets.map((asset) => {
        const url = new URL(asset.url, publicUrl);
        if (!['http:', 'https:'].includes(url.protocol))
          throw new Error('Unsupported property media link');
        const title = String(asset.title || `${asset.type_name} ${asset.kind}`).replace(
          /[&<>"']/g,
          (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char],
        );
        const label =
          asset.kind === 'floorplan' ? 'Floor plan' : asset.kind === 'video' ? 'Video' : 'Photo';
        return { href: url.toString(), title, label };
      });
      const introduction = `Here are the ${projectName}${bhk ? ` ${bhk} BHK` : ''} property visuals you requested:`;
      const text = `${introduction}\n\n${links.map((item) => `${item.label}: ${item.title} — ${item.href}`).join('\n')}`;
      const htmlLinks = links
        .map(
          (item) =>
            `<li><b>${item.label}:</b> <a href="${item.href.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}">${item.title}</a></li>`,
        )
        .join('');
      const response = await sendEmail({
        to,
        subject: `${projectName}${bhk ? ` · ${bhk} BHK` : ''} photos, videos and layout`,
        text,
        html: `<p>${introduction}</p><ul>${htmlLinks}</ul>`,
      });
      if (!response?.ok || response.simulated)
        throw new Error(response?.error || 'Email provider did not accept the message');
      emailResult = { status: 'accepted', to };
    } catch (error) {
      emailResult = { status: 'failed', error: String(error.message || error).slice(0, 800) };
    }
  }
  return { whatsapp, email: emailResult };
}
