import { argon2id, hash, needsRehash, verify } from 'argon2';

/**
 * Argon2id parameters: the OWASP Password Storage Cheat Sheet baseline (19 MiB, 2 passes,
 * 1 lane). About 30 ms per hash on a laptop, and modest enough for small Kubernetes memory limits.
 * Raising them later is safe: `passwordNeedsRehash` lets login upgrade old hashes transparently.
 */
export const PASSWORD_HASH_PARAMS = {
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const;

/**
 * Unicode-normalises a password (NFKC, as NIST SP 800-63B recommends), so that the same password
 * typed on different keyboards or operating systems, e.g. a precomposed "é" vs "e" + combining
 * accent, always produces the same hash.
 */
function normalize(password: string): string {
  return password.normalize('NFKC');
}

/** Hashes a password with Argon2id and a random salt. Returns a PHC string ("$argon2id$..."). */
export async function hashPassword(password: string): Promise<string> {
  return hash(normalize(password), { type: argon2id, ...PASSWORD_HASH_PARAMS });
}

/**
 * Verifies a password against a stored hash. The comparison inside argon2 is constant-time.
 * Returns false, rather than throwing, for a malformed hash, so corrupt data cannot turn a
 * login attempt into a 500.
 */
export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  try {
    return await verify(passwordHash, normalize(password));
  } catch {
    return false;
  }
}

/** True if the hash was created with weaker or different parameters than the current ones. */
export function passwordNeedsRehash(passwordHash: string): boolean {
  try {
    return needsRehash(passwordHash, PASSWORD_HASH_PARAMS);
  } catch {
    return true;
  }
}
