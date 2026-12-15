import { many, runWithTenant } from '../db.js';
import { catalogWorkspaces, forWorkspaceBatches } from '../lib/tenant-catalog.js';
import { fail } from '../lib/auth.js';

export const integrationKey = (channel, id) => `${channel}:${id}`;
const validAsset = (id) => typeof id === 'string' && id.length > 0 && id.length <= 160;

// A shared callback can carry events for several workspaces. Find the unique
// owner of each asset against the current tenant integration settings.
export async function findSharedOwners(assets, bridgeSecret = '') {
  const ids = (channel) => [
    ...new Set(
      assets
        .filter((asset) => asset.channel === channel && validAsset(asset.id))
        .map((asset) => asset.id),
    ),
  ];
  const args = [ids('whatsapp'), ids('page'), ids('instagram'), ids('leadsathi'), bridgeSecret];
  if (args.slice(0, 4).every((list) => !list.length)) return new Map();
  try {
    const workspaces = await catalogWorkspaces();
    const owners = new Map();
    let failure;
    await forWorkspaceBatches(workspaces, async (tenant) => {
      // Wait for all lookups in the batch before failing so no work escapes this request.
      try {
        const matches = await runWithTenant(tenant, () =>
          many(
            `
          SELECT 'whatsapp' AS channel, phone_number_id AS id FROM wa_numbers WHERE phone_number_id=ANY($1::text[])
          UNION ALL SELECT 'page', page_id FROM meta_pages WHERE page_id=ANY($2::text[])
          UNION ALL SELECT 'instagram', instagram_account_id FROM meta_pages WHERE instagram_account_id=ANY($3::text[])
          UNION ALL SELECT 'leadsathi', id::text FROM orgs WHERE id=ANY($4::uuid[]) AND bridge_secret=$5`,
            args,
          ),
        );
        for (const match of matches) {
          const key = integrationKey(match.channel, match.id);
          if (owners.has(key)) {
            owners.set(key, null);
            console.warn('[shared webhook] Multiple registrations for', key);
          } else owners.set(key, tenant);
        }
      } catch (error) {
        failure ||= error;
        console.error('[shared webhook] Could not check workspace', tenant.slug, error.message);
      }
    });
    if (failure) throw failure;
    return owners;
  } catch {
    throw fail(503, 'Integration routing is temporarily unavailable.');
  }
}
