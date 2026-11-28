import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  findByHashForUpdate,
  markRotated,
} from '../../src/repositories/refresh-tokens.repository.js';
import { hashRefreshToken } from '../../src/utils/refresh-token.js';
import { buildTestApp } from '../helpers/app.js';
import { login, registerUser } from '../helpers/auth.js';
import { createTestPool, resetDatabase } from '../helpers/db.js';

/**
 * Deterministic proof of the row lock that makes refresh-token rotation safe under concurrency.
 * (An HTTP-level race test can pass by luck of timing; this one cannot.)
 */
const pool = createTestPool();
const LOCK_NOT_AVAILABLE = '55P03';

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await resetDatabase(pool);
});

async function issuedTokenHash(): Promise<Buffer> {
  const app = buildTestApp(pool);
  await registerUser(app);
  return hashRefreshToken((await login(app)).refreshToken);
}

describe('findByHashForUpdate', () => {
  it('locks the token row: a second transaction cannot read it for update until the first ends', async () => {
    const tokenHash = await issuedTokenHash();
    const first = await pool.connect();
    const second = await pool.connect();
    try {
      await first.query('BEGIN');
      expect(await findByHashForUpdate(first, tokenHash)).not.toBeNull();

      await second.query('BEGIN');
      await second.query(`SET LOCAL lock_timeout = '200ms'`);
      await expect(findByHashForUpdate(second, tokenHash)).rejects.toMatchObject({
        code: LOCK_NOT_AVAILABLE,
      });
      await second.query('ROLLBACK');

      await first.query('COMMIT');

      // Once the first transaction has finished, the row can be locked again.
      await second.query('BEGIN');
      expect(await findByHashForUpdate(second, tokenHash)).not.toBeNull();
      await second.query('COMMIT');
    } finally {
      // Never hand a connection back mid-transaction, even when an assertion failed above.
      await Promise.all([first, second].map((c) => c.query('ROLLBACK').catch(() => undefined)));
      first.release();
      second.release();
    }
  });
});

describe('markRotated', () => {
  it('only rotates a token that is still active', async () => {
    await issuedTokenHash();
    const { rows } = await pool.query<{ id: string }>('SELECT id FROM refresh_tokens');
    const id = rows[0]?.id ?? '';
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      // Point at itself is forbidden by a CHECK, so use a second token as the successor.
      const successor = await client.query<{ id: string }>(
        `INSERT INTO refresh_tokens (user_id, token_hash, family_id, expires_at)
         SELECT user_id, sha256('successor'), family_id, expires_at FROM refresh_tokens WHERE id = $1
         RETURNING id`,
        [id],
      );
      const successorId = successor.rows[0]?.id ?? '';
      expect(await markRotated(client, id, successorId)).toBe(true);
      expect(await markRotated(client, id, successorId)).toBe(false); // already rotated
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
  });
});
