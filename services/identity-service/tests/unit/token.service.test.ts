import { randomUUID } from 'node:crypto';
import { AccessTokenError, createAccessTokenVerifier } from '@yoursarthi/common';
import { decodeJwt, decodeProtectedHeader } from 'jose';
import { describe, expect, it } from 'vitest';
import { createTokenService } from '../../src/services/token.service.js';
import { testConfig } from '../helpers/app.js';
import { TEST_KEY_ID, testKeyStore } from '../helpers/keys.js';

const user = { id: randomUUID(), role: 'FACULTY' as const };
const tokens = createTokenService({ keyStore: testKeyStore, jwt: testConfig.jwt });
const verifier = createAccessTokenVerifier({
  issuer: testConfig.jwt.issuer,
  audience: testConfig.jwt.audience,
  keys: { jwks: testKeyStore.jwks },
});

describe('createTokenService.issueAccessToken', () => {
  it('signs with RS256, typ at+jwt and the active key id', async () => {
    const { token } = await tokens.issueAccessToken(user);
    expect(decodeProtectedHeader(token)).toEqual({ alg: 'RS256', typ: 'at+jwt', kid: TEST_KEY_ID });
  });

  it('includes exactly the agreed claims, with a TTL-based expiry', async () => {
    const issued = await tokens.issueAccessToken(user);
    const payload = decodeJwt(issued.token);

    expect(Object.keys(payload).sort()).toEqual(['aud', 'exp', 'iat', 'iss', 'jti', 'role', 'sub']);
    expect(payload).toMatchObject({
      sub: user.id,
      role: 'FACULTY',
      iss: testConfig.jwt.issuer,
      aud: testConfig.jwt.audience,
      jti: issued.jti,
    });
    expect((payload.exp ?? 0) - (payload.iat ?? 0)).toBe(testConfig.jwt.accessTokenTtlSeconds);
    expect(issued.expiresIn).toBe(testConfig.jwt.accessTokenTtlSeconds);
    expect(issued.expiresAt.getTime()).toBe((payload.exp ?? 0) * 1000);
  });

  it('carries no personal data beyond the user id and role', async () => {
    const payload = decodeJwt((await tokens.issueAccessToken(user)).token);
    expect(payload).not.toHaveProperty('email');
    expect(payload).not.toHaveProperty('name');
  });

  it('gives every token a unique jti', async () => {
    const jtis = await Promise.all(
      Array.from({ length: 20 }, async () => (await tokens.issueAccessToken(user)).jti),
    );
    expect(new Set(jtis).size).toBe(20);
  });

  it('produces tokens the shared verifier accepts', async () => {
    const { token } = await tokens.issueAccessToken(user);
    await expect(verifier.verify(token)).resolves.toMatchObject({ sub: user.id, role: 'FACULTY' });
  });

  it('produces tokens that the verifier rejects as expired once the TTL has passed', async () => {
    const past = new Date(Date.now() - (testConfig.jwt.accessTokenTtlSeconds + 60) * 1000);
    const stale = createTokenService({
      keyStore: testKeyStore,
      jwt: testConfig.jwt,
      now: () => past,
    });

    const error = await verifier
      .verify((await stale.issueAccessToken(user)).token)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AccessTokenError);
    expect((error as AccessTokenError).reason).toBe('expired');
  });
});
