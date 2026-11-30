/**
 * Detect customer intent to view photos, floorplans, or brochures.
 */
export function detectMediaIntent(history = [], bhkHint = '', prefHint = '') {
  const combinedText = Array.isArray(history)
    ? history.filter(m => m.sender === 'customer').map(m => m.body).join(' ')
    : String(history || '');

  const text = `${combinedText} ${bhkHint || ''} ${prefHint || ''}`.toLowerCase();

  const bhkMatch = text.match(/\b([1-5])\s*bhk\b/i);
  const bhk = bhkMatch ? bhkMatch[1] : (bhkHint ? String(bhkHint).replace(/\D/g, '') : null);

  const wantsPhotos = /\b(photo|image|pic|picture|tasveer|dekhna|dikhao|gallery)\b/i.test(combinedText);
  const wantsVideo = /\b(video|tour|walkthrough|reel)\b/i.test(combinedText);
  const wantsFloorplan = /\b(floorplan|floor plan|layout|map|naksha)\b/i.test(combinedText);
  const wantsBrochure = /\b(brochure|catalogue|catalog|pdf)\b/i.test(combinedText);

  const emailRequested = /\b(email|mail|inbox)\b/i.test(combinedText);
  const whatsappRequested = !emailRequested || /\b(whatsapp|wa|chat|yahan|yhin)\b/i.test(combinedText);

  const kinds = [];
  if (wantsPhotos) kinds.push('photo', 'image');
  if (wantsVideo) kinds.push('video');
  if (wantsFloorplan) kinds.push('floorplan');
  if (wantsBrochure) kinds.push('brochure');

  const requested = Boolean(wantsPhotos || wantsVideo || wantsFloorplan || wantsBrochure || bhkMatch);

  return {
    requested,
    bhk: bhk || null,
    kinds: kinds.length ? kinds : ['photo', 'floorplan'],
    emailRequested,
    whatsappRequested,
  };
}

/**
 * Resolves which project is being discussed from available projects and history.
 */
export function resolveMediaProject(projects = [], history = [], defaultProjectId = null) {
  if (!Array.isArray(projects) || !projects.length) return null;

  const combinedText = Array.isArray(history)
    ? history.map(m => m.body).join(' ').toLowerCase()
    : '';

  for (const p of projects) {
    if (p.name && combinedText.includes(p.name.toLowerCase())) {
      return p;
    }
  }

  if (defaultProjectId) {
    const found = projects.find(p => p.id === defaultProjectId);
    if (found) return found;
  }

  return projects[0] || null;
}

/**
 * Finds matching media records in database for a project and configuration.
 */
export async function findMatchingMedia(many, projectId, bhk, kinds = [], limit = 3) {
  if (!projectId) return [];
  try {
    const rows = await many(
      `SELECT m.*, ut.name AS type_name, ut.bhk
       FROM media m
       LEFT JOIN unit_types ut ON ut.id = m.unit_type_id
       WHERE m.project_id = $1
         AND ($2::text IS NULL OR ut.bhk::text = $2 OR m.title ILIKE '%' || $2 || '%')
       ORDER BY m.sort ASC, m.created_at DESC
       LIMIT $3`,
      [projectId, bhk ? String(bhk) : null, limit]
    );
    return rows;
  } catch (err) {
    console.error('[property-media] findMatchingMedia error:', err.message);
    return [];
  }
}

/**
 * Delivers requested property media over WhatsApp and/or email.
 */
export async function deliverPropertyMedia({
  assets = [],
  phone,
  email,
  emailRequested = false,
  whatsappRequested = true,
  projectName = '',
  bhk = '',
  publicUrl = '',
  emailConfigured = false,
  sendImage,
  sendVideo,
  sendEmail,
}) {
  const result = {
    whatsapp: [],
    email: null,
  };

  if (whatsappRequested && phone) {
    for (const asset of assets) {
      const url = asset.url?.startsWith('http')
        ? asset.url
        : `${publicUrl.replace(/\/$/, '')}/${String(asset.url || '').replace(/^\//, '')}`;
      const caption = asset.title || `${bhk ? `${bhk} BHK ` : ''}${projectName || 'Property'} ${asset.kind || 'Media'}`;
      const isVideo = asset.kind === 'video';

      try {
        let sent;
        if (isVideo && sendVideo) {
          sent = await sendVideo(phone, url, caption);
        } else if (sendImage) {
          sent = await sendImage(phone, url, caption);
        }
        result.whatsapp.push({
          label: isVideo ? 'Video' : 'Photo',
          asset,
          status: 'accepted',
          externalId: sent?.messages?.[0]?.id || null,
        });
      } catch (err) {
        result.whatsapp.push({
          label: isVideo ? 'Video' : 'Photo',
          asset,
          status: 'failed',
          error: err.message,
        });
      }
    }
  }

  if (emailRequested && email && emailConfigured && sendEmail) {
    try {
      const assetListHtml = assets
        .map(a => `<li><strong>${a.title || a.type_name || 'Property Asset'}:</strong> <a href="${a.url}">${a.url}</a></li>`)
        .join('');

      await sendEmail({
        to: email,
        subject: `${projectName || 'Property'} Media — ${bhk ? `${bhk} BHK` : 'Requested Details'}`,
        html: `
          <div style="font-family: sans-serif; padding: 20px;">
            <h2>Requested Media for ${projectName}</h2>
            <p>Here are the media files you requested:</p>
            <ul>${assetListHtml}</ul>
          </div>
        `,
      });

      result.email = { status: 'accepted', to: email };
    } catch (err) {
      result.email = { status: 'failed', to: email, error: err.message };
    }
  }

  return result;
}
