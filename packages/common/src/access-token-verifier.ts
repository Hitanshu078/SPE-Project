import { ACCESS_TOKEN_TYPE, Role, type AccessTokenClaims } from '@yoursarthi/contracts';
import {
  createLocalJWKSet,
  createRemoteJWKSet,
  errors,
  jwtVerify,
  type JSONWebKeySet,
  type JWTPayload,
  type JWTVerifyGetKey,
} from 'jose';

/** The only signing algorithm accepted. Pinning it blocks `alg: none` and HS256 key-confusion. */
export const ACCESS_TOKEN_ALGORITHM = 'RS256';

/**
 * Why verification failed:
 * - `expired`: well-formed and correctly signed, but past `exp`. The client should refresh.
 * - `invalid`: anything else wrong with the token. Reject it.
 * - `keys_unavailable`: the JWKS could not be fetched, so nothing can be verified right now.
 *   This is the verifier's problem, not the caller's: respond 503, not 401.
 */
export type AccessTokenFailureReason = 'expired' | 'invalid' | 'keys_unavailable';

export class AccessTokenError extends Error {
  readonly reason: AccessTokenFailureReason;

  constructor(reason: AccessTokenFailureReason, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'AccessTokenError';
    this.reason = reason;
  }
}

export type AccessTokenKeySource =
  /** Production: fetch the Identity Service's JWKS over HTTP. Keys are cached in memory. */
  | {
      jwksUrl: URL;
      /** How long fetched keys are trusted before being refreshed. Default 10 minutes. */
      cacheMaxAgeMs?: number;
      /** Minimum time between refetches, e.g. when an unknown `kid` arrives. Default 30 s. */
      cooldownMs?: number;
      /** HTTP timeout for fetching the JWKS. Default 5 s. */
      timeoutMs?: number;
    }
  /** A JWKS document already in memory (the Identity Service itself, and tests). */
  | { jwks: JSONWebKeySet };

export interface AccessTokenVerifierOptions {
  /** Expected `iss`: the Identity Service's issuer URL. */
  issuer: string;
  /** Expected `aud`. */
  audience: string;
  keys: AccessTokenKeySource;
  /** Allowed clock skew between services, in seconds. Default 5. */
  clockToleranceSeconds?: number;
}

export interface AccessTokenVerifier {
  /** Resolves with the verified claims, or rejects with an AccessTokenError. */
  verify(token: string): Promise<AccessTokenClaims>;
}

const MAX_TOKEN_LENGTH = 8 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KNOWN_ROLES = new Set<string>(Object.values(Role));

/**
 * Creates a verifier for YourSarthi access tokens. Each service verifies tokens locally with the
 * Identity Service's public keys, so no request needs a round trip to the Identity Service.
 *
 * A token is accepted only if ALL of these hold:
 * - signature valid under a JWKS key whose `kid` matches the token header (`kid` is required);
 * - `alg` is RS256 and `typ` is `at+jwt`;
 * - `iss` and `aud` match exactly; `exp` has not passed (within the clock tolerance);
 * - `sub` is a UUID, `role` is a known role, and `jti`, `iat`, `exp` are present.
 */
export function createAccessTokenVerifier(
  options: AccessTokenVerifierOptions,
): AccessTokenVerifier {
  const { keys } = options;
  const keySet: JWTVerifyGetKey =
    'jwksUrl' in keys
      ? createRemoteJWKSet(keys.jwksUrl, {
          cacheMaxAge: keys.cacheMaxAgeMs ?? 10 * 60_000,
          cooldownDuration: keys.cooldownMs ?? 30_000,
          timeoutDuration: keys.timeoutMs ?? 5_000,
        })
      : createLocalJWKSet(keys.jwks);

  // jose would otherwise pick the only key of a single-key JWKS when `kid` is absent. Requiring
  // a `kid` keeps key selection explicit and makes key rotation unambiguous.
  const getKey: JWTVerifyGetKey = (header, token) => {
    if (typeof header.kid !== 'string' || header.kid.length === 0) {
      throw new AccessTokenError('invalid', 'token header has no key id (kid)');
    }
    return keySet(header, token);
  };

  const verifyOptions = {
    issuer: options.issuer,
    audience: options.audience,
    algorithms: [ACCESS_TOKEN_ALGORITHM],
    typ: ACCESS_TOKEN_TYPE,
    requiredClaims: ['sub', 'jti', 'iat', 'exp', 'role'],
    clockTolerance: options.clockToleranceSeconds ?? 5,
  };

  return {
    async verify(token) {
      if (typeof token !== 'string' || token.length === 0 || token.length > MAX_TOKEN_LENGTH) {
        throw new AccessTokenError('invalid', 'token is missing or has an invalid length');
      }

      let payload: JWTPayload;
      try {
        ({ payload } = await jwtVerify(token, getKey, verifyOptions));
      } catch (error) {
        throw toAccessTokenError(error);
      }
      return toClaims(payload);
    },
  };
}

function toAccessTokenError(error: unknown): AccessTokenError {
  if (error instanceof AccessTokenError) return error;
  if (error instanceof errors.JWTExpired) {
    return new AccessTokenError('expired', 'token has expired', { cause: error });
  }
  // Problems obtaining the keys (timeout, unreachable host, bad JWKS response) are not the
  // token's fault. Everything else jose reports is a problem with the token itself.
  if (
    error instanceof errors.JWKSTimeout ||
    error instanceof errors.JWKSInvalid ||
    !(error instanceof errors.JOSEError) ||
    error.code === 'ERR_JOSE_GENERIC'
  ) {
    return new AccessTokenError('keys_unavailable', 'signing keys are unavailable', {
      cause: error,
    });
  }
  return new AccessTokenError('invalid', `token is invalid (${error.code})`, { cause: error });
}

function toClaims(payload: JWTPayload): AccessTokenClaims {
  const { sub, role, iss, aud, iat, exp, jti } = payload as JWTPayload & { role?: unknown };

  if (typeof sub !== 'string' || !UUID.test(sub)) {
    throw new AccessTokenError('invalid', 'token subject is not a valid user id');
  }
  if (typeof role !== 'string' || !KNOWN_ROLES.has(role)) {
    // Deny by default: a role this service does not know about grants nothing.
    throw new AccessTokenError('invalid', 'token role is not recognised');
  }
  if (
    typeof jti !== 'string' ||
    jti.length === 0 ||
    typeof iss !== 'string' ||
    aud === undefined ||
    typeof iat !== 'number' ||
    typeof exp !== 'number'
  ) {
    throw new AccessTokenError('invalid', 'token is missing required claims');
  }

  return { sub, role: role as Role, iss, aud, iat, exp, jti };
}
