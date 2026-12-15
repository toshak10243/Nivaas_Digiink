import pg from 'pg';
import { config } from '../src/config.js';
import { deriveDbUrl } from '../src/lib/tenant-db.js';
import { migrateTenantDatabase } from './setup-db.js';
import { withTenantLifecycle } from '../src/services/tenant-provisioner.js';

export async function upgradeRegisteredTenants() {
  const defaultName = decodeURIComponent(new URL(config.databaseUrl).pathname.slice(1));
  return withTenantLifecycle(async (_one, master) => {
    const { rows: catalog } = await master.query(
      `SELECT slug,db_name FROM tenants
      WHERE provisioning_state='ready' AND deletion_state IN ('none','scheduled') AND db_name<>$1 ORDER BY slug`,
      [defaultName],
    );
    for (const tenant of catalog) {
      const client = new pg.Client({
        connectionString: deriveDbUrl(tenant.db_name),
        connectionTimeoutMillis: 5000,
      });
      try {
        await client.connect();
        await migrateTenantDatabase(client);
      } catch (error) {
        throw new Error(`Could not upgrade tenant ${tenant.slug}: ${error.message}`, {
          cause: error,
        });
      } finally {
        await client.end().catch(() => {});
      }
    }
  });
}
