/**
 * Migration CLI. Compiled with the service, so containers can run it without dev tooling:
 *
 *   node dist/db/migrate-cli.js up            apply all pending migrations
 *   node dist/db/migrate-cli.js down [n|all]  revert the last n (default 1) migrations
 *   ... --test                                target TEST_DATABASE_URL instead of DATABASE_URL
 *
 * Reverting in production additionally requires --allow-production.
 */
import { postgresUrl } from '../config/env.js';
import { assertTestDatabaseUrl, migrate, type MigrationLogger } from './migrate.js';

const USAGE = 'usage: migrate-cli <up|down> [count|all] [--test] [--allow-production]';

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

function parseCount(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  if (raw === 'all') return Infinity;
  const count = Number(raw);
  if (!Number.isInteger(count) || count < 1) fail(`invalid count "${raw}"\n${USAGE}`);
  return count;
}

const args = process.argv.slice(2);
const flags = new Set(args.filter((arg) => arg.startsWith('--')));
const [direction, rawCount, ...extra] = args.filter((arg) => !arg.startsWith('--'));

if ((direction !== 'up' && direction !== 'down') || extra.length > 0) fail(USAGE);

const useTestDb = flags.has('--test');
const envVar = useTestDb ? 'TEST_DATABASE_URL' : 'DATABASE_URL';
const parsedUrl = postgresUrl.safeParse(process.env[envVar]);
if (!parsedUrl.success) {
  fail(`${envVar} ${parsedUrl.error.issues[0]?.message ?? 'is invalid'}`);
}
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
  const ran = await migrate({ databaseUrl, direction, count: parseCount(rawCount), logger });
  process.stdout.write(
    ran.length === 0
      ? `No migrations to run (${envVar}).\n`
      : `Migrated ${direction} (${envVar}): ${ran.join(', ')}\n`,
  );
} catch (error) {
  fail(`Migration failed: ${(error as Error).message}`);
}
