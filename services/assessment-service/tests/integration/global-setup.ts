import { fileURLToPath } from 'node:url';
import { runner } from 'node-pg-migrate';

/**
 * Runs once before the integration suite: reverts every migration, then re-applies them all, so
 * each run starts from an empty schema and every down migration is proven to work.
 *
 * Self-contained on purpose: Vitest loads globalSetup outside the test pipeline, where workspace
 * packages do not resolve to their TypeScript source. The options mirror migrate() in
 * @yoursarthi/common (same table, single transaction, advisory lock).
 */
export default async function setup(): Promise<void> {
  const databaseUrl = process.env.TEST_DATABASE_URL;
  if (!databaseUrl) throw new Error('TEST_DATABASE_URL is not set (see .env.example).');
  const name = decodeURIComponent(new URL(databaseUrl).pathname.slice(1));
  if (!/_test(_db)?$/.test(name)) {
    throw new Error(
      `Refusing to use database "${name}" for tests: its name must end in "_test" or "_test_db".`,
    );
  }

  const silent = {
    debug: () => undefined,
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
  };
  const options = {
    databaseUrl,
    dir: fileURLToPath(new URL('../../migrations', import.meta.url)),
    migrationsTable: 'pgmigrations',
    checkOrder: true,
    singleTransaction: true,
    logger: silent,
  };
  await runner({ ...options, direction: 'down', count: Infinity });
  await runner({ ...options, direction: 'up', count: Infinity });
}
