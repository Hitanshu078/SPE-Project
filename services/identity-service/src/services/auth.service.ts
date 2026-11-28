import { randomBytes, randomUUID } from 'node:crypto';
import { ErrorCode, Role, type PublicUser } from '@yoursarthi/contracts';
import type { Pool } from '../db/pool.js';
import { withTransaction, type Db } from '../db/transaction.js';
import {
  findByHashForUpdate,
  insertRefreshToken,
  markRotated,
  revokeAllForUser,
  revokeFamily,
  revokeFamilyByTokenHash,
} from '../repositories/refresh-tokens.repository.js';
import {
  findUserByEmail,
  findUserById,
  updatePasswordHash,
  type UserRecord,
} from '../repositories/users.repository.js';
import { AppError } from '../utils/errors.js';
import type { Logger } from '../utils/logger.js';
import { hashPassword, passwordNeedsRehash, verifyPassword } from '../utils/password.js';
import {
  generateRefreshToken,
  hashRefreshToken,
  isWellFormedRefreshToken,
} from '../utils/refresh-token.js';
import type { LoginInput, RegisterInput } from '../validators/auth.validators.js';
import { createAccount, toPublicUser } from './accounts.service.js';
import type { IssuedAccessToken, TokenService } from './token.service.js';

/** What login and refresh hand to the HTTP layer. */
export interface Session {
  user: PublicUser;
  accessToken: IssuedAccessToken;
  /** Raw refresh token: goes into the HttpOnly cookie and nowhere else. */
  refreshToken: string;
  refreshTokenTtlSeconds: number;
}

export interface AuthService {
  /** Public self-registration. Always creates a STUDENT. */
  register(input: RegisterInput): Promise<PublicUser>;
  login(input: LoginInput): Promise<Session>;
  /** Rotates a refresh token. `presented` is whatever the client sent (possibly nothing). */
  refresh(presented: unknown): Promise<Session>;
  /** Ends the session the token belongs to. Idempotent: never fails for a bad/absent token. */
  logout(presented: unknown): Promise<void>;
  /** Ends every session of the user. Returns the number of refresh tokens revoked. */
  logoutAll(userId: string): Promise<number>;
}

export interface AuthServiceDependencies {
  pool: Pool;
  tokenService: TokenService;
  refreshTokenTtlSeconds: number;
  logger: Logger;
}

const invalidCredentials = () =>
  new AppError(401, ErrorCode.INVALID_CREDENTIALS, 'Invalid email or password');

const invalidRefreshToken = () =>
  new AppError(401, ErrorCode.INVALID_REFRESH_TOKEN, 'Session is invalid or has expired');

type RefreshOutcome =
  | { kind: 'invalid' }
  | { kind: 'reused'; userId: string; familyId: string; revoked: number }
  | { kind: 'rotated'; session: Session };

export function createAuthService(deps: AuthServiceDependencies): AuthService {
  const { pool, tokenService, refreshTokenTtlSeconds, logger } = deps;

  // Verified against when the email is unknown, so "no such user" costs the same time as
  // "wrong password" and response timing does not reveal which emails are registered.
  let dummyHash: Promise<string> | undefined;
  const getDummyHash = () => (dummyHash ??= hashPassword(randomBytes(32).toString('hex')));

  /** Issues a refresh token (stored hashed) and an access token for `user`. */
  async function issueSession(
    db: Db,
    user: UserRecord,
    familyId: string,
  ): Promise<{ session: Session; refreshTokenId: string }> {
    const refreshToken = generateRefreshToken();
    const refreshTokenId = await insertRefreshToken(db, {
      userId: user.id,
      tokenHash: hashRefreshToken(refreshToken),
      familyId,
      ttlSeconds: refreshTokenTtlSeconds,
    });
    const accessToken = await tokenService.issueAccessToken({ id: user.id, role: user.role });
    return {
      session: { user: toPublicUser(user), accessToken, refreshToken, refreshTokenTtlSeconds },
      refreshTokenId,
    };
  }

  return {
    async register(input) {
      return toPublicUser(await createAccount(pool, input, Role.STUDENT));
    },

    async login(input) {
      const user = await findUserByEmail(pool, input.email);
      // Always run exactly one Argon2 verification, whether or not the user exists.
      const passwordMatches = await verifyPassword(
        user?.passwordHash ?? (await getDummyHash()),
        input.password,
      );
      if (!user || !passwordMatches) throw invalidCredentials();

      // Checked only after the password is proven, so this reveals nothing to a guesser.
      if (!user.isActive) {
        throw new AppError(403, ErrorCode.ACCOUNT_DISABLED, 'This account has been disabled');
      }

      // Transparently upgrade hashes created with older/weaker Argon2 parameters.
      if (passwordNeedsRehash(user.passwordHash)) {
        try {
          await updatePasswordHash(pool, user.id, await hashPassword(input.password));
        } catch (error) {
          logger.warn({ err: error, userId: user.id }, 'password rehash failed; continuing');
        }
      }

      // Each login starts a new session (token family), e.g. one per device.
      return (await issueSession(pool, user, randomUUID())).session;
    },

    async refresh(presented) {
      if (!isWellFormedRefreshToken(presented)) throw invalidRefreshToken();
      const tokenHash = hashRefreshToken(presented);

      // Decide inside the transaction, act after it: a replay's family revocation must be
      // COMMITTED before we answer 401, and throwing inside would roll it back.
      const outcome = await withTransaction(pool, async (client): Promise<RefreshOutcome> => {
        const current = await findByHashForUpdate(client, tokenHash);
        if (!current) return { kind: 'invalid' };

        if (current.revokedAt) {
          if (current.revokedReason === 'ROTATED') {
            // This token was already exchanged once. Either the client or an attacker holds a
            // stolen copy; we cannot tell which, so the whole session is ended.
            const revoked = await revokeFamily(client, current.familyId, 'REUSE_DETECTED');
            return { kind: 'reused', userId: current.userId, familyId: current.familyId, revoked };
          }
          return { kind: 'invalid' }; // logged out or already revoked for reuse
        }
        if (current.isExpired) return { kind: 'invalid' };

        // Re-read the user: a disabled account cannot refresh, and a changed role takes effect.
        const user = await findUserById(client, current.userId);
        if (!user?.isActive) return { kind: 'invalid' };

        // Signing happens inside the transaction: if it failed, the rotation rolls back instead
        // of leaving the client without a usable refresh token.
        const { session, refreshTokenId } = await issueSession(client, user, current.familyId);
        // Defence in depth: the row lock already guarantees `current` is still active. If it
        // somehow was not, throwing rolls back the new token, so one session can never end up
        // with two live refresh tokens.
        if (!(await markRotated(client, current.id, refreshTokenId))) {
          throw new Error('refresh token was rotated concurrently despite the row lock');
        }
        return { kind: 'rotated', session };
      });

      switch (outcome.kind) {
        case 'rotated':
          return outcome.session;
        case 'reused':
          logger.warn(
            { userId: outcome.userId, familyId: outcome.familyId, revoked: outcome.revoked },
            'security: refresh token reuse detected; session revoked',
          );
          throw new AppError(
            401,
            ErrorCode.REFRESH_TOKEN_REUSED,
            'Session was revoked because a refresh token was reused. Please log in again.',
          );
        case 'invalid':
          throw invalidRefreshToken();
      }
    },

    async logout(presented) {
      if (!isWellFormedRefreshToken(presented)) return;
      await revokeFamilyByTokenHash(pool, hashRefreshToken(presented), 'LOGOUT');
    },

    async logoutAll(userId) {
      return revokeAllForUser(pool, userId, 'LOGOUT_ALL');
    },
  };
}
