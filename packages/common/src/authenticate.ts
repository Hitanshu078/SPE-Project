import { ErrorCode, type AccessTokenClaims } from '@yoursarthi/contracts';
import type { Request, RequestHandler } from 'express';
import { AccessTokenError, type AccessTokenVerifier } from './access-token-verifier.js';
import { AppError } from './app-error.js';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace -- Express's documented augmentation point
  namespace Express {
    interface Request {
      /** Verified access-token claims. Set only by `authenticate`. */
      auth?: AccessTokenClaims;
    }
  }
}

const BEARER = /^Bearer[ ]+([A-Za-z0-9._~+/-]+=*)$/i;

/**
 * Express middleware that requires a valid access token in `Authorization: Bearer <token>`.
 * On success the verified claims are available as `req.auth` (use `requireAuth(req)`).
 *
 * - No/garbled header  -> 401 UNAUTHENTICATED
 * - Invalid token      -> 401 INVALID_TOKEN
 * - Expired token      -> 401 TOKEN_EXPIRED (client should refresh)
 * - Keys unreachable   -> 503 AUTH_UNAVAILABLE (not the client's fault)
 *
 * Identity comes ONLY from the verified token. Headers such as X-User-Id or X-User-Role, and any
 * user id in the body or URL, are never treated as proof of who the caller is.
 */
export function authenticate(verifier: AccessTokenVerifier): RequestHandler {
  return async (req, _res, next) => {
    const header = req.headers.authorization;
    const match = typeof header === 'string' ? BEARER.exec(header.trim()) : null;
    const token = match?.[1];

    if (!token) {
      next(
        new AppError(401, ErrorCode.UNAUTHENTICATED, 'Authentication required', {
          headers: { 'WWW-Authenticate': 'Bearer' },
        }),
      );
      return;
    }

    try {
      req.auth = await verifier.verify(token);
      next();
    } catch (error) {
      next(toAuthError(error));
    }
  };
}

function toAuthError(error: unknown): AppError {
  const reason = error instanceof AccessTokenError ? error.reason : 'invalid';
  switch (reason) {
    case 'expired':
      return new AppError(401, ErrorCode.TOKEN_EXPIRED, 'Access token has expired', {
        cause: error,
        headers: {
          'WWW-Authenticate': 'Bearer error="invalid_token", error_description="token expired"',
        },
      });
    case 'keys_unavailable':
      return new AppError(
        503,
        ErrorCode.AUTH_UNAVAILABLE,
        'Authentication is temporarily unavailable',
        {
          cause: error,
          headers: { 'Retry-After': '5' },
        },
      );
    case 'invalid':
      return new AppError(401, ErrorCode.INVALID_TOKEN, 'Access token is invalid', {
        cause: error,
        headers: { 'WWW-Authenticate': 'Bearer error="invalid_token"' },
      });
  }
}

/**
 * Returns the verified claims of an authenticated request. Throws if `authenticate` did not run
 * for this route, which is a programming error, so it fails closed (500), never open.
 */
export function requireAuth(req: Request): AccessTokenClaims {
  if (!req.auth) {
    throw new Error('requireAuth() called on a route without the authenticate middleware');
  }
  return req.auth;
}
