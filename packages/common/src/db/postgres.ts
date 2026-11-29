import pg from 'pg';
import type { Logger } from 'pino';

export type Pool = pg.Pool;
export type PoolClient = pg.PoolClient;
/** Anything that can run a query: the pool, or a client checked out for a transaction. */
export type Db = pg.Pool | pg.PoolClient;

export interface PoolOptions {
  url: string;
  max: number;
  /** Shown in pg_stat_activity, so DBAs can see which service holds a connection. */
  applicationName: string;
  /** Server-side cap so a runaway query cannot hold a connection indefinitely. Default 10 s. */
  statementTimeoutMs?: number;
}

export function createPool(options: PoolOptions, logger: Logger): pg.Pool {
  const pool = new pg.Pool({
    connectionString: options.url,
    max: options.max,
    idleTimeoutMillis: 30_000,
    // Fail fast instead of queueing requests forever when the database is unreachable.
    connectionTimeoutMillis: 5_000,
    statement_timeout: options.statementTimeoutMs ?? 10_000,
    application_name: options.applicationName,
  });

  // An idle client can error (e.g. the server restarts). Without a listener this would crash the
  // process; the pool discards the broken client and creates a new one on demand.
  pool.on('error', (error) => {
    logger.error({ err: error }, 'idle PostgreSQL client error');
  });

  return pool;
}

/** Rejects with a timeout error if `promise` does not settle within `ms`. */
export async function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`${what} timed out after ${ms}ms`));
    }, ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Resolves if PostgreSQL answers `SELECT 1` within `timeoutMs`; rejects otherwise. */
export async function pingDatabase(pool: pg.Pool, timeoutMs: number): Promise<void> {
  await withTimeout(pool.query('SELECT 1'), timeoutMs, 'database ping');
}

/**
 * Runs `work` inside a transaction on a dedicated connection. Commits if it resolves, rolls back
 * and rethrows if it rejects, and always returns the connection to the pool.
 */
export async function withTransaction<T>(
  pool: pg.Pool,
  work: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

const UNIQUE_VIOLATION = '23505';
/** 23503 foreign_key_violation (NO ACTION) and 23001 restrict_violation (ON DELETE RESTRICT). */
const FOREIGN_KEY_VIOLATIONS = new Set(['23503', '23001']);

/** True if `error` is PostgreSQL's unique-violation error (for `constraint`, if given). */
export function isUniqueViolation(error: unknown, constraint?: string): boolean {
  return (
    error instanceof pg.DatabaseError &&
    error.code === UNIQUE_VIOLATION &&
    (constraint === undefined || error.constraint === constraint)
  );
}

/** True if `error` is a PostgreSQL foreign-key or RESTRICT violation (for `constraint`, if given). */
export function isForeignKeyViolation(error: unknown, constraint?: string): boolean {
  return (
    error instanceof pg.DatabaseError &&
    FOREIGN_KEY_VIOLATIONS.has(error.code ?? '') &&
    (constraint === undefined || error.constraint === constraint)
  );
}

/** PostgreSQL NUMERIC columns arrive as strings; convert them (null stays null). */
export function toNumber(value: string | number | null): number | null {
  return value === null ? null : Number(value);
}
