import { getAppContext } from '@forge/api';
import { migrationRunner } from '@forge/sql';
import { SCHEMA_MIGRATIONS } from './schema';

const migrationPromisesByTenant = new Map<string, Promise<void>>();
let migrationsEnqueued = false;

function enqueueMigrationsOnce(): void {
  if (migrationsEnqueued) return;
  for (const migration of SCHEMA_MIGRATIONS) {
    migrationRunner.enqueue(migration.name, migration.statement);
  }
  migrationsEnqueued = true;
}

function getTenantMigrationKey(): string {
  try {
    const ctx = getAppContext();
    return ctx.installationAri?.toString() || 'default';
  } catch {
    return 'default';
  }
}

/**
 * Runs Forge SQL schema migrations explicitly (used by app install/upgrade triggers).
 */
export async function runDatabaseMigrations(): Promise<string[]> {
  enqueueMigrationsOnce();
  return migrationRunner.run();
}

/**
 * Ensures Forge SQL schema migrations run idempotently once per cold start per tenant,
 * deduplicating concurrent invocations via a single-flight promise without re-enqueuing on retry.
 */
export async function ensureDatabaseReady(): Promise<void> {
  const tenantKey = getTenantMigrationKey();
  let promise = migrationPromisesByTenant.get(tenantKey);
  if (!promise) {
    enqueueMigrationsOnce();
    promise = migrationRunner
      .run()
      .then(() => undefined)
      .catch((err: unknown) => {
        migrationPromisesByTenant.delete(tenantKey);
        throw err;
      });
    migrationPromisesByTenant.set(tenantKey, promise);
  }
  await promise;
}
