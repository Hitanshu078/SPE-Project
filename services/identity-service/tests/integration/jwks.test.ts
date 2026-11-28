import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { AccessTokenError, createAccessTokenVerifier } from '@yoursarthi/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createKeyStore } from '../../src/keys/key-store.js';
import { createTokenService } from '../../src/services/token.service.js';
import { buildTestApp, testConfig } from '../helpers/app.js';
import { createUnreachablePool } from '../helpers/db.js';
import { generateRsaKeyPair, TEST_KEY_ID, testKeyPair, testKeyStore } from '../helpers/keys.js';

const pool = createUnreachablePool(); // the JWKS endpoint never touches the database
const JWKS_PATH = '/.well-known/jwks.json';

afterAll(async () => {
  await pool.end();
});

describe('GET /.well-known/jwks.json', () => {
  it('returns a standard JWKS document (not the API envelope)', async () => {
    const res = await request(buildTestApp(pool)).get(JWKS_PATH).expect(200);

    expect(res.headers['content-type']).toMatch(/^application\/json/);
    expect(res.body).toEqual({
      keys: [
        {
          kty: 'RSA',
          kid: TEST_KEY_ID,
          alg: 'RS256',
          use: 'sig',
          n: expect.stringMatching(/^[A-Za-z0-9_-]{300,}$/) as string,
          e: 'AQAB',
        },
      ],
    });
  });

  it('never contains private key material', async () => {
    const res = await request(buildTestApp(pool)).get(JWKS_PATH);
    expect(res.text).not.toMatch(/"(d|p|q|dp|dq|qi)"\s*:/);
    expect(res.text).not.toMatch(/PRIVATE KEY/);
  });

  it('is publicly cacheable for 5 minutes', async () => {
    const res = await request(buildTestApp(pool)).get(JWKS_PATH);
    expect(res.headers['cache-control']).toBe('public, max-age=300');
  });

  it('publishes retired keys during a rotation', async () => {
    const rotated = await createKeyStore({
      kid: 'key-2',
      ...generateRsaKeyPair(),
      previous: [{ kid: 'key-1', publicKey: testKeyPair.publicKey }],
    });
    const res = await request(buildTestApp(pool, { keyStore: rotated })).get(JWKS_PATH);
    const body = res.body as { keys: { kid: string }[] };
    expect(body.keys.map((k) => k.kid)).toEqual(['key-2', 'key-1']);
  });

  it('is not under /api/v1 and is not marked no-store', async () => {
    const res = await request(buildTestApp(pool)).get(`/api/v1${JWKS_PATH}`).expect(404);
    expect(res.headers['cache-control']).toBe('no-store');
  });
});

/**
 * The contract every future service relies on: given only the Identity Service's JWKS URL,
 * a different process can verify access tokens locally, with no other call to the Identity
 * Service and no shared secret.
 */
describe('cross-service verification via the JWKS URL', () => {
  let server: Server;
  let jwksUrl: URL;
  const user = { id: randomUUID(), role: 'STUDENT' as const };
  const tokens = createTokenService({ keyStore: testKeyStore, jwt: testConfig.jwt });

  beforeAll(async () => {
    server = buildTestApp(pool).listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    jwksUrl = new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}${JWKS_PATH}`);
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  // Exactly what e.g. the Academic Service will configure: issuer, audience, JWKS URL.
  const downstreamVerifier = () =>
    createAccessTokenVerifier({
      issuer: testConfig.jwt.issuer,
      audience: testConfig.jwt.audience,
      keys: { jwksUrl },
    });

  it('accepts a token issued by the Identity Service', async () => {
    const { token } = await tokens.issueAccessToken(user);
    await expect(downstreamVerifier().verify(token)).resolves.toMatchObject({
      sub: user.id,
      role: 'STUDENT',
    });
  });

  it('rejects a token signed by a key the Identity Service does not publish', async () => {
    const rogue = await createKeyStore({ kid: TEST_KEY_ID, ...generateRsaKeyPair() });
    const forged = createTokenService({ keyStore: rogue, jwt: testConfig.jwt });
    const { token } = await forged.issueAccessToken({ ...user, role: 'ADMIN' });

    const error = await downstreamVerifier()
      .verify(token)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AccessTokenError);
    expect((error as AccessTokenError).reason).toBe('invalid');
  });

  it('rejects a token meant for a different audience', async () => {
    const otherAudience = createTokenService({
      keyStore: testKeyStore,
      jwt: { ...testConfig.jwt, audience: 'some-other-api' },
    });
    const { token } = await otherAudience.issueAccessToken(user);
    await expect(downstreamVerifier().verify(token)).rejects.toMatchObject({ reason: 'invalid' });
  });
});
