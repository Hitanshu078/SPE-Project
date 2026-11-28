import type { PoolClient } from 'pg';
import type { Db } from '../db/transaction.js';

export type RevocationReason = 'ROTATED' | 'LOGOUT' | 'LOGOUT_ALL' | 'REUSE_DETECTED';

/** A refresh-token row, plus `isExpired` computed by PostgreSQL's clock. */
export interface RefreshTokenRecord {
  id: string;
  userId: string;
  familyId: string;
  expiresAt: Date;
  revokedAt: Date | null;
  revokedReason: RevocationReason | null;
  replacedByTokenId: string | null;
  isExpired: boolean;
}

interface RefreshTokenRow {
  id: string;
  user_id: string;
  family_id: string;
  expires_at: Date;
  revoked_at: Date | null;
  revoked_reason: RevocationReason | null;
  replaced_by_token_id: string | null;
  is_expired: boolean;
}

function toRecord(row: RefreshTokenRow): RefreshTokenRecord {
  return {
    id: row.id,
    userId: row.user_id,
    familyId: row.family_id,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    revokedReason: row.revoked_reason,
    replacedByTokenId: row.replaced_by_token_id,
    isExpired: row.is_expired,
  };
}

/**
 * Stores a new refresh token. Expiry is computed with the database clock (`now()`), the same
 * clock used when checking it, so app/DB clock drift cannot shorten or extend sessions.
 */
export async function insertRefreshToken(
  db: Db,
  token: { userId: string; tokenHash: Buffer; familyId: string; ttlSeconds: number },
): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO refresh_tokens (user_id, token_hash, family_id, expires_at)
     VALUES ($1, $2, $3, now() + make_interval(secs => $4))
     RETURNING id`,
    [token.userId, token.tokenHash, token.familyId, token.ttlSeconds],
  );
  const [row] = rows;
  if (!row) throw new Error('INSERT ... RETURNING returned no row');
  return row.id;
}

/**
 * Finds a token by hash and LOCKS its row until the transaction ends (SELECT ... FOR UPDATE).
 * A concurrent refresh with the same token blocks here, then sees the first one's result, so
 * one token can never be rotated twice. Must run inside a transaction.
 */
export async function findByHashForUpdate(
  client: PoolClient,
  tokenHash: Buffer,
): Promise<RefreshTokenRecord | null> {
  const { rows } = await client.query<RefreshTokenRow>(
    `SELECT id, user_id, family_id, expires_at, revoked_at, revoked_reason,
            replaced_by_token_id, expires_at <= now() AS is_expired
     FROM refresh_tokens
     WHERE token_hash = $1
     FOR UPDATE`,
    [tokenHash],
  );
  const [row] = rows;
  return row ? toRecord(row) : null;
}

/**
 * Marks a token as exchanged for `replacedByTokenId`. Only an ACTIVE token can be rotated;
 * returns false if the token was already revoked (which the row lock should make impossible).
 */
export async function markRotated(
  client: PoolClient,
  id: string,
  replacedByTokenId: string,
): Promise<boolean> {
  const result = await client.query(
    `UPDATE refresh_tokens
     SET revoked_at = now(), revoked_reason = 'ROTATED', replaced_by_token_id = $2
     WHERE id = $1 AND revoked_at IS NULL`,
    [id, replacedByTokenId],
  );
  return result.rowCount === 1;
}

/** Revokes every still-active token of one session (token family). Returns how many. */
export async function revokeFamily(
  db: Db,
  familyId: string,
  reason: RevocationReason,
): Promise<number> {
  const result = await db.query(
    `UPDATE refresh_tokens SET revoked_at = now(), revoked_reason = $2
     WHERE family_id = $1 AND revoked_at IS NULL`,
    [familyId, reason],
  );
  return result.rowCount ?? 0;
}

/**
 * Revokes the whole session (family) that a token belongs to, whether the presented token is the
 * current one or an older one from the same session. Returns how many tokens were revoked.
 */
export async function revokeFamilyByTokenHash(
  db: Db,
  tokenHash: Buffer,
  reason: RevocationReason,
): Promise<number> {
  const result = await db.query(
    `UPDATE refresh_tokens SET revoked_at = now(), revoked_reason = $2
     WHERE revoked_at IS NULL
       AND family_id = (SELECT family_id FROM refresh_tokens WHERE token_hash = $1)`,
    [tokenHash, reason],
  );
  return result.rowCount ?? 0;
}

/** Revokes every still-active token of a user, i.e. all their sessions. Returns how many. */
export async function revokeAllForUser(
  db: Db,
  userId: string,
  reason: RevocationReason,
): Promise<number> {
  const result = await db.query(
    `UPDATE refresh_tokens SET revoked_at = now(), revoked_reason = $2
     WHERE user_id = $1 AND revoked_at IS NULL`,
    [userId, reason],
  );
  return result.rowCount ?? 0;
}
