import { ErrorCode, type PublicUser, type Role } from '@yoursarthi/contracts';
import type { Db } from '../db/transaction.js';
import { insertUser, type UserRecord } from '../repositories/users.repository.js';
import { isUniqueViolation } from '../utils/db-errors.js';
import { AppError } from '../utils/errors.js';
import { hashPassword } from '../utils/password.js';

export interface AccountInput {
  name: string;
  /** Already normalised by the validator. */
  email: string;
  password: string;
}

/**
 * Creates an account with an explicitly chosen role. The role is a parameter of this internal
 * function only: no HTTP input ever reaches it (public registration always passes STUDENT).
 *
 * The password is hashed before the insert even if the email turns out to be taken. This keeps
 * the response time of "new" and "duplicate" registrations similar, and the UNIQUE constraint
 * (not a racy SELECT-then-INSERT) decides whether the email is free.
 */
export async function createAccount(db: Db, input: AccountInput, role: Role): Promise<UserRecord> {
  const passwordHash = await hashPassword(input.password);
  try {
    return await insertUser(db, { name: input.name, email: input.email, passwordHash, role });
  } catch (error) {
    if (isUniqueViolation(error, 'users_email_unique')) {
      throw new AppError(
        409,
        ErrorCode.EMAIL_ALREADY_REGISTERED,
        'An account with this email already exists',
        { cause: error },
      );
    }
    throw error;
  }
}

/** The only way a user leaves the service: an allow-list of fields, never the password hash. */
export function toPublicUser(user: UserRecord): PublicUser {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    isActive: user.isActive,
    createdAt: user.createdAt.toISOString(),
    updatedAt: user.updatedAt.toISOString(),
  };
}
