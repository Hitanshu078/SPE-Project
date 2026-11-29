import { randomUUID } from 'node:crypto';
import { createAccessTokenVerifier } from '@yoursarthi/common';
import { ACCESS_TOKEN_TYPE, type Role } from '@yoursarthi/contracts';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';

export const TEST_ISSUER = 'http://localhost:4001';
export const TEST_AUDIENCE = 'yoursarthi-api';
const KID = 'test-key-1';

/**
 * Stands in for the Identity Service: an RSA key pair whose public half is the verifier's JWKS.
 * Tokens are real RS256 JWTs, verified by the same shared verifier the service uses in production.
 */
const { privateKey, publicKey } = await generateKeyPair('RS256');
const jwk = { ...(await exportJWK(publicKey)), kid: KID, alg: 'RS256', use: 'sig' };

export const testVerifier = createAccessTokenVerifier({
  issuer: TEST_ISSUER,
  audience: TEST_AUDIENCE,
  keys: { jwks: { keys: [jwk] } },
});

export async function tokenFor(
  user: { id: string; role: Role },
  expiresIn = '15m',
): Promise<string> {
  return new SignJWT({ role: user.role })
    .setProtectedHeader({ alg: 'RS256', kid: KID, typ: ACCESS_TOKEN_TYPE })
    .setSubject(user.id)
    .setIssuer(TEST_ISSUER)
    .setAudience(TEST_AUDIENCE)
    .setJti(randomUUID())
    .setIssuedAt()
    .setExpirationTime(expiresIn)
    .sign(privateKey);
}

export interface TestUser {
  id: string;
  role: Role;
  token: string;
  /** Authorization header for Supertest's .set(). */
  auth: { Authorization: string };
}

export async function testUser(role: Role): Promise<TestUser> {
  const id = randomUUID();
  const token = await tokenFor({ id, role });
  return { id, role, token, auth: { Authorization: `Bearer ${token}` } };
}
