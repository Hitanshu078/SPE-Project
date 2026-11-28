import { createHash, randomBytes } from 'node:crypto';

const TOKEN_BYTES = 32;
/** 32 random bytes in base64url: exactly 43 characters from the URL-safe alphabet. */
const TOKEN_FORMAT = /^[A-Za-z0-9_-]{43}$/;

/**
 * A new opaque refresh token: 256 bits from the OS CSPRNG. It carries no data, so it can only be
 * checked against the database, which makes revocation immediate and absolute.
 */
export function generateRefreshToken(): string {
  return randomBytes(TOKEN_BYTES).toString('base64url');
}

/**
 * SHA-256 of the token; only this is stored. A fast hash is right here (unlike passwords): the
 * input is 256 random bits, so brute-forcing a stolen hash is infeasible however fast the hash.
 */
export function hashRefreshToken(token: string): Buffer {
  return createHash('sha256').update(token, 'utf8').digest();
}

/** Cheap shape check, so obviously bogus values never reach the database. */
export function isWellFormedRefreshToken(value: unknown): value is string {
  return typeof value === 'string' && TOKEN_FORMAT.test(value);
}
