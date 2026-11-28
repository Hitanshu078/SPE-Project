import { Pool } from 'pg';
import type { AppConfig } from '../config/env.js';
import type { Logger } from '../utils/logger.js';

export type { Pool };

export function createPool(config: AppConfig['database'], logger: Logger): Pool {
  const pool = new Pool({
    connectionString: config.url,
    max: config.poolMax,
    idleTimeoutMillis: 30_000,
    // Fail fast instead of queueing requests forever when the database is unreachable.
    connectionTimeoutMillis: 5_000,
    // Server-side cap so a runaway query cannot hold a connection indefinitely.
    statement_timeout: 10_000,
    application_name: 'identity-service',
  });

  // An idle client can error (e.g. the server restarts). Without a listener this would crash the
  // process; the pool discards the broken client and creates a new one on demand.
  pool.on('error', (error) => {
    logger.error({ err: error }, 'idle PostgreSQL client error');
  });

  return pool;
}

/** Resolves if PostgreSQL answers `SELECT 1` within `timeoutMs`; rejects otherwise. */
export async function pingDatabase(pool: Pool, timeoutMs: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`database ping timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });

  try {
    await Promise.race([pool.query('SELECT 1'), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
