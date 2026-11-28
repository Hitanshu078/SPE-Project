import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createKeyStore, KeyStoreError, loadKeyStore } from '../../src/keys/key-store.js';
import { parseConfig } from '../../src/config/env.js';
import { validEnv } from '../helpers/env.js';
import { generateRsaKeyPair, testKeyPair } from '../helpers/keys.js';

const PRIVATE_MEMBERS = ['d', 'p', 'q', 'dp', 'dq', 'qi'];

describe('createKeyStore', () => {
  it('exposes the signing key and a JWKS with only public members', async () => {
    const store = await createKeyStore({ kid: 'k1', ...testKeyPair });

    expect(store.signingKey.kid).toBe('k1');
    expect(store.jwks.keys).toHaveLength(1);
    const [jwk] = store.jwks.keys;
    expect(Object.keys(jwk ?? {}).sort()).toEqual(['alg', 'e', 'kid', 'kty', 'n', 'use']);
    expect(jwk).toMatchObject({ kty: 'RSA', kid: 'k1', alg: 'RS256', use: 'sig', e: 'AQAB' });
    for (const member of PRIVATE_MEMBERS) expect(jwk).not.toHaveProperty(member);
  });

  it('publishes retired keys after the active key, for rotation', async () => {
    const old = generateRsaKeyPair();
    const store = await createKeyStore({
      kid: 'key-2',
      ...testKeyPair,
      previous: [{ kid: 'key-1', publicKey: old.publicKey }],
    });

    expect(store.signingKey.kid).toBe('key-2');
    expect(store.jwks.keys.map((k) => k.kid)).toEqual(['key-2', 'key-1']);
  });

  it('is immutable', async () => {
    const store = await createKeyStore({ kid: 'k1', ...testKeyPair });
    expect(Object.isFrozen(store)).toBe(true);
    expect(Object.isFrozen(store.jwks)).toBe(true);
    expect(Object.isFrozen(store.signingKey)).toBe(true);
  });

  it('rejects a public key that does not belong to the private key', async () => {
    const other = generateRsaKeyPair();
    await expect(
      createKeyStore({ kid: 'k1', privateKey: testKeyPair.privateKey, publicKey: other.publicKey }),
    ).rejects.toThrow(/does not belong/);
  });

  it('rejects RSA keys smaller than 2048 bits', async () => {
    const weak = generateKeyPairSync('rsa', { modulusLength: 1024 });
    await expect(createKeyStore({ kid: 'k1', ...weak })).rejects.toThrow(/1024-bit/);
  });

  it.each([
    ['EC', () => generateKeyPairSync('ec', { namedCurve: 'P-256' })],
    ['Ed25519', () => generateKeyPairSync('ed25519')],
    ['RSA-PSS', () => generateKeyPairSync('rsa-pss', { modulusLength: 2048 })],
  ])('rejects a non-RSA (%s) key', async (_label, generate) => {
    await expect(createKeyStore({ kid: 'k1', ...generate() })).rejects.toBeInstanceOf(
      KeyStoreError,
    );
  });

  it('rejects swapped private/public keys', async () => {
    await expect(
      createKeyStore({
        kid: 'k1',
        privateKey: testKeyPair.publicKey,
        publicKey: testKeyPair.privateKey,
      }),
    ).rejects.toThrow(/must be an RSA private key/);
  });

  it('rejects duplicate key ids', async () => {
    await expect(
      createKeyStore({
        kid: 'k1',
        ...testKeyPair,
        previous: [{ kid: 'k1', publicKey: generateRsaKeyPair().publicKey }],
      }),
    ).rejects.toThrow(/duplicate key id/);
  });
});

describe('loadKeyStore', () => {
  let dir: string;
  const pem = (
    key: { export: (o: { type: 'pkcs8' | 'spki'; format: 'pem' }) => string | Buffer },
    type: 'pkcs8' | 'spki',
  ) => key.export({ type, format: 'pem' }).toString();

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'yoursarthi-keys-'));
    await writeFile(join(dir, 'private.pem'), pem(testKeyPair.privateKey, 'pkcs8'));
    await writeFile(join(dir, 'public.pem'), pem(testKeyPair.publicKey, 'spki'));
    await writeFile(join(dir, 'old-public.pem'), pem(generateRsaKeyPair().publicKey, 'spki'));
    await writeFile(join(dir, 'garbage.pem'), '-----BEGIN PRIVATE KEY-----\nnot a key\n');
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const jwtConfig = (overrides: Record<string, string> = {}) =>
    parseConfig(
      validEnv({
        JWT_PRIVATE_KEY_PATH: join(dir, 'private.pem'),
        JWT_PUBLIC_KEY_PATH: join(dir, 'public.pem'),
        JWT_KEY_ID: 'file-key',
        ...overrides,
      }),
    ).jwt;

  it('loads keys from PEM files, including retired public keys', async () => {
    const store = await loadKeyStore(
      jwtConfig({ JWT_PREVIOUS_PUBLIC_KEYS: `old-key=${join(dir, 'old-public.pem')}` }),
    );
    expect(store.jwks.keys.map((k) => k.kid)).toEqual(['file-key', 'old-key']);
  });

  it('names the setting and path when a file is missing, with a hint', async () => {
    const missing = join(dir, 'nope.pem');
    await expect(loadKeyStore(jwtConfig({ JWT_PRIVATE_KEY_PATH: missing }))).rejects.toThrow(
      new RegExp(`JWT_PRIVATE_KEY_PATH file ".*nope\\.pem" \\(ENOENT\\).*keys:generate`),
    );
  });

  it('reports an invalid PEM without echoing its contents', async () => {
    const error = await loadKeyStore(
      jwtConfig({ JWT_PRIVATE_KEY_PATH: join(dir, 'garbage.pem') }),
    ).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(KeyStoreError);
    expect((error as Error).message).toMatch(/does not contain a valid PEM key/);
    expect((error as Error).message).not.toContain('not a key');
  });

  it('rejects a public key file that does not match the private key', async () => {
    await expect(
      loadKeyStore(jwtConfig({ JWT_PUBLIC_KEY_PATH: join(dir, 'old-public.pem') })),
    ).rejects.toThrow(/does not belong/);
  });
});
