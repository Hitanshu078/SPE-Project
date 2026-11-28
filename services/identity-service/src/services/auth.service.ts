import { Role, type PublicUser } from '@yoursarthi/contracts';
import type { Pool } from '../db/pool.js';
import type { RegisterInput } from '../validators/auth.validators.js';
import { createAccount, toPublicUser } from './accounts.service.js';

export interface AuthService {
  /** Public self-registration. Always creates a STUDENT. */
  register(input: RegisterInput): Promise<PublicUser>;
}

export function createAuthService(deps: { pool: Pool }): AuthService {
  return {
    async register(input) {
      const user = await createAccount(deps.pool, input, Role.STUDENT);
      return toPublicUser(user);
    },
  };
}
