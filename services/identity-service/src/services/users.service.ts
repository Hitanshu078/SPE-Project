import { ErrorCode, type Pagination, type PublicUser } from '@yoursarthi/contracts';
import type { Pool } from '../db/pool.js';
import { findUserById, listUsers } from '../repositories/users.repository.js';
import { AppError } from '../utils/errors.js';
import type { ListUsersQueryInput } from '../validators/users.validators.js';
import { toPublicUser } from './accounts.service.js';

export interface UsersService {
  /**
   * The caller's own profile, read from the database (not the token), so it reflects the
   * current role and status even if the access token is up to 15 minutes old.
   */
  getProfile(userId: string): Promise<PublicUser>;
  list(query: ListUsersQueryInput): Promise<{ users: PublicUser[]; pagination: Pagination }>;
}

export function createUsersService(deps: { pool: Pool }): UsersService {
  return {
    async getProfile(userId) {
      const user = await findUserById(deps.pool, userId);
      // The token is still valid, but the account was deleted or disabled after it was issued.
      if (!user) throw new AppError(404, ErrorCode.NOT_FOUND, 'User not found');
      if (!user.isActive) {
        throw new AppError(403, ErrorCode.ACCOUNT_DISABLED, 'This account has been disabled');
      }
      return toPublicUser(user);
    },

    async list({ page, pageSize, role }) {
      const { users, total } = await listUsers(deps.pool, {
        limit: pageSize,
        offset: (page - 1) * pageSize,
        ...(role && { role }),
      });
      return {
        users: users.map(toPublicUser),
        pagination: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) },
      };
    },
  };
}
