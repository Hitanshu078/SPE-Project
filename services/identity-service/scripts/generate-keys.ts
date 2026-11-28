/**
 * Generates the RSA key pair used to sign access tokens.
 *
 *   npm run keys:generate              writes to JWT_PRIVATE_KEY_PATH / JWT_PUBLIC_KEY_PATH
 *   npm run keys:generate -- --force   overwrites existing keys (invalidates issued tokens!)
 *
 * Paths come from .env, defaulting to ./.keys/. The .keys/ folder and *.pem files are gitignored.
 * To ROTATE instead of replacing, see docs/architecture/identity-service.md (M7): generate the new
 * pair at new paths, give it a new JWT_KEY_ID, and list the old public key in
 * JWT_PREVIOUS_PUBLIC_KEYS until tokens signed by it have expired.
 */
import { generateKeyPairSync } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const MODULUS_BITS = 2048;

const { values } = parseArgs({ options: { force: { type: 'boolean', default: false } } });

const privatePath = resolve(process.env.JWT_PRIVATE_KEY_PATH ?? './.keys/jwt-private.pem');
const publicPath = resolve(process.env.JWT_PUBLIC_KEY_PATH ?? './.keys/jwt-public.pem');

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: MODULUS_BITS,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

// "wx" fails if the file exists, so keys are never overwritten by accident.
const flag = values.force ? 'w' : 'wx';

try {
  await mkdir(dirname(privatePath), { recursive: true });
  await mkdir(dirname(publicPath), { recursive: true });
  // 0600: readable by the owner only (POSIX; on Windows the folder's ACL applies).
  await writeFile(privatePath, privateKey, { flag, mode: 0o600 });
  await writeFile(publicPath, publicKey, { flag, mode: 0o644 });
} catch (error) {
  if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
    console.error(
      'keys:generate: key files already exist. Replacing them invalidates every issued token.\n' +
        'Re-run with --force to overwrite, or follow the key rotation procedure instead.',
    );
    process.exit(1);
  }
  throw error;
}

console.log(`Generated a ${MODULUS_BITS}-bit RSA key pair:`);
console.log(`  private: ${privatePath}`);
console.log(`  public:  ${publicPath}`);
console.log('Keep the private key secret. It is gitignored; never commit or share it.');
