# Identity Service API reference

Base URL (local): `http://localhost:4001`. All API routes are versioned under `/api/v1`.
Types referenced below live in `@yoursarthi/contracts`.

- [Conventions](#conventions)
- [Authentication endpoints](#authentication-endpoints): register, login, refresh, logout, logout-all
- [User endpoints](#user-endpoints): me, list users
- [RBAC demonstration](#rbac-demonstration)
- [Public keys (JWKS)](#public-keys-jwks)
- [Health probes](#health-probes)
- [Error codes](#error-codes)
- [Client integration guide](#client-integration-guide)

## Conventions

**Response envelope.** Every `/api/v1` and `/health` response is JSON in one of two shapes:

```json
{ "success": true, "data": {}, "message": "Optional human-readable summary" }
```

```json
{
  "success": false,
  "error": { "code": "MACHINE_READABLE_CODE", "message": "Safe summary", "details": {} }
}
```

Clients branch on `error.code`, never on `message`. `details` is present only where documented
(e.g. validation issues). Error responses never contain stack traces or internal details.
The JWKS endpoint is the one exception: it returns a bare JWKS document (see below).

**Validation errors** (`400 VALIDATION_ERROR`) list every problem, one entry per field. Unknown
fields are rejected rather than ignored:

```json
{
  "success": false,
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Request validation failed",
    "details": [
      { "path": "email", "message": "must be a valid email address" },
      { "path": "role", "message": "is not allowed" }
    ]
  }
}
```

**Authentication.** Protected routes need `Authorization: Bearer <accessToken>`. Failures carry
an RFC 6750 `WWW-Authenticate` header.

**Common headers.** Every response has `X-Request-Id`: a valid incoming `X-Request-Id`
(8-64 characters of `A-Z a-z 0-9 . _ -`) is propagated, otherwise a UUID is generated. Quote it
when reporting a problem. `/api/v1` responses carry `Cache-Control: no-store`. Security headers
are set by helmet. CORS allows only the origins in `CORS_ORIGIN`, with credentials.

**Errors any endpoint may return:** `400 MALFORMED_JSON`, `413 PAYLOAD_TOO_LARGE` (body over
100 KB), `404 NOT_FOUND` (unknown route), `500 INTERNAL_ERROR`.

---

## Authentication endpoints

### `POST /api/v1/auth/register`

Creates a **STUDENT** account. A client can never choose its role: sending `role` (or any other
unknown field) is a validation error. Privileged accounts are created by an administrator (the
first one via the `bootstrap:admin` script).

- **Auth:** none · **Rate limit:** `RATE_LIMIT_AUTH_MAX` per IP per `RATE_LIMIT_WINDOW`

Request:

```json
{ "name": "Asha Rao", "email": "asha@example.com", "password": "a-long-passphrase" }
```

| Field      | Rules                                                                 |
| ---------- | --------------------------------------------------------------------- |
| `name`     | trimmed, 1-100 characters, no control characters                      |
| `email`    | trimmed and lower-cased, valid address, at most 254 characters        |
| `password` | 8-128 characters, not trimmed; no composition rules (NIST SP 800-63B) |

`201 Created`:

```json
{
  "success": true,
  "data": {
    "user": {
      "id": "4d16b0ef-623a-4ea4-8e85-1b8f2526ff39",
      "name": "Asha Rao",
      "email": "asha@example.com",
      "role": "STUDENT",
      "isActive": true,
      "createdAt": "2026-11-28T09:27:11.087Z",
      "updatedAt": "2026-11-28T09:27:11.087Z"
    }
  },
  "message": "Registration successful"
}
```

Errors: `400 VALIDATION_ERROR` · `409 EMAIL_ALREADY_REGISTERED` · `429 RATE_LIMITED`

Registration does not log the user in; call `login` next.

### `POST /api/v1/auth/login`

- **Auth:** none · **Rate limits:** `RATE_LIMIT_AUTH_MAX` per IP, and `RATE_LIMIT_LOGIN_EMAIL_MAX`
  **failed** attempts per email address (across all IPs) per `RATE_LIMIT_WINDOW`

Request:

```json
{ "email": "asha@example.com", "password": "a-long-passphrase" }
```

`200 OK` (`AuthTokenResponse`):

```json
{
  "success": true,
  "data": {
    "accessToken": "eyJhbGciOiJSUzI1NiIsInR5cCI6ImF0K2p3dCIsImtpZCI6Imlk...",
    "tokenType": "Bearer",
    "expiresIn": 900,
    "user": {
      "id": "…",
      "name": "Asha Rao",
      "email": "asha@example.com",
      "role": "STUDENT",
      "isActive": true,
      "createdAt": "…",
      "updatedAt": "…"
    }
  },
  "message": "Login successful"
}
```

The refresh token is **not** in the body. It is set as a cookie:

```
Set-Cookie: ys_refresh_token=<43 chars>; Max-Age=604800; Path=/api/v1/auth; HttpOnly; Secure; SameSite=Strict
```

Errors:

| Status | Code                  | When                                                                |
| ------ | --------------------- | ------------------------------------------------------------------- |
| 400    | `VALIDATION_ERROR`    | missing/invalid fields, unknown fields                              |
| 401    | `INVALID_CREDENTIALS` | wrong password **or** unknown email (identical response and timing) |
| 403    | `ACCOUNT_DISABLED`    | correct password, but the account is disabled                       |
| 429    | `RATE_LIMITED`        | per-IP or per-email limit reached                                   |

Every login starts a new, independent session (for example one per device).

### `POST /api/v1/auth/refresh`

Exchanges the refresh cookie for a new access token **and a new refresh token** (rotation).

- **Auth:** the `ys_refresh_token` cookie
- **Required header:** `Content-Type: application/json` (send `{}` as the body)
- **Not rate-limited:** refresh tokens are unguessable, and legitimate clients refresh often.

`200 OK`: same shape as login (`AuthTokenResponse`), with `"message": "Token refreshed"`, and a
new `Set-Cookie`. The `user` reflects the current database state (e.g. a changed role).

Errors:

| Status | Code                     | When / what the client should do                                                |
| ------ | ------------------------ | ------------------------------------------------------------------------------- |
| 401    | `INVALID_REFRESH_TOKEN`  | no cookie, unknown/expired/logged-out token, or disabled user: log in again     |
| 401    | `REFRESH_TOKEN_REUSED`   | an already-used token was replayed; the whole session was revoked: log in again |
| 415    | `UNSUPPORTED_MEDIA_TYPE` | missing or non-JSON `Content-Type`                                              |

On every 401 the response also clears the cookie.

### `POST /api/v1/auth/logout`

Ends the session the refresh cookie belongs to (every token of that session, including earlier
rotations). Idempotent: succeeds even without a cookie or with an unknown one.

- **Auth:** the `ys_refresh_token` cookie (optional) · **Required header:**
  `Content-Type: application/json`

`200 OK`, and the cookie is cleared:

```json
{ "success": true, "data": null, "message": "Logged out" }
```

Errors: `415 UNSUPPORTED_MEDIA_TYPE`.

Already-issued access tokens stay valid until they expire (at most `JWT_ACCESS_TOKEN_TTL`).
Clients must discard theirs on logout.

### `POST /api/v1/auth/logout-all`

Ends **every** session of the caller (all devices).

- **Auth:** `Authorization: Bearer <accessToken>`. The user is taken only from the token; ids in
  headers or the body are ignored.

`200 OK`, and the cookie is cleared:

```json
{ "success": true, "data": { "revokedSessions": 2 }, "message": "Logged out of all sessions" }
```

`revokedSessions` counts the refresh tokens that were still active.

Errors: `401 UNAUTHENTICATED` · `401 INVALID_TOKEN` · `401 TOKEN_EXPIRED` · `503 AUTH_UNAVAILABLE`

---

## User endpoints

All require `Authorization: Bearer <accessToken>`.

### `GET /api/v1/users/me`

The caller's own profile, read from the database, so `role` and `isActive` are current even if the
token is up to 15 minutes old.

`200 OK`: `{ "success": true, "data": { "user": PublicUser } }`

Errors: `401 UNAUTHENTICATED | INVALID_TOKEN | TOKEN_EXPIRED` · `403 ACCOUNT_DISABLED` (disabled
after the token was issued) · `404 NOT_FOUND` (account deleted after the token was issued)

### `GET /api/v1/users` (ADMIN only)

| Query      | Default | Rules                           |
| ---------- | ------- | ------------------------------- |
| `page`     | 1       | integer ≥ 1                     |
| `pageSize` | 20      | integer 1-100                   |
| `role`     | (all)   | `ADMIN`, `FACULTY` or `STUDENT` |

Unknown parameters, repeated parameters and out-of-range values are `400 VALIDATION_ERROR`.
Results are newest first, in a stable order.

`200 OK`:

```json
{
  "success": true,
  "data": {
    "users": [
      {
        "id": "…",
        "name": "…",
        "email": "…",
        "role": "FACULTY",
        "isActive": true,
        "createdAt": "…",
        "updatedAt": "…"
      }
    ],
    "pagination": { "page": 1, "pageSize": 20, "total": 3, "totalPages": 1 }
  }
}
```

Errors: `400 VALIDATION_ERROR` · `401 UNAUTHENTICATED | INVALID_TOKEN | TOKEN_EXPIRED` ·
`403 FORBIDDEN` (not an ADMIN; checked before the query is validated)

---

## RBAC demonstration

### `GET /api/v1/rbac-demo/staff` (ADMIN or FACULTY)

Shows the `authenticate` + `authorizeRoles` pattern every service uses.

`200 OK`:

```json
{
  "success": true,
  "data": { "allowedRoles": ["ADMIN", "FACULTY"], "caller": { "id": "…", "role": "FACULTY" } },
  "message": "Access granted to staff-only resource"
}
```

Errors: `401` (no or invalid token) · `403 FORBIDDEN` (STUDENT)

---

## Public keys (JWKS)

### `GET /.well-known/jwks.json`

The public keys that verify access tokens, in standard JWKS format (RFC 7517). **Not** wrapped in
the envelope. Public, no authentication, `Cache-Control: public, max-age=300`.

```json
{
  "keys": [
    {
      "kty": "RSA",
      "n": "gt72_vWkLFp…",
      "e": "AQAB",
      "kid": "identity-key-1",
      "alg": "RS256",
      "use": "sig"
    }
  ]
}
```

During a key rotation the document lists more than one key. Never contains private key material.
Services should not call this directly; use `createAccessTokenVerifier` from `@yoursarthi/common`
(see the [architecture guide](../architecture/identity-service.md#integrating-a-new-service)).

---

## Health probes

| Endpoint            | 200 when                      | Otherwise                                                                                                  |
| ------------------- | ----------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `GET /health/live`  | the process is running        | (no failure mode; it does not check the database)                                                          |
| `GET /health/ready` | PostgreSQL answers within 2 s | `503 SERVICE_NOT_READY` (`details: { database: "down" }`), or `503 SHUTTING_DOWN` during graceful shutdown |

```json
{
  "success": true,
  "data": { "status": "ready", "checks": { "database": "up" } },
  "message": "Service is ready"
}
```

Health requests are not written to the request log.

---

## Error codes

| Code                       | Status | Meaning                                                            |
| -------------------------- | ------ | ------------------------------------------------------------------ |
| `BAD_REQUEST`              | 4xx    | other malformed request                                            |
| `VALIDATION_ERROR`         | 400    | body or query failed validation; see `details`                     |
| `MALFORMED_JSON`           | 400    | body is not valid JSON                                             |
| `UNAUTHENTICATED`          | 401    | no access token                                                    |
| `INVALID_TOKEN`            | 401    | access token malformed, forged, wrong issuer/audience, unknown key |
| `TOKEN_EXPIRED`            | 401    | access token expired: refresh and retry                            |
| `INVALID_CREDENTIALS`      | 401    | wrong email or password                                            |
| `INVALID_REFRESH_TOKEN`    | 401    | refresh session missing, expired or ended: log in again            |
| `REFRESH_TOKEN_REUSED`     | 401    | refresh token replayed; session revoked: log in again              |
| `ACCOUNT_DISABLED`         | 403    | account is disabled                                                |
| `FORBIDDEN`                | 403    | authenticated, but the role does not allow this                    |
| `NOT_FOUND`                | 404    | unknown route, or the resource does not exist                      |
| `EMAIL_ALREADY_REGISTERED` | 409    | registration with an existing email                                |
| `PAYLOAD_TOO_LARGE`        | 413    | body over 100 KB                                                   |
| `UNSUPPORTED_MEDIA_TYPE`   | 415    | wrong `Content-Type` (refresh/logout need `application/json`)      |
| `RATE_LIMITED`             | 429    | too many requests; see `RateLimit` and `Retry-After` headers       |
| `INTERNAL_ERROR`           | 500    | unexpected error; quote the `X-Request-Id`                         |
| `SERVICE_NOT_READY`        | 503    | readiness check failed (database unreachable)                      |
| `SHUTTING_DOWN`            | 503    | the instance is shutting down; retry elsewhere                     |
| `AUTH_UNAVAILABLE`         | 503    | signing keys unreachable, tokens cannot be verified; retry         |

---

## Client integration guide

How a browser SPA (the future React frontend) should use this API.

1. **Keep the access token in memory only** (a JavaScript variable or React state), never in
   `localStorage` or `sessionStorage`, where any XSS could read it. The refresh token is in an
   HttpOnly cookie that scripts cannot read at all.
2. **Send cookies on auth calls.** Use `fetch(url, { credentials: 'include' })` for `login`,
   `refresh`, `logout` and `logout-all`. Send `Content-Type: application/json` and a JSON body
   (`{}` if there is nothing else) on `refresh` and `logout`.
3. **After a page reload**, call `refresh` once to restore the session: no password needed while
   the refresh cookie is valid.
4. **Refresh before expiry**, e.g. about a minute before `expiresIn` elapses, or on a
   `401 TOKEN_EXPIRED`: refresh, then retry the original request once.
5. **Only one refresh request in flight at a time.** Share one pending promise across the app (and
   coordinate across tabs, e.g. with a `BroadcastChannel` or the Web Locks API). Two concurrent
   refreshes with the same token count as token reuse, and the server ends the session
   (`REFRESH_TOKEN_REUSED`). This is deliberate: it is how token theft is detected.
6. On `INVALID_REFRESH_TOKEN` or `REFRESH_TOKEN_REUSED`, drop the access token and send the user to
   the login page.
7. On logout, call `logout` and discard the in-memory access token.

The web app in `web/` follows this guide; see the [web app architecture](../architecture/web-app.md#session-handling)
and [ADR 0005](../decisions/0005-browser-session-handling.md).

The cookie is `Secure`, so it is sent only over HTTPS (or `http://localhost` in most browsers).
For local HTTP development the service can run with `REFRESH_COOKIE_SECURE=false`; never use that
anywhere others can reach.
