import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import { createKeyStore, type KeyStore } from '../../src/keys/key-store.js';

export interface RsaKeyPair {
  privateKey: KeyObject;
  publicKey: KeyObject;
}

export function generateRsaKeyPair(modulusLength = 2048): RsaKeyPair {
  return generateKeyPairSync('rsa', { modulusLength });
}

export const TEST_KEY_ID = 'test-key-1';

/** One in-memory key store shared by the test files, so tests never touch key files. */
export const testKeyPair = generateRsaKeyPair();
export const testKeyStore: KeyStore = await createKeyStore({ kid: TEST_KEY_ID, ...testKeyPair });
