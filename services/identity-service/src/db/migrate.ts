import { fileURLToPath } from 'node:url';
import { runner, type RunnerOption } from 'node-pg-migrate';

/** Absolute path to `services/identity-service/migrations`, valid from both `src/` and `dist/`. */
export const MIGRATIONS_DIR = fileURLToPath(new URL('../../migrations', import.meta.url));

export const MIGRATIONS_TABLE = 'pgmigrations';

export type MigrationLogger = NonNullable<RunnerOption['logger']>;

export interface MigrateOptions {
  databaseUrl: string;
  direction: 'up' | 'down';
  /** Number of migrations to apply or revert. `Infinity` means all. */
  count?: number;
  logger?: MigrationLogger;
}

export const silentMigrationLogger: MigrationLogger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

/**
 * Applies or reverts versioned SQL migrations. All pending migrations run in one transaction,
 * and node-pg-migrate takes an advisory lock so two replicas cannot migrate concurrently.
 * Returns the names of the migrations that were run.
 */
export async function migrate(options: MigrateOptions): Promise<string[]> {
  const ran = await runner({
    databaseUrl: options.databaseUrl,
    dir: MIGRATIONS_DIR,
    migrationsTable: MIGRATIONS_TABLE,
    direction: options.direction,
    count: options.count ?? (options.direction === 'up' ? Infinity : 1),
    checkOrder: true,
    singleTransaction: true,
    logger: options.logger ?? silentMigrationLogger,
  });
  return ran.map((migration) => migration.name);
}

/**
 * Refuses any database whose name does not end in "_test" or "_test_db". Test helpers truncate
 * tables, so pointing them at the development database by mistake would destroy data.
 */
export function assertTestDatabaseUrl(databaseUrl: string): void {
  const name = decodeURIComponent(new URL(databaseUrl).pathname.replace(/^\//, ''));
  if (!/_test(_db)?$/.test(name)) {
    throw new Error(
      `Refusing to use database "${name}" for tests: its name must end in "_test" or "_test_db".`,
    );
  }
}
