import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import {
  errors,
  exportJWK,
  exportSPKI,
  generateKeyPair,
  SignJWT,
  type CryptoKey,
  type JSONWebKeySet,
  type JWK,
} from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AccessTokenError,
  createAccessTokenVerifier,
  type AccessTokenFailureReason,
} from '../src/index.js';

const ISSUER = 'http://identity.test';
const AUDIENCE = 'yoursarthi-api';
const USER_ID = randomUUID();

interface TestKey {
  kid: string;
  privateKey: CryptoKey;
  publicJwk: JWK;
}

async function makeKey(kid: string, alg = 'RS256'): Promise<TestKey> {
  const { privateKey, publicKey } = await generateKeyPair(alg, { extractable: true });
  return { kid, privateKey, publicJwk: { ...(await exportJWK(publicKey)), kid, alg, use: 'sig' } };
}

let keyA: TestKey; // published in the JWKS
let keyB: TestKey; // NOT published
let jwks: JSONWebKeySet;

beforeAll(async () => {
  [keyA, keyB] = await Promise.all([makeKey('key-a'), makeKey('key-b')]);
  jwks = { keys: [keyA.publicJwk] };
});

interface SignOptions {
  key?: TestKey;
  claims?: Record<string, unknown>;
  header?: Record<string, unknown>;
  alg?: string;
  expiresIn?: string | number;
  issuer?: string;
  audience?: string | string[];
  omit?: ('sub' | 'jti' | 'iat' | 'exp')[];
}

async function sign(opts: SignOptions = {}): Promise<string> {
  const key = opts.key ?? keyA;
  const omit = new Set(opts.omit);
  const jwt = new SignJWT({ role: 'STUDENT', ...opts.claims })
    .setProtectedHeader({ alg: opts.alg ?? 'RS256', typ: 'at+jwt', kid: key.kid, ...opts.header })
    .setIssuer(opts.issuer ?? ISSUER)
    .setAudience(opts.audience ?? AUDIENCE);
  if (!omit.has('sub')) jwt.setSubject(USER_ID);
  if (!omit.has('jti')) jwt.setJti(randomUUID());
  if (!omit.has('iat')) jwt.setIssuedAt();
  if (!omit.has('exp')) jwt.setExpirationTime(opts.expiresIn ?? '15m');
  return jwt.sign(key.privateKey);
}

const b64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

function localVerifier(overrides: { clockToleranceSeconds?: number } = {}) {
  return createAccessTokenVerifier({
    issuer: ISSUER,
    audience: AUDIENCE,
    keys: { jwks },
    ...overrides,
  });
}

async function expectRejected(
  promise: Promise<unknown>,
  reason: AccessTokenFailureReason = 'invalid',
): Promise<void> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(AccessTokenError);
  expect((error as AccessTokenError).reason).toBe(reason);
}

describe('createAccessTokenVerifier: valid tokens', () => {
  it('returns the verified claims', async () => {
    const claims = await localVerifier().verify(await sign());

    expect(claims).toEqual({
      sub: USER_ID,
      role: 'STUDENT',
      iss: ISSUER,
      aud: AUDIENCE,
      iat: expect.any(Number) as number,
      exp: expect.any(Number) as number,
      jti: expect.stringMatching(/^[0-9a-f-]{36}$/) as string,
    });
    expect(claims.exp - claims.iat).toBe(15 * 60);
  });

  it('accepts an audience array that contains the expected audience', async () => {
    const token = await sign({ audience: ['other-api', AUDIENCE] });
    await expect(localVerifier().verify(token)).resolves.toMatchObject({ sub: USER_ID });
  });

  it.each(['ADMIN', 'FACULTY', 'STUDENT'])('accepts the known role %s', async (role) => {
    const token = await sign({ claims: { role } });
    await expect(localVerifier().verify(token)).resolves.toMatchObject({ role });
  });
});

describe('createAccessTokenVerifier: expiry and clock skew', () => {
  it('rejects an expired token with reason "expired"', async () => {
    const token = await sign({ expiresIn: Math.floor(Date.now() / 1000) - 60 });
    await expectRejected(localVerifier().verify(token), 'expired');
  });

  it('tolerates small clock skew between services', async () => {
    const token = await sign({ expiresIn: Math.floor(Date.now() / 1000) - 2 });
    await expect(localVerifier({ clockToleranceSeconds: 5 }).verify(token)).resolves.toBeDefined();
    await expectRejected(localVerifier({ clockToleranceSeconds: 0 }).verify(token), 'expired');
  });

  it('rejects a token that is not yet valid (nbf in the future)', async () => {
    const token = await sign({ claims: { nbf: Math.floor(Date.now() / 1000) + 3600 } });
    await expectRejected(localVerifier().verify(token));
  });
});

describe('createAccessTokenVerifier: issuer and audience', () => {
  it('rejects a token from another issuer', async () => {
    await expectRejected(localVerifier().verify(await sign({ issuer: 'http://evil.test' })));
  });

  it('rejects a token for another audience', async () => {
    await expectRejected(localVerifier().verify(await sign({ audience: 'some-other-api' })));
  });
});

describe('createAccessTokenVerifier: algorithm and signature attacks', () => {
  it('rejects an unsigned token (alg: none)', async () => {
    const now = Math.floor(Date.now() / 1000);
    const token = [
      b64url({ alg: 'none', typ: 'at+jwt', kid: 'key-a' }),
      b64url({
        sub: USER_ID,
        role: 'ADMIN',
        iss: ISSUER,
        aud: AUDIENCE,
        iat: now,
        exp: now + 900,
        jti: 'x',
      }),
      '',
    ].join('.');
    await expectRejected(localVerifier().verify(token));
  });

  it('rejects HS256 key confusion (HMAC signed with the public key as the secret)', async () => {
    const publicPem = await exportSPKI(
      (await generateKeyPair('RS256', { extractable: true })).publicKey,
    );
    const token = await new SignJWT({ role: 'ADMIN' })
      .setProtectedHeader({ alg: 'HS256', typ: 'at+jwt', kid: 'key-a' })
      .setSubject(USER_ID)
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setIssuedAt()
      .setJti(randomUUID())
      .setExpirationTime('15m')
      .sign(new TextEncoder().encode(publicPem));
    await expectRejected(localVerifier().verify(token));
  });

  it('rejects a different RSA algorithm (RS512) signed by the SAME published key', async () => {
    // A Node KeyObject is not bound to one hash, so the same key can sign RS256 and RS512.
    // Its JWKS entry has no "alg" hint, so only the verifier's algorithm pin can reject RS512.
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const kid = 'key-multi-alg';
    const verifier = createAccessTokenVerifier({
      issuer: ISSUER,
      audience: AUDIENCE,
      keys: { jwks: { keys: [{ ...(await exportJWK(publicKey)), kid }] } },
    });
    const signWith = (alg: string) =>
      new SignJWT({ role: 'STUDENT' })
        .setProtectedHeader({ alg, typ: 'at+jwt', kid })
        .setSubject(USER_ID)
        .setIssuer(ISSUER)
        .setAudience(AUDIENCE)
        .setIssuedAt()
        .setJti(randomUUID())
        .setExpirationTime('15m')
        .sign(privateKey);

    // Control: the key itself is fine.
    await expect(verifier.verify(await signWith('RS256'))).resolves.toBeDefined();

    const error = await verifier.verify(await signWith('RS512')).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toMatchObject({ reason: 'invalid' });
    expect((error as AccessTokenError).cause).toBeInstanceOf(errors.JOSEAlgNotAllowed);
  });

  it('rejects a token signed by an unpublished key that claims a published kid', async () => {
    const token = await sign({ key: { ...keyB, kid: 'key-a' } });
    await expectRejected(localVerifier().verify(token));
  });

  it('rejects a token whose payload was tampered with', async () => {
    const [header, , signature] = (await sign()).split('.');
    const forgedPayload = b64url({
      sub: USER_ID,
      role: 'ADMIN',
      iss: ISSUER,
      aud: AUDIENCE,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 900,
      jti: randomUUID(),
    });
    await expectRejected(localVerifier().verify(`${header}.${forgedPayload}.${signature}`));
  });
});

describe('createAccessTokenVerifier: key id', () => {
  it('rejects an unknown kid', async () => {
    await expectRejected(localVerifier().verify(await sign({ key: keyB })));
  });

  it('rejects a token without a kid, even when the JWKS has a single key', async () => {
    const token = await sign({ header: { kid: undefined } });
    await expectRejected(localVerifier().verify(token));
  });
});

describe('createAccessTokenVerifier: token type and claims', () => {
  it.each([['JWT'], ['id+jwt'], [undefined]])('rejects typ %j', async (typ) => {
    await expectRejected(localVerifier().verify(await sign({ header: { typ } })));
  });

  it.each(['sub', 'jti', 'iat', 'exp'] as const)('rejects a token without %s', async (claim) => {
    await expectRejected(localVerifier().verify(await sign({ omit: [claim] })));
  });

  it('rejects a token without a role', async () => {
    await expectRejected(localVerifier().verify(await sign({ claims: { role: undefined } })));
  });

  it.each(['SUPERUSER', 'admin', '', 42])(
    'rejects the unknown role %j (deny by default)',
    async (role) => {
      await expectRejected(localVerifier().verify(await sign({ claims: { role } })));
    },
  );

  it('rejects a subject that is not a UUID', async () => {
    const token = await new SignJWT({ role: 'STUDENT' })
      .setProtectedHeader({ alg: 'RS256', typ: 'at+jwt', kid: 'key-a' })
      .setSubject('admin')
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setIssuedAt()
      .setJti(randomUUID())
      .setExpirationTime('15m')
      .sign(keyA.privateKey);
    await expectRejected(localVerifier().verify(token));
  });
});

describe('createAccessTokenVerifier: malformed input', () => {
  it.each(['', 'not-a-jwt', 'a.b.c', 'a.b', '...', `${'a'.repeat(9000)}.b.c`])(
    'rejects %j',
    async (token) => {
      await expectRejected(localVerifier().verify(token));
    },
  );

  it('rejects non-string input', async () => {
    await expectRejected(localVerifier().verify(undefined as unknown as string));
  });
});

describe('createAccessTokenVerifier: remote JWKS', () => {
  let server: Server;
  let url: URL;
  let served: { status: number; body: unknown } = { status: 200, body: { keys: [] } };
  let fetches = 0;

  beforeAll(async () => {
    server = createServer((_req, res) => {
      fetches++;
      res.writeHead(served.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(served.body));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = new URL(
      `http://127.0.0.1:${(server.address() as AddressInfo).port}/.well-known/jwks.json`,
    );
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  const remote = (cooldownMs = 0) =>
    createAccessTokenVerifier({
      issuer: ISSUER,
      audience: AUDIENCE,
      keys: { jwksUrl: url, cooldownMs, timeoutMs: 2_000 },
    });

  it('verifies with keys fetched over HTTP and caches them', async () => {
    served = { status: 200, body: jwks };
    fetches = 0;
    const verifier = remote(30_000);

    await expect(verifier.verify(await sign())).resolves.toMatchObject({ sub: USER_ID });
    await expect(verifier.verify(await sign())).resolves.toMatchObject({ sub: USER_ID });
    expect(fetches).toBe(1);
  });

  it('picks up a newly rotated key by refetching on an unknown kid', async () => {
    const keyC = await makeKey('key-c');
    served = { status: 200, body: jwks };
    const verifier = remote(0);
    await verifier.verify(await sign()); // warm the cache with key-a only

    served = { status: 200, body: { keys: [keyA.publicJwk, keyC.publicJwk] } };
    await expect(verifier.verify(await sign({ key: keyC }))).resolves.toMatchObject({
      sub: USER_ID,
    });
    // Tokens signed with the previous key keep working during the rotation window.
    await expect(verifier.verify(await sign())).resolves.toBeDefined();
  });

  it('reports keys_unavailable when the JWKS endpoint fails', async () => {
    served = { status: 500, body: { error: 'down' } };
    await expectRejected(remote().verify(await sign()), 'keys_unavailable');
  });

  it('reports keys_unavailable when the JWKS host is unreachable', async () => {
    const verifier = createAccessTokenVerifier({
      issuer: ISSUER,
      audience: AUDIENCE,
      keys: { jwksUrl: new URL('http://127.0.0.1:1/.well-known/jwks.json'), timeoutMs: 2_000 },
    });
    await expectRejected(verifier.verify(await sign()), 'keys_unavailable');
  });
});
