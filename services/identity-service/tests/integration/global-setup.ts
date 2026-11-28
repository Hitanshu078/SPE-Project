import { migrate } from '../../src/db/migrate.js';
import { testDatabaseUrl } from '../helpers/db.js';

/**
 * Runs once before the integration suite: reverts every migration, then re-applies them all.
 * Starting from an empty schema each run keeps tests deterministic, and it continuously proves
 * that every down migration really reverses its up migration.
 */
export default async function setup(): Promise<void> {
  const databaseUrl = testDatabaseUrl();
  await migrate({ databaseUrl, direction: 'down', count: Infinity });
  await migrate({ databaseUrl, direction: 'up' });
}
