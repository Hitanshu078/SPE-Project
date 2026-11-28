import { argon2id, hash } from 'argon2';
import { describe, expect, it } from 'vitest';
import {
  hashPassword,
  passwordNeedsRehash,
  PASSWORD_HASH_PARAMS,
  verifyPassword,
} from '../../src/utils/password.js';

describe('hashPassword', () => {
  it('produces an Argon2id PHC string with the configured parameters', async () => {
    const digest = await hashPassword('correct horse battery staple');
    const { memoryCost, timeCost, parallelism } = PASSWORD_HASH_PARAMS;

    expect(digest).toMatch(
      new RegExp(`^\\$argon2id\\$v=19\\$m=${memoryCost},t=${timeCost},p=${parallelism}\\$`),
    );
    expect(digest).not.toContain('correct horse');
  });

  it('uses a random salt, so equal passwords give different hashes', async () => {
    const [a, b] = await Promise.all([
      hashPassword('same-password'),
      hashPassword('same-password'),
    ]);
    expect(a).not.toBe(b);
  });
});

describe('verifyPassword', () => {
  it('accepts the correct password and rejects others', async () => {
    const digest = await hashPassword('correct horse battery staple');

    await expect(verifyPassword(digest, 'correct horse battery staple')).resolves.toBe(true);
    await expect(verifyPassword(digest, 'correct horse battery stapl')).resolves.toBe(false);
    await expect(verifyPassword(digest, 'Correct horse battery staple')).resolves.toBe(false);
    await expect(verifyPassword(digest, '')).resolves.toBe(false);
  });

  it('treats canonically-equivalent Unicode input as the same password (NFKC)', async () => {
    const precomposed = `caf${String.fromCodePoint(0xe9)}-password`; // U+00E9, one code point
    const decomposed = `cafe${String.fromCodePoint(0x301)}-password`; // e + U+0301 combining accent
    expect(precomposed).not.toBe(decomposed);

    const digest = await hashPassword(precomposed);
    await expect(verifyPassword(digest, decomposed)).resolves.toBe(true);
  });

  it.each([
    '',
    'not-a-hash',
    '$argon2id$garbage',
    '$2b$10$bcryptLookingHashxxxxxxxxxxxxxxxxxxxxxxxxxx',
  ])('returns false instead of throwing for a malformed hash %j', async (digest) => {
    await expect(verifyPassword(digest, 'anything')).resolves.toBe(false);
  });
});

describe('passwordNeedsRehash', () => {
  it('is false for a hash made with the current parameters', async () => {
    expect(passwordNeedsRehash(await hashPassword('pw-current-params'))).toBe(false);
  });

  it('is true for a hash made with weaker parameters', async () => {
    const weak = await hash('pw-weak-params', {
      type: argon2id,
      memoryCost: 4096,
      timeCost: 1,
      parallelism: 1,
    });
    expect(passwordNeedsRehash(weak)).toBe(true);
  });

  it('is true for something that is not an argon2 hash', () => {
    expect(passwordNeedsRehash('not-a-hash')).toBe(true);
  });
});
