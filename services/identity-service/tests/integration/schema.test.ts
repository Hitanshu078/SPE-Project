import { randomBytes, randomUUID } from 'node:crypto';
import { DatabaseError } from 'pg';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestPool, resetDatabase } from '../helpers/db.js';

/**
 * Database-level guarantees. These hold even if application code has a bug, so they are tested
 * directly against the migrated schema rather than through the API.
 */
const pool = createTestPool();
const FAKE_HASH = '$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHQ$aGFzaGhhc2g';

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await resetDatabase(pool);
});

function firstRow<T>(rows: T[]): T {
  const [row] = rows;
  if (row === undefined) throw new Error('expected the query to return a row');
  return row;
}

async function insertUser(fields: { email?: string; role?: string; passwordHash?: string } = {}) {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO users (name, email, password_hash, role)
     VALUES ($1, $2, $3, COALESCE($4, 'STUDENT')) RETURNING id`,
    [
      'Test User',
      fields.email ?? `${randomUUID()}@example.com`,
      fields.passwordHash ?? FAKE_HASH,
      fields.role ?? null,
    ],
  );
  return firstRow(rows).id;
}

async function insertToken(
  userId: string,
  fields: {
    hash?: Buffer;
    revokedAt?: Date | null;
    reason?: string | null;
    replacedBy?: string;
  } = {},
) {
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO refresh_tokens
       (user_id, token_hash, family_id, expires_at, revoked_at, revoked_reason, replaced_by_token_id)
     VALUES ($1, $2, $3, now() + interval '7 days', $4, $5, $6) RETURNING id`,
    [
      userId,
      fields.hash ?? randomBytes(32),
      randomUUID(),
      fields.revokedAt ?? null,
      fields.reason ?? null,
      fields.replacedBy ?? null,
    ],
  );
  return firstRow(rows).id;
}

/** Asserts that the promise fails with the given SQLSTATE and constraint name. */
async function expectViolation(promise: Promise<unknown>, code: string, constraint: string) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(DatabaseError);
  expect(error).toMatchObject({ code, constraint });
}

const UNIQUE = '23505';
const CHECK = '23514';
const FOREIGN_KEY = '23503';

describe('roles', () => {
  it('is seeded with exactly ADMIN, FACULTY and STUDENT', async () => {
    const { rows } = await pool.query<{ code: string }>('SELECT code FROM roles ORDER BY code');
    expect(rows.map((r) => r.code)).toEqual(['ADMIN', 'FACULTY', 'STUDENT']);
  });

  it('cannot be deleted while a user holds it', async () => {
    await insertUser({ role: 'FACULTY' });
    // Which SQLSTATE a RESTRICT violation raises differs between PostgreSQL minor releases
    // (23001 in older 16.x, 23503 in 16.16), so assert the declared rule from the catalog and
    // accept either code for the failed delete.
    const { rows } = await pool.query<{ confdeltype: string }>(
      `SELECT confdeltype FROM pg_constraint WHERE conname = 'users_role_fkey'`,
    );
    expect(firstRow(rows).confdeltype).toBe('r'); // r = RESTRICT, a = NO ACTION
    const error = await pool.query(`DELETE FROM roles WHERE code = 'FACULTY'`).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(DatabaseError);
    expect(error).toMatchObject({ constraint: 'users_role_fkey' });
    expect(['23001', FOREIGN_KEY]).toContain((error as DatabaseError).code);
  });
});

describe('users', () => {
  it('defaults to role STUDENT, active, with a generated UUID and timestamps', async () => {
    const id = await insertUser();
    const { rows } = await pool.query<{ role: string; is_active: boolean; created_at: Date }>(
      'SELECT role, is_active, created_at FROM users WHERE id = $1',
      [id],
    );
    const user = firstRow(rows);

    expect(user).toMatchObject({ role: 'STUDENT', is_active: true });
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(user.created_at).toBeInstanceOf(Date);
  });

  it('rejects a duplicate email', async () => {
    await insertUser({ email: 'dup@example.com' });
    await expectViolation(insertUser({ email: 'dup@example.com' }), UNIQUE, 'users_email_unique');
  });

  it.each(['Mixed@Example.com', ' padded@example.com'])(
    'rejects the non-normalised email %j',
    async (email) => {
      await expectViolation(insertUser({ email }), CHECK, 'users_email_normalized');
    },
  );

  it('rejects an unknown role', async () => {
    await expectViolation(insertUser({ role: 'SUPERUSER' }), FOREIGN_KEY, 'users_role_fkey');
  });

  it('rejects a password_hash that is not an argon2 hash', async () => {
    await expectViolation(
      insertUser({ passwordHash: 'hunter2' }),
      CHECK,
      'users_password_hash_format',
    );
  });

  it('bumps updated_at on update', async () => {
    const id = await insertUser();
    await pool.query(`UPDATE users SET name = 'Renamed' WHERE id = $1`, [id]);

    const { rows } = await pool.query<{ created_at: Date; updated_at: Date }>(
      'SELECT created_at, updated_at FROM users WHERE id = $1',
      [id],
    );
    const user = firstRow(rows);
    expect(user.updated_at.getTime()).toBeGreaterThan(user.created_at.getTime());
  });
});

describe('refresh_tokens', () => {
  it('requires a 32-byte SHA-256 hash', async () => {
    const userId = await insertUser();
    await expectViolation(
      insertToken(userId, { hash: randomBytes(31) }),
      CHECK,
      'refresh_tokens_token_hash_sha256',
    );
  });

  it('rejects a duplicate token hash', async () => {
    const userId = await insertUser();
    const hash = randomBytes(32);
    await insertToken(userId, { hash });
    await expectViolation(
      insertToken(userId, { hash }),
      UNIQUE,
      'refresh_tokens_token_hash_unique',
    );
  });

  it('requires revoked_at and revoked_reason to be set together', async () => {
    const userId = await insertUser();
    await expectViolation(
      insertToken(userId, { revokedAt: new Date() }),
      CHECK,
      'refresh_tokens_revocation_consistent',
    );
  });

  it('rejects an unknown revocation reason', async () => {
    const userId = await insertUser();
    await expectViolation(
      insertToken(userId, { revokedAt: new Date(), reason: 'EXPIRED' }),
      CHECK,
      'refresh_tokens_revoked_reason_valid',
    );
  });

  it('only allows replaced_by_token_id on a token revoked by rotation', async () => {
    const userId = await insertUser();
    const successor = await insertToken(userId);
    await expectViolation(
      insertToken(userId, { revokedAt: new Date(), reason: 'LOGOUT', replacedBy: successor }),
      CHECK,
      'refresh_tokens_replacement_implies_rotated',
    );
    await insertToken(userId, { revokedAt: new Date(), reason: 'ROTATED', replacedBy: successor });
  });

  it('is deleted together with its user (ON DELETE CASCADE)', async () => {
    const userId = await insertUser();
    await insertToken(userId);
    await insertToken(userId);

    await pool.query('DELETE FROM users WHERE id = $1', [userId]);

    const { rows } = await pool.query('SELECT 1 FROM refresh_tokens WHERE user_id = $1', [userId]);
    expect(rows).toHaveLength(0);
  });

  it('has indexes for token lookup, family revocation and per-user revocation', async () => {
    const { rows } = await pool.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes WHERE tablename = 'refresh_tokens' ORDER BY indexname`,
    );
    expect(rows.map((r) => r.indexname)).toEqual([
      'refresh_tokens_family_id_idx',
      'refresh_tokens_pkey',
      'refresh_tokens_token_hash_unique',
      'refresh_tokens_user_id_idx',
    ]);
  });
});
