import { createPrivateKey, createPublicKey, type KeyObject } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { ACCESS_TOKEN_ALGORITHM } from '@yoursarthi/common';
import { exportJWK, type JSONWebKeySet, type JWK } from 'jose';
import type { AppConfig } from '../config/env.js';

export const MIN_RSA_MODULUS_BITS = 2048;

export class KeyStoreError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'KeyStoreError';
  }
}

/**
 * The Identity Service's signing keys.
 * - `signingKey`: the one active private key; new tokens are signed with it.
 * - `jwks`: the public halves of the active key and of any retired keys, published at
 *   /.well-known/jwks.json so other services can verify tokens locally.
 */
export interface KeyStore {
  readonly signingKey: { readonly kid: string; readonly privateKey: KeyObject };
  readonly jwks: JSONWebKeySet;
}

export interface KeyMaterial {
  kid: string;
  privateKey: KeyObject;
  publicKey: KeyObject;
  previous?: { kid: string; publicKey: KeyObject }[];
}

function assertRsaKey(key: KeyObject, expectedType: 'private' | 'public', label: string): void {
  if (key.type !== expectedType) {
    throw new KeyStoreError(`${label} must be an RSA ${expectedType} key, got a ${key.type} key`);
  }
  // 'rsa-pss' keys are deliberately excluded: RS256 uses RSASSA-PKCS1-v1_5.
  if (key.asymmetricKeyType !== 'rsa') {
    throw new KeyStoreError(`${label} must be an RSA key, got ${String(key.asymmetricKeyType)}`);
  }
  const bits = key.asymmetricKeyDetails?.modulusLength ?? 0;
  if (bits < MIN_RSA_MODULUS_BITS) {
    throw new KeyStoreError(
      `${label} is ${bits}-bit; at least ${MIN_RSA_MODULUS_BITS} is required`,
    );
  }
}

/**
 * Builds a public JWK from an allow-list of fields. Even if a private key were passed in by
 * mistake, private members (d, p, q, dp, dq, qi) could not end up in the published JWKS.
 */
async function toPublicJwk(kid: string, publicKey: KeyObject): Promise<JWK> {
  const { kty, n, e } = await exportJWK(publicKey);
  return { kty, n, e, kid, alg: ACCESS_TOKEN_ALGORITHM, use: 'sig' };
}

function spki(key: KeyObject): Buffer {
  return key.export({ type: 'spki', format: 'der' });
}

export async function createKeyStore(material: KeyMaterial): Promise<KeyStore> {
  assertRsaKey(material.privateKey, 'private', 'JWT private key');
  assertRsaKey(material.publicKey, 'public', 'JWT public key');

  // A mismatched pair would publish a public key that cannot verify our own tokens.
  if (!spki(createPublicKey(material.privateKey)).equals(spki(material.publicKey))) {
    throw new KeyStoreError('JWT public key does not belong to the JWT private key');
  }

  const previous = material.previous ?? [];
  const kids = [material.kid, ...previous.map((p) => p.kid)];
  if (new Set(kids).size !== kids.length) {
    throw new KeyStoreError(`duplicate key id in ${kids.join(', ')}`);
  }
  for (const p of previous) assertRsaKey(p.publicKey, 'public', `previous public key "${p.kid}"`);

  const keys = await Promise.all([
    toPublicJwk(material.kid, material.publicKey),
    ...previous.map((p) => toPublicJwk(p.kid, p.publicKey)),
  ]);

  return Object.freeze({
    signingKey: Object.freeze({ kid: material.kid, privateKey: material.privateKey }),
    jwks: Object.freeze({ keys }),
  });
}

/** Reads a PEM file and parses it, with errors that name the setting but never the key itself. */
async function readKey(
  path: string,
  setting: string,
  parse: (pem: string) => KeyObject,
): Promise<KeyObject> {
  let pem: string;
  try {
    pem = await readFile(path, 'utf8');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? 'unknown error';
    throw new KeyStoreError(
      `cannot read ${setting} file "${path}" (${code}). Generate keys with \`npm run keys:generate\`.`,
      { cause: error },
    );
  }
  try {
    return parse(pem);
  } catch (error) {
    throw new KeyStoreError(`${setting} file "${path}" does not contain a valid PEM key`, {
      cause: error,
    });
  }
}

/** Loads the key store from the PEM files named in the configuration. */
export async function loadKeyStore(jwt: AppConfig['jwt']): Promise<KeyStore> {
  const [privateKey, publicKey, previous] = await Promise.all([
    readKey(jwt.privateKeyPath, 'JWT_PRIVATE_KEY_PATH', (pem) => createPrivateKey(pem)),
    readKey(jwt.publicKeyPath, 'JWT_PUBLIC_KEY_PATH', (pem) => createPublicKey(pem)),
    Promise.all(
      jwt.previousPublicKeys.map(async ({ kid, path }) => ({
        kid,
        publicKey: await readKey(path, `JWT_PREVIOUS_PUBLIC_KEYS (${kid})`, (pem) =>
          createPublicKey(pem),
        ),
      })),
    ),
  ]);

  return createKeyStore({ kid: jwt.keyId, privateKey, publicKey, previous });
}
