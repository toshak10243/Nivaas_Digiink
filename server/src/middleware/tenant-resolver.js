// Subdomain Tenant Resolver Middleware
import { masterDb, runWithTenant } from '../lib/tenant-db.js';
import { config } from '../config.js';
import { isTenantDomain } from '../lib/tenant-catalog.js';

// Read the catalog on every request so suspension takes effect across app instances.
async function lookupTenantBySlug(slug) {
  return masterDb.one('SELECT * FROM tenants WHERE slug = $1 OR lower(custom_domain) = $1', [slug]);
}

const normalizeHost = (value) =>
  String(value || '')
    .trim()
    .toLowerCase()
    .replace(/\.$/, '')
    .split(':')[0];
const validTenantSlug = (value) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(value);

export function getTenantIdentifier(req, baseDomain = config.baseDomain) {
  const host = normalizeHost(req.headers?.host);
  const normalizedBaseDomain = normalizeHost(baseDomain);
  if (host && host.endsWith(`.${normalizedBaseDomain}`)) {
    return { slug: host.slice(0, -(normalizedBaseDomain.length + 1)), source: 'host' };
  }
  const localSelector =
    process.env.NODE_ENV !== 'production' && ['localhost', '127.0.0.1', ''].includes(host);
  if (localSelector && req.headers?.['x-tenant-slug'] !== undefined) {
    return { slug: String(req.headers['x-tenant-slug']).trim().toLowerCase(), source: 'header' };
  }
  if (localSelector && req.query?._tenant !== undefined) {
    return { slug: String(req.query._tenant).trim().toLowerCase(), source: 'query' };
  }
  // Custom domains are looked up by their full host name.
  if (host && host !== normalizedBaseDomain && !['localhost', '127.0.0.1'].includes(host)) {
    return { slug: host, source: 'custom-domain' };
  }
  return { slug: null, source: null };
}

/**
 * Express middleware that identifies tenant from Host header or X-Tenant-Slug,
 * sets req.tenant, and wraps the request chain in AsyncLocalStorage runWithTenant().
 */
export async function tenantResolver(req, res, next) {
  let { slug, source } = getTenantIdentifier(req);
  const host = normalizeHost(req.headers?.host);
  if (host === `admin.${config.baseDomain}`)
    return res.status(404).json({ error: 'Tenant workspace unavailable on this hostname' });
  if (source === 'host' && slug === 'www') {
    slug = null;
    source = null;
  }
  if (!slug && !source && config.saasMode) slug = config.defaultTenantSlug;
  if (!slug && !source && !config.saasMode) return runWithTenant(null, next);
  if (!slug || slug === 'admin' || slug === 'www')
    return res.status(404).json({ error: 'Tenant not found' });

  const isCustomDomain = source === 'custom-domain';
  if ((!isCustomDomain && !validTenantSlug(slug)) || (isCustomDomain && !isTenantDomain(slug))) {
    return res.status(400).json({ error: 'Invalid tenant identifier' });
  }
  let tenant;
  try {
    tenant = await lookupTenantBySlug(slug);
  } catch (err) {
    console.error('[tenant-resolver] Failed to lookup tenant:', err.message);
    return res.status(503).json({ error: 'Tenant lookup is temporarily unavailable' });
  }
  if (!tenant) return res.status(404).json({ error: 'Tenant not found' });
  if (tenant.deletion_state === 'deleted')
    return res.status(404).json({ error: 'Tenant not found' });
  if (tenant.provisioning_state && tenant.provisioning_state !== 'ready')
    return res.status(503).json({ error: 'Workspace setup is pending' });
  if (tenant.deletion_state && tenant.deletion_state !== 'none')
    return res.status(403).json({ error: 'Workspace is suspended' });
  if (tenant.subscription_status === 'suspended')
    return res.status(403).json({ error: 'Workspace is suspended' });
  req.tenant = tenant;

  // Run the rest of the request within this tenant's isolated DB context
  runWithTenant(tenant, () => {
    next();
  });
}

export function integrationTenantResolver(req, res, next) {
  const host = normalizeHost(req.headers?.host);
  if (config.saasMode && (host === config.baseDomain || host === `www.${config.baseDomain}`)) {
    req.sharedIntegration = true;
    return runWithTenant(null, next);
  }
  return tenantResolver(req, res, next);
}

export function platformOnly(req, res, next) {
  const host = normalizeHost(req.headers?.host);
  const local = process.env.NODE_ENV !== 'production' && ['localhost', '127.0.0.1'].includes(host);
  if (
    host === `admin.${config.baseDomain}` ||
    (local && !req.headers['x-tenant-slug'] && req.query?._tenant === undefined)
  )
    return next();
  return res.status(404).json({ error: 'Platform portal unavailable on this hostname' });
}
