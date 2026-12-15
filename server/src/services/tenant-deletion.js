import { config } from '../config.js';
import { fail } from '../lib/auth.js';
import { text, uuid } from '../lib/validate.js';
import { tenantPoolManager } from '../lib/tenant-db.js';
import {
  databaseMarker,
  isManagedDatabaseName,
  lookupManagedDatabase,
  tenantDatabaseClient,
  withTenantLifecycle,
} from './tenant-provisioner.js';

async function findTenant(one, id) {
  const tenant = await one('SELECT * FROM tenants WHERE id=$1', [uuid(id, 'Workspace ID')]);
  if (!tenant) throw fail(404, 'Workspace not found.');
  return tenant;
}

export async function scheduleTenantDeletion(id, actorId) {
  return withTenantLifecycle(async (one) => {
    const tenant = await findTenant(one, id);
    if (tenant.deletion_state === 'scheduled') return tenant;
    if (tenant.deletion_state !== 'none')
      throw fail(409, 'This workspace already has a deletion record.');
    if (tenant.subscription_status !== 'suspended')
      throw fail(409, 'Suspend the workspace before scheduling deletion.');
    const updated = await one(
      `UPDATE tenants SET deletion_state='scheduled', delete_after=now()+interval '7 days',
      deletion_requested_by=$2, updated_at=now() WHERE id=$1 AND subscription_status='suspended' RETURNING *`,
      [id, actorId],
    );
    if (!updated) throw fail(409, 'The workspace changed. Reload it before scheduling deletion.');
    return updated;
  });
}

export async function cancelTenantDeletion(id) {
  return withTenantLifecycle(async (one) => {
    const tenant = await findTenant(one, id);
    if (tenant.deletion_state !== 'scheduled')
      throw fail(409, 'Only scheduled deletions can be canceled.');
    const updated = await one(
      `UPDATE tenants SET deletion_state='none', delete_after=NULL,
      deletion_requested_by=NULL, updated_at=now() WHERE id=$1 RETURNING *`,
      [id],
    );
    return updated;
  });
}

async function purgeDatabase(tenant) {
  if (!tenant.managed_database) return;
  if (!isManagedDatabaseName(tenant.db_name))
    throw new Error('The database name is outside the managed workspace namespace.');
  const primary = new URL(config.databaseUrl);
  const masterName =
    config.masterDatabaseUrl &&
    decodeURIComponent(new URL(config.masterDatabaseUrl).pathname.slice(1));
  if (
    tenant.db_name === decodeURIComponent(primary.pathname.slice(1)) ||
    tenant.db_name === masterName
  ) {
    throw new Error('The database is still configured as an application or master database.');
  }
  await tenantPoolManager.closePool(tenant.db_name);
  const root = tenantDatabaseClient('postgres');
  try {
    await root.connect();
    const database = await lookupManagedDatabase(root, tenant.db_name);
    if (!database) return;
    if (database.marker !== databaseMarker(tenant.id))
      throw new Error('The database ownership marker does not match the workspace.');
    await root.query(`DROP DATABASE "${tenant.db_name}" WITH (FORCE)`);
  } finally {
    await root.end().catch(() => {});
  }
}

export async function finalizeTenantDeletion(id, input = {}) {
  const slug = text(input.slug, 'Workspace slug confirmation', { optional: false, max: 30 });
  const backupRef = text(input.backup_ref, 'Verified backup reference', {
    optional: false,
    max: 200,
  });
  return withTenantLifecycle(async (one) => {
    const tenant = await findTenant(one, id);
    if (slug !== tenant.slug) throw fail(400, 'Type the workspace slug exactly.');
    if (tenant.deletion_state === 'deleted') return tenant;
    if (
      !['scheduled', 'purging'].includes(tenant.deletion_state) ||
      tenant.subscription_status !== 'suspended'
    ) {
      throw fail(409, 'Suspend the workspace and schedule deletion first.');
    }
    if (!tenant.delete_after || new Date(tenant.delete_after) > new Date())
      throw fail(409, 'The seven-day recovery period has not ended.');
    if (tenant.slug === config.defaultTenantSlug)
      throw fail(409, 'Remove the root hostname alias before deleting this workspace.');
    await one(
      `UPDATE tenants SET deletion_state='purging', deletion_backup_ref=COALESCE(deletion_backup_ref,$2),
      deletion_error=NULL, updated_at=now() WHERE id=$1 RETURNING id`,
      [id, backupRef],
    );
    try {
      await purgeDatabase(tenant);
    } catch (error) {
      console.error('[tenant-deletion]', tenant.slug, error.message);
      await one(`UPDATE tenants SET deletion_error=$2, updated_at=now() WHERE id=$1 RETURNING id`, [
        id,
        'Database removal could not finish. Check the server logs before retrying.',
      ]);
      throw fail(
        503,
        'Workspace deletion could not finish. The workspace remains suspended and the operation can be retried.',
      );
    }
    return one(
      `UPDATE tenants SET deletion_state='deleted', deleted_at=now(), updated_at=now()
      WHERE id=$1 RETURNING *`,
      [id],
    );
  });
}
