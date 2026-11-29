import { runner, type RunnerOption } from 'node-pg-migrate';
import { postgresUrl } from '../config.js';

export const MIGRATIONS_TABLE = 'pgmigrations';

export type MigrationLogger = NonNullable<RunnerOption['logger']>;

export interface MigrateOptions {
  /** Absolute path of the service's `migrations/` folder. */
  dir: string;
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
    dir: options.dir,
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

const USAGE = 'usage: migrate-cli <up|down> [count|all] [--test] [--allow-production]';

/**
 * The migration command line shared by every service. Compiled with the service, so containers
 * can run it without dev tooling:
 *
 *   node dist/db/migrate-cli.js up            apply all pending migrations
 *   node dist/db/migrate-cli.js down [n|all]  revert the last n (default 1) migrations
 *   ... --test                                target TEST_DATABASE_URL instead of DATABASE_URL
 *
 * Reverting in production additionally requires --allow-production.
 */
export async function runMigrationCli(dir: string, argv = process.argv.slice(2)): Promise<void> {
  // A function declaration (not an arrow) so TypeScript narrows types after calls to it.
  function fail(message: string): never {
    process.stderr.write(`${message}\n`);
    process.exit(1);
  }
  const parseCount = (raw: string | undefined): number | undefined => {
    if (raw === undefined) return undefined;
    if (raw === 'all') return Infinity;
    const count = Number(raw);
    if (!Number.isInteger(count) || count < 1) fail(`invalid count "${raw}"\n${USAGE}`);
    return count;
  };

  const flags = new Set(argv.filter((arg) => arg.startsWith('--')));
  const [direction, rawCount, ...extra] = argv.filter((arg) => !arg.startsWith('--'));
  if ((direction !== 'up' && direction !== 'down') || extra.length > 0) fail(USAGE);

  const useTestDb = flags.has('--test');
  const envVar = useTestDb ? 'TEST_DATABASE_URL' : 'DATABASE_URL';
  const parsedUrl = postgresUrl.safeParse(process.env[envVar]);
  if (!parsedUrl.success) fail(`${envVar} ${parsedUrl.error.issues[0]?.message ?? 'is invalid'}`);
  const databaseUrl = parsedUrl.data;

  if (useTestDb) {
    try {
      assertTestDatabaseUrl(databaseUrl);
    } catch (error) {
      fail((error as Error).message);
    }
  }
  if (
    direction === 'down' &&
    process.env.NODE_ENV === 'production' &&
    !flags.has('--allow-production')
  ) {
    fail('refusing to revert migrations in production without --allow-production');
  }

  const logger: MigrationLogger = {
    debug: () => undefined,
    info: (message: string) => process.stdout.write(`${message}\n`),
    warn: (message: string) => process.stderr.write(`warn: ${message}\n`),
    error: (message: string) => process.stderr.write(`error: ${message}\n`),
  };

  try {
    const ran = await migrate({
      dir,
      databaseUrl,
      direction,
      count: parseCount(rawCount),
      logger,
    });
    process.stdout.write(
      ran.length === 0
        ? `No migrations to run (${envVar}).\n`
        : `Migrated ${direction} (${envVar}): ${ran.join(', ')}\n`,
    );
  } catch (error) {
    fail(`Migration failed: ${(error as Error).message}`);
  }
}
