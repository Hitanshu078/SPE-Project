import type { Role } from '@yoursarthi/contracts';
import type { Pool } from 'pg';
import { createAccount } from '../../src/services/accounts.service.js';
import { createTokenService } from '../../src/services/token.service.js';
import { testConfig } from './app.js';
import { testKeyStore } from './keys.js';

const tokens = createTokenService({ keyStore: testKeyStore, jwt: testConfig.jwt });

/** A valid access token for any user id and role, without going through login. */
export async function accessTokenFor(user: { id: string; role: Role }): Promise<string> {
  return (await tokens.issueAccessToken(user)).token;
}

/** An access token that expired an hour ago. */
export async function expiredAccessTokenFor(user: { id: string; role: Role }): Promise<string> {
  const past = new Date(Date.now() - 2 * 60 * 60 * 1000);
  const stale = createTokenService({
    keyStore: testKeyStore,
    jwt: testConfig.jwt,
    now: () => past,
  });
  return (await stale.issueAccessToken(user)).token;
}

let counter = 0;

/** Creates a user with any role directly in the database, and returns it with a token. */
export async function userWithToken(pool: Pool, role: Role, fields: { name?: string } = {}) {
  counter++;
  const user = await createAccount(
    pool,
    {
      name: fields.name ?? `${role} User ${counter}`,
      email: `${role.toLowerCase()}${counter}-${Date.now()}@example.com`,
      password: 'a-long-passphrase',
    },
    role,
  );
  return { user, token: await accessTokenFor({ id: user.id, role }) };
}
