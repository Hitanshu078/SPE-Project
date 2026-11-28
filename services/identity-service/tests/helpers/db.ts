import { Pool } from 'pg';
import { assertTestDatabaseUrl } from '../../src/db/migrate.js';

/** TEST_DATABASE_URL, verified to point at a *_test / *_test_db database. */
export function testDatabaseUrl(): string {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) {
    throw new Error(
      'TEST_DATABASE_URL is not set. Add it to services/identity-service/.env (see .env.example).',
    );
  }
  assertTestDatabaseUrl(url);
  return url;
}

export function createTestPool(): Pool {
  return new Pool({ connectionString: testDatabaseUrl(), max: 5 });
}

/**
 * A pool pointing at a port where nothing listens, to simulate PostgreSQL being down.
 * Port 1 is reserved and refuses connections immediately on localhost.
 */
export function createUnreachablePool(): Pool {
  return new Pool({
    connectionString: 'postgres://nobody:nothing@127.0.0.1:1/identity_test_db',
    connectionTimeoutMillis: 500,
  });
}

/** Removes all rows created by tests. Seed data (roles) is left untouched. */
export async function resetDatabase(pool: Pool): Promise<void> {
  await pool.query('TRUNCATE TABLE refresh_tokens, users RESTART IDENTITY CASCADE');
}
