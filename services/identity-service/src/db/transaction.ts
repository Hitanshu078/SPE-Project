import type { Pool, PoolClient } from 'pg';

/** Anything that can run a query: the pool, or a client checked out for a transaction. */
export type Db = Pool | PoolClient;

/**
 * Runs `work` inside a transaction on a dedicated connection. Commits if it resolves, rolls back
 * and rethrows if it rejects, and always returns the connection to the pool.
 */
export async function withTransaction<T>(
  pool: Pool,
  work: (client: PoolClient) => Promise<T>,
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
