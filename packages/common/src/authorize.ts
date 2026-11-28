import { ErrorCode, Role } from '@yoursarthi/contracts';
import type { RequestHandler } from 'express';
import { AppError } from './app-error.js';
import { requireAuth } from './authenticate.js';

const KNOWN_ROLES = new Set<string>(Object.values(Role));

/**
 * Allows the request only if the authenticated caller has one of `allowedRoles`.
 * Must run after `authenticate`:
 *
 *   router.get('/users', authenticate(verifier), authorizeRoles('ADMIN'), handler);
 *
 * - Deny by default: anything not explicitly allowed gets 403 FORBIDDEN.
 * - The role comes only from the verified access token, never from headers or the body.
 * - Used without `authenticate`, it fails closed (500) instead of letting the request through.
 * - The role list is validated when the route is defined, so a typo such as "ADMN" crashes at
 *   startup rather than silently locking everyone out.
 *
 * Authentication (401) answers "who are you?"; authorization (403) answers "may you do this?".
 */
export function authorizeRoles(...allowedRoles: Role[]): RequestHandler {
  if (allowedRoles.length === 0) {
    throw new Error('authorizeRoles() needs at least one role');
  }
  for (const role of allowedRoles) {
    if (!KNOWN_ROLES.has(role)) throw new Error(`authorizeRoles(): unknown role "${role}"`);
  }
  const allowed = new Set<Role>(allowedRoles);

  return (req, _res, next) => {
    const { role } = requireAuth(req);
    if (allowed.has(role)) {
      next();
      return;
    }
    next(
      new AppError(403, ErrorCode.FORBIDDEN, 'You do not have permission to perform this action'),
    );
  };
}
