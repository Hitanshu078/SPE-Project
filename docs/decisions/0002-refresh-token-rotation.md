# ADR 0002: Opaque, rotated refresh tokens with reuse detection

- **Status:** Accepted
- **Date:** 2026-11-28

## Context

Access tokens live for 15 minutes (ADR 0001), so clients need a way to get new ones without
asking the user for a password every 15 minutes. That credential, the refresh token, is
long-lived (7 days) and therefore the most valuable thing to steal.

## Decision

- **Opaque, not a JWT.** A refresh token is 32 random bytes (base64url). It carries no data, so
  it can only be checked against the database, which makes revocation immediate.
- **Hashed at rest.** Only `SHA-256(token)` is stored. A fast hash is enough because the input has
  256 bits of entropy; a slow password hash would add cost without adding security.
- **Rotation on every use.** `POST /auth/refresh` revokes the presented token
  (`revoked_reason = ROTATED`, `replaced_by_token_id` set) and issues a new one in the same
  **family** (one family = one login session).
- **Reuse detection.** If a token that was already rotated is presented again, either the client
  or an attacker has a stolen copy. We cannot tell which, so the **whole family is revoked**
  (`REUSE_DETECTED`), the response is `401 REFRESH_TOKEN_REUSED`, and a security warning is
  logged.
- **Atomicity.** Rotation runs in one transaction that locks the token row
  (`SELECT … FOR UPDATE`), so two concurrent refreshes cannot both rotate the same token. The
  revocation for a replay is committed before the 401 is returned.
- **Delivery.** The refresh token travels only in an `HttpOnly; Secure; SameSite=Strict` cookie
  with `Path=/api/v1/auth`. Page scripts cannot read it, and it is never sent to other routes.
  Refresh and logout also require `Content-Type: application/json` as CSRF defence in depth.
- **Expiry is sliding.** Each rotation issues a fresh 7-day token.

## Consequences

**Good**

- A stolen refresh token is useful only until either party next refreshes; then the theft is
  detected and the session ends.
- Logout and logout-all take effect immediately for refresh tokens.
- A database leak does not reveal usable refresh tokens.

**Costs**

- **Strict concurrency.** Two browser tabs refreshing at the same moment count as reuse and log
  the user out. Clients must allow at most one refresh request in flight (see the
  [API reference](../api/identity-api.md#client-integration-guide)).
- **One database write per refresh**, plus a row per issued token. Expired rows are not yet
  cleaned up; a periodic `DELETE FROM refresh_tokens WHERE expires_at < now() - interval '1 day'`
  job is planned.
- **Sliding expiry** means a session used at least weekly never expires. An absolute session cap
  can be added later without schema changes.
