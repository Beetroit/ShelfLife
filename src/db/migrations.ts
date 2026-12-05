import { migrationRunner } from '@forge/sql';
import { SCHEMA_MIGRATIONS } from './schema';

let migrationPromise: Promise<void> | null = null;

/**
 * Ensures Forge SQL schema migrations run idempotently once per cold start,
 * deduplicating concurrent invocations via a single-flight promise.
 */
export async function ensureDatabaseReady(): Promise<void> {
  if (!migrationPromise) {
    migrationPromise = (async () => {
      for (const migration of SCHEMA_MIGRATIONS) {
        migrationRunner.enqueue(migration.name, migration.statement);
      }
      await migrationRunner.run();
    })().catch((err: unknown) => {
      migrationPromise = null;
      throw err;
    });
  }
  await migrationPromise;
}
