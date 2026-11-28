import { Role } from '@yoursarthi/contracts';
import type { Pool } from '../db/pool.js';
import { withTransaction } from '../db/transaction.js';
import { existsUserWithRole, type UserRecord } from '../repositories/users.repository.js';
import { createAccount, type AccountInput } from './accounts.service.js';

export class AdminBootstrapError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AdminBootstrapError';
  }
}

/**
 * Creates the very first ADMIN account, and only if no admin exists yet. Used by the
 * development-only `bootstrap:admin` script; there is deliberately no HTTP route for it.
 *
 * A transaction-scoped advisory lock serialises concurrent runs, so two simultaneous
 * invocations cannot both see "no admin yet" and both create one.
 * An existing account is never promoted: if the email is taken the call fails.
 */
export async function bootstrapFirstAdmin(pool: Pool, input: AccountInput): Promise<UserRecord> {
  return withTransaction(pool, async (client) => {
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('identity:bootstrap-first-admin'))`);

    if (await existsUserWithRole(client, Role.ADMIN)) {
      throw new AdminBootstrapError(
        'An administrator already exists. Bootstrap only creates the first one; further admins ' +
          'must be provisioned by an existing administrator.',
      );
    }

    return createAccount(client, input, Role.ADMIN);
  });
}
