import type { PublicUser, Role } from './identity.js';

/**
 * The verified claims of a YourSarthi access token (an RS256 JWT issued by the Identity Service).
 * Header: `alg: RS256`, `typ: at+jwt` (RFC 9068), `kid` naming the signing key in the JWKS.
 *
 * Downstream services obtain this object only from the shared verifier in @yoursarthi/common,
 * never by decoding a token themselves.
 */
export interface AccessTokenClaims {
  /** Subject: the user's id (UUID). The only trustworthy identity of the caller. */
  sub: string;
  /** The user's role at the time the token was issued. */
  role: Role;
  /** Issuer: the Identity Service's base URL. */
  iss: string;
  /** Audience the token is valid for. */
  aud: string | string[];
  /** Issued-at, seconds since the epoch. */
  iat: number;
  /** Expiry, seconds since the epoch. */
  exp: number;
  /** Unique token id. */
  jti: string;
}

/**
 * `data` of a successful login or refresh. The refresh token is NOT in the body: it is set as an
 * HttpOnly cookie, so page scripts (and therefore XSS) can never read it.
 */
export interface AuthTokenResponse {
  accessToken: string;
  tokenType: 'Bearer';
  /** Access-token lifetime in seconds. Refresh shortly before it elapses. */
  expiresIn: number;
  user: PublicUser;
}

/** The JWT `typ` header value for access tokens (RFC 9068). */
export const ACCESS_TOKEN_TYPE = 'at+jwt';
