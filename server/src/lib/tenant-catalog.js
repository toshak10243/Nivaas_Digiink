import { config } from '../config.js';
import { masterDb, tenantStorage } from '../db.js';
import { hasSubscriptionAccess } from './subscription-plans.js';

export const isTenantDomain = (domain) =>
  typeof domain === 'string' &&
  /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain);

export function workspacePublicUrl(tenant = tenantStorage.getStore()?.tenant) {
  if (!tenant) return config.publicUrl;
  const custom = tenant.custom_domain?.toLowerCase();
  return `https://${isTenantDomain(custom) ? custom : `${tenant.slug}.${config.baseDomain}`}`;
}

export function catalogWorkspaces() {
  return masterDb.many(`SELECT id,slug,db_name,custom_domain,plan_type,subscription_status,subscription_ends_at,deletion_state
    FROM tenants WHERE provisioning_state='ready' AND deletion_state IN ('none','scheduled') ORDER BY id`);
}

export const workspaceCanAutomate = (tenant) =>
  !tenant || (tenant.deletion_state === 'none' && hasSubscriptionAccess(tenant));

export async function forWorkspaceBatches(workspaces, visit) {
  for (let start = 0; start < workspaces.length; start += 4) {
    await Promise.all(workspaces.slice(start, start + 4).map(visit));
  }
}
