# Identity Service architecture

The Identity Service owns **who users are** and **how they prove it**: accounts, passwords, roles,
access-token issuance, refresh-token sessions and the publication of its public signing keys.
Every other YourSarthi service relies on it, but none calls it per request.

- [Where it fits](#where-it-fits)
- [Components](#components)
- [Request pipeline](#request-pipeline)
- [Flows](#flows): login, refresh-token rotation, JWT verification
- [Authentication vs authorization](#authentication-vs-authorization)
- [Database design](#database-design)
- [Security considerations](#security-considerations)
- [Configuration](#configuration)
- [Operations](#operations), including [key rotation](#key-rotation) and [deployment notes](#deployment-notes)
- [Integrating a new service](#integrating-a-new-service)
- [Known limitations](#known-limitations)

Endpoint details are in the [API reference](../api/identity-api.md); the reasoning behind the main
choices is in the [ADRs](../decisions/README.md).

## Where it fits

```mermaid
flowchart LR
  B["Browser SPA"] -- "register, login,<br/>refresh (cookie), logout" --> ID["Identity Service"]
  ID --- DB[("identity_db")]
  B -- "API calls with<br/>Authorization: Bearer" --> S["Other services<br/>(Academic, Assessment, ...)"]
  S -. "GET /.well-known/jwks.json<br/>(cached; refetched on unknown kid)" .-> ID
```

- The Identity Service **signs** access tokens with its RSA private key.
- Other services **verify** them locally with the public key from the JWKS, using the shared
  verifier in `@yoursarthi/common` ([ADR 0001](../decisions/0001-rs256-asymmetric-access-tokens.md)).
- If the Identity Service is down, already-issued access tokens keep working until they expire
  (≤ 15 minutes); only login and refresh are unavailable.

## Components

```
packages/contracts/     shared types only: envelope, ErrorCode, Role, PublicUser, AccessTokenClaims
packages/common/        shared runtime: access-token verifier, authenticate, authorizeRoles, AppError
services/identity-service/
  src/config/           Zod-validated environment -> typed AppConfig (fails fast at startup)
  src/keys/             key store: loads and validates RSA keys, builds the public JWKS
  src/db/               pg pool, withTransaction, migration runner and CLI
  src/repositories/     SQL only: users, refresh_tokens
  src/services/         business logic: auth (login/refresh/logout), accounts, tokens, users
  src/controllers/      HTTP adapters: request -> service call -> response (and cookies)
  src/routes/           routers and their middleware chains
  src/middleware/       errors, validation, request logging, rate limiting, JSON guard
  src/validators/       Zod schemas for request bodies and queries
  src/utils/            password hashing, refresh-token helpers, logger, response helper
  migrations/           versioned SQL migrations (node-pg-migrate)
  scripts/              dev tooling: keys:generate, bootstrap:admin (not in the production build)
```

Dependencies point inwards: routes -> controllers -> services -> repositories -> PostgreSQL.
Controllers never contain SQL; repositories never know about HTTP. Repositories take a `Db`
(pool or transaction client), so services can compose them inside one transaction.

| Component             | Responsibility                                                                                 |
| --------------------- | ---------------------------------------------------------------------------------------------- |
| `config/env.ts`       | Parses and validates every environment variable; invalid config stops startup                  |
| `keys/key-store.ts`   | Loads the signing key and retired public keys; rejects non-RSA, < 2048-bit or mismatched pairs |
| `token.service.ts`    | Issues RS256 access tokens (`sub, role, iss, aud, iat, exp, jti`, header `kid`, `typ: at+jwt`) |
| `auth.service.ts`     | Login, refresh rotation with reuse detection, logout, logout-all                               |
| `accounts.service.ts` | Creates accounts (hash, insert, duplicate mapping) and maps users to `PublicUser`              |
| `users.service.ts`    | Profile and admin user listing                                                                 |
| `@yoursarthi/common`  | Verifier (local or remote JWKS), `authenticate`, `authorizeRoles`, `AppError`                  |

## Request pipeline

Middleware order in `app.ts`, outermost first:

1. **Request logger** (pino-http): assigns/propagates `X-Request-Id`; one compact JSON line per
   request (health probes excluded); credentials redacted.
2. **helmet**: security headers. **CORS**: only `CORS_ORIGIN`, with credentials.
3. **JSON body parser**: 100 KB limit.
4. Routes: `/health/*`, `/.well-known/jwks.json`, `/api/v1/*` (sets `Cache-Control: no-store`).
   Each route adds what it needs: rate limiter, `validateBody`/`validateQuery`, JSON content-type
   guard, `authenticate`, `authorizeRoles`.
5. **404 handler**, then the **error handler**: every error leaves as the standard envelope.
   `AppError`s keep their status and code; anything else becomes a generic 500 (stack traces
   only when `NODE_ENV=development`).

## Flows

### Login

```mermaid
sequenceDiagram
  autonumber
  participant C as Client
  participant I as Identity Service
  participant D as identity_db
  C->>I: POST /api/v1/auth/login {email, password}
  Note over I: per-IP limiter, validate + normalise email, per-email limiter
  I->>D: SELECT user by email
  Note over I: Argon2id verify: against the user's hash,<br/>or a dummy hash if no such user (same timing)
  alt wrong password or unknown email
    I-->>C: 401 INVALID_CREDENTIALS
  else account disabled
    I-->>C: 403 ACCOUNT_DISABLED
  else ok
    Note over I: rehash if Argon2 parameters were upgraded
    I->>D: INSERT refresh_tokens (sha256(token), new family_id, expires now()+7d)
    Note over I: sign RS256 access token
    I-->>C: 200 {accessToken, expiresIn, user} + Set-Cookie ys_refresh_token (HttpOnly, Secure, SameSite=Strict)
  end
```

### Refresh-token rotation

```mermaid
sequenceDiagram
  autonumber
  participant C as Client
  participant I as Identity Service
  participant D as identity_db
  C->>I: POST /api/v1/auth/refresh (cookie, Content-Type: application/json)
  I->>D: BEGIN; SELECT ... WHERE token_hash = sha256(cookie) FOR UPDATE
  Note over D: row locked: a concurrent refresh with the same token waits here
  alt not found, expired, logged out, or user disabled
    I->>D: COMMIT
    I-->>C: 401 INVALID_REFRESH_TOKEN (cookie cleared)
  else already ROTATED (replay)
    I->>D: UPDATE family SET revoked (REUSE_DETECTED); COMMIT
    Note over I: log security warning
    I-->>C: 401 REFRESH_TOKEN_REUSED (cookie cleared)
  else active
    I->>D: INSERT new token (same family); UPDATE old SET ROTATED, replaced_by = new
    Note over I: sign access token (inside the transaction)
    I->>D: COMMIT
    I-->>C: 200 {accessToken, ...} + Set-Cookie (new refresh token)
  end
```

Design points ([ADR 0002](../decisions/0002-refresh-token-rotation.md)):

- The outcome is **decided inside** the transaction and **acted on after** commit, so a replay's
  family revocation is committed before the 401 goes out.
- The access token is signed inside the transaction: if signing failed, the rotation rolls back
  instead of leaving the client without a usable refresh token.
- `markRotated` only updates a still-active row; if it ever matched nothing, the transaction rolls
  back (defence in depth behind the row lock).
- A deterministic test proves the lock: a second transaction with `lock_timeout = 200ms` must fail
  with `55P03` while the first holds the row.

### JWT verification (any service)

```mermaid
flowchart TD
  A["Authorization: Bearer &lt;token&gt;"] --> B{"Bearer header present?"}
  B -- no --> U["401 UNAUTHENTICATED"]
  B -- yes --> K{"header has kid?"}
  K -- no --> X["401 INVALID_TOKEN"]
  K -- yes --> J{"kid in cached JWKS?"}
  J -- "no: refetch JWKS (30 s cooldown)" --> J2{"kid found now?"}
  J2 -- no --> X
  J2 -- "JWKS unreachable" --> V["503 AUTH_UNAVAILABLE"]
  J -- yes --> S{"alg RS256, typ at+jwt,<br/>signature valid?"}
  J2 -- yes --> S
  S -- no --> X
  S -- yes --> C{"iss and aud match,<br/>exp not passed (5 s skew)?"}
  C -- expired --> E["401 TOKEN_EXPIRED"]
  C -- "wrong iss/aud" --> X
  C -- yes --> R{"sub is UUID, role known,<br/>jti/iat/exp present?"}
  R -- no --> X
  R -- yes --> OK["req.auth = claims"]
```

## Authentication vs authorization

- **Authentication** answers _who is calling?_ `authenticate` verifies the access token and puts
  the verified claims in `req.auth`. Failure is **401**: "we do not know who you are".
- **Authorization** answers _may this caller do this?_ `authorizeRoles('ADMIN', ...)` checks
  `req.auth.role`. Failure is **403**: "we know who you are, and the answer is no".

Rules ([ADR 0004](../decisions/0004-authn-authz-middleware.md)): deny by default; identity only
from the verified token (never `X-User-*` headers or ids in the URL/body); fail closed if
`authenticate` is missing; role lists validated at startup. Resource-level rules ("faculty may
only grade their own course") belong in each service's business logic.

## Database design

Database `identity_db`, owned by the role `yoursarthi_identity`
([ADR 0003](../decisions/0003-database-per-service.md)). Three migrations, applied in order.

```mermaid
erDiagram
  roles ||--o{ users : "role"
  users ||--o{ refresh_tokens : "user_id (ON DELETE CASCADE)"
  refresh_tokens |o--o| refresh_tokens : "replaced_by_token_id"
  roles {
    text code PK
    text description
    timestamptz created_at
  }
  users {
    uuid id PK
    text name
    text email UK
    text password_hash
    text role FK
    boolean is_active
    timestamptz created_at
    timestamptz updated_at
  }
  refresh_tokens {
    uuid id PK
    uuid user_id FK
    bytea token_hash UK
    uuid family_id
    timestamptz expires_at
    timestamptz revoked_at
    text revoked_reason
    timestamptz created_at
    uuid replaced_by_token_id FK
  }
```

Constraints enforced by the database itself (so they hold even if application code has a bug):

| Table            | Constraint                                                                                                                                                                                                                                                        |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `roles`          | `code` matches `^[A-Z][A-Z_]{1,31}$`; seeded ADMIN, FACULTY, STUDENT. Adding a role = one INSERT                                                                                                                                                                  |
| `users`          | `email` unique **and** already normalised (`email = lower(btrim(email))`), 3-254 chars; name 1-100 chars; `password_hash LIKE '$argon2%'` (no plaintext by accident); `role` FK `ON DELETE RESTRICT`; `updated_at` trigger                                        |
| `refresh_tokens` | `token_hash` unique and exactly 32 bytes; `expires_at > created_at`; `revoked_at` and `revoked_reason` set together; reason in ROTATED/LOGOUT/LOGOUT_ALL/REUSE_DETECTED; `replaced_by_token_id` only when ROTATED, never itself; `user_id` FK `ON DELETE CASCADE` |

Indexes: `users_email_unique`; `refresh_tokens_token_hash_unique` (token lookup),
`refresh_tokens_family_id_idx` (logout, replay revocation), `refresh_tokens_user_id_idx`
(logout-all, cascade deletes). Expiry is always computed and compared with the database clock.

## Security considerations

| Threat                      | Mitigation                                                                                                                                                                 |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Password database leak      | Argon2id (19 MiB, t=2, p=1, OWASP baseline), random salt; NFKC normalisation; transparent rehash on parameter upgrade                                                      |
| Online password guessing    | Per-IP limit on login/register; per-email limit on **failed** logins across IPs                                                                                            |
| User enumeration            | Login: identical response and timing (dummy hash) for unknown email vs wrong password. Registration does reveal existing emails (409): accepted trade-off, rate-limited    |
| Forged access tokens        | RS256 only (blocks `alg: none` and HS256 key confusion); `kid` and `typ: at+jwt` required; exact `iss`/`aud`; unknown roles rejected; private key never leaves the service |
| Stolen refresh token        | HttpOnly cookie (unreadable by XSS), Secure, SameSite=Strict, path-scoped; rotation with family revocation on reuse; stored only as SHA-256                                |
| CSRF on cookie endpoints    | SameSite=Strict, plus `Content-Type: application/json` required (forms cannot send it; cross-origin fetch needs a CORS preflight)                                          |
| Race conditions in rotation | `SELECT … FOR UPDATE` row lock; guarded update; deterministic lock test                                                                                                    |
| Privilege escalation        | Registration always STUDENT (strict schema rejects `role`); roles only from the verified token; deny by default                                                            |
| Leaking internals           | Generic 500s; stack traces only in development; errors never echo key material or secrets                                                                                  |
| Secrets in logs             | Compact request-log serializers (no headers, no bodies); redaction of auth headers, cookies, passwords and tokens as a backstop                                            |
| Secrets in git              | `.env`, `.keys/`, `*.pem` gitignored; key generation refuses to overwrite                                                                                                  |
| Misconfiguration            | Zod validation fails fast; key pair validated at startup; warnings for insecure production settings                                                                        |
| Spoofed client IP           | `TRUST_PROXY` is a hop count; `true` (trust anything) is refused                                                                                                           |

## Configuration

All configuration comes from environment variables, validated at startup. Locally they are read
from `services/identity-service/.env` (copy `.env.example`).

| Variable                     | Default     | Purpose                                                                       |
| ---------------------------- | ----------- | ----------------------------------------------------------------------------- |
| `NODE_ENV`                   | development | `development`, `test` or `production`                                         |
| `PORT`                       | 4001        | HTTP port                                                                     |
| `LOG_LEVEL`                  | info        | pino level (`silent` … `trace`)                                               |
| `DATABASE_URL`               | (required)  | `postgres://…/identity_db`; percent-encode special characters in the password |
| `DATABASE_POOL_MAX`          | 10          | max pool connections                                                          |
| `TEST_DATABASE_URL`          | (tests)     | test database; name must end in `_test` or `_test_db`                         |
| `JWT_ISSUER`                 | (required)  | `iss` claim, e.g. the service's base URL                                      |
| `JWT_AUDIENCE`               | (required)  | `aud` claim, e.g. `yoursarthi-api`                                            |
| `JWT_ACCESS_TOKEN_TTL`       | 15m         | access-token lifetime (`s`, `m`, `h`, `d`)                                    |
| `JWT_REFRESH_TOKEN_TTL`      | 7d          | refresh-token lifetime; must exceed the access-token TTL                      |
| `JWT_PRIVATE_KEY_PATH`       | (required)  | PEM (PKCS#8) RSA private key, ≥ 2048 bits                                     |
| `JWT_PUBLIC_KEY_PATH`        | (required)  | PEM (SPKI) public key; must match the private key                             |
| `JWT_KEY_ID`                 | (required)  | `kid` of the active key                                                       |
| `JWT_PREVIOUS_PUBLIC_KEYS`   | (empty)     | `kid=path,…`: retired keys still published during a rotation                  |
| `CORS_ORIGIN`                | (required)  | comma-separated allowed origins, no wildcards                                 |
| `TRUST_PROXY`                | false       | number of reverse proxies in front (see deployment notes)                     |
| `RATE_LIMIT_WINDOW`          | 15m         | rate-limit window                                                             |
| `RATE_LIMIT_AUTH_MAX`        | 20          | login/register requests per IP per window                                     |
| `RATE_LIMIT_LOGIN_EMAIL_MAX` | 10          | failed logins per email per window                                            |
| `REFRESH_COOKIE_SECURE`      | true        | `false` only for local HTTP development                                       |

## Operations

**Migrations** (from `services/identity-service`): `npm run db:migrate`, `npm run db:rollback
[-- <n>|all]`, `npm run db:create-migration -- <name>`. In a container, without dev tooling:
`node dist/db/migrate-cli.js up`. All pending migrations run in one transaction under an advisory
lock, so two replicas cannot migrate at once. Rolling back in production requires
`--allow-production`.

**Keys:** `npm run keys:generate` writes a 2048-bit RSA pair to the configured paths (default
`./.keys/`, gitignored) and refuses to overwrite existing files without `--force`.

**First administrator:** `npm run bootstrap:admin` (development only; see the README).

**Health:** `/health/live` never touches the database (a database outage must not make
Kubernetes restart healthy pods). `/health/ready` checks PostgreSQL with a 2 s timeout and turns
503 as soon as graceful shutdown starts.

**Graceful shutdown** on SIGTERM/SIGINT: readiness fails, the HTTP server stops accepting
connections and lets in-flight requests finish, then the database pool closes; forced exit
after 10 s.

**Logs:** one JSON line per request (`req.id`, method, url, remote address, user agent, status,
response time), `warn` for 4xx and `error` (with stack) for 5xx. Security events, such as
`security: refresh token reuse detected; session revoked`, are logged at `warn` with the user and
session (family) ids.

### Key rotation

Tokens signed with the old key must stay verifiable until they expire.

1. Generate a new pair at new paths, for example:
   `JWT_PRIVATE_KEY_PATH=./.keys/key-2-private.pem JWT_PUBLIC_KEY_PATH=./.keys/key-2-public.pem npm run keys:generate`
2. Point the service at the new pair, give it a new id, and keep the old public key published:
   ```
   JWT_PRIVATE_KEY_PATH=./.keys/key-2-private.pem
   JWT_PUBLIC_KEY_PATH=./.keys/key-2-public.pem
   JWT_KEY_ID=identity-key-2
   JWT_PREVIOUS_PUBLIC_KEYS=identity-key-1=./.keys/jwt-public.pem
   ```
3. Restart. New tokens carry `kid: identity-key-2`; verifiers that have not seen it refetch the
   JWKS automatically. Old tokens still verify against `identity-key-1`.
4. After at least `JWT_ACCESS_TOKEN_TTL` (plus a margin for clock skew), remove
   `JWT_PREVIOUS_PUBLIC_KEYS` and restart. Delete the old private key.

With several replicas, roll them quickly: until all are restarted, a verifier that fetched the
JWKS from a not-yet-restarted replica rejects new-key tokens for up to its 30 s refetch cooldown.

**Compromised key:** replace it immediately _without_ listing the old key in
`JWT_PREVIOUS_PUBLIC_KEYS`. Every outstanding access token becomes invalid; refresh tokens are
unaffected, so clients recover with one refresh.

### Deployment notes

- **Behind an ingress or load balancer, set `TRUST_PROXY` to the number of proxies** (usually
  `1`). Otherwise every request appears to come from the proxy's IP and all users share one
  per-IP rate-limit bucket.
- **Keep `REFRESH_COOKIE_SECURE=true`** anywhere other people can reach. The service logs an
  `insecure configuration` warning at startup if it is `false`, or if a public non-HTTPS origin
  is in `CORS_ORIGIN`, while `NODE_ENV=production`.
- **Rate limits are per replica** (in-memory counters): with N replicas the effective limit is up
  to N times higher.
- The private key must be provided as a mounted secret file; it is never baked into an image.

## Integrating a new service

A new service needs three settings: issuer, audience and the JWKS URL. No secret is shared.

```ts
import {
  authenticate,
  authorizeRoles,
  createAccessTokenVerifier,
  requireAuth,
} from '@yoursarthi/common';
import { Role } from '@yoursarthi/contracts';

const verifier = createAccessTokenVerifier({
  issuer: process.env.JWT_ISSUER!, // same value as the Identity Service
  audience: process.env.JWT_AUDIENCE!, // e.g. 'yoursarthi-api'
  keys: { jwksUrl: new URL(process.env.IDENTITY_JWKS_URL!) }, // http://identity-service/.well-known/jwks.json
});

router.post(
  '/courses',
  authenticate(verifier),
  authorizeRoles(Role.ADMIN, Role.FACULTY),
  (req, res) => {
    const { sub: userId, role } = requireAuth(req); // the only trustworthy identity
    // ...
  },
);
```

- Keys are cached for 10 minutes and refetched (at most every 30 s) when an unknown `kid` arrives.
- Map errors with the service's own error handler: `AppError` carries the status, code and
  headers (`WWW-Authenticate`, `Retry-After`).
- Never decode tokens by hand, never read `X-User-*` headers, and never connect to `identity_db`.
- This contract is tested end to end: a test starts the Identity Service on a real port and
  verifies its tokens using only the JWKS URL.

## Known limitations

- Access tokens cannot be revoked before expiry (≤ 15 min); logout ends refresh sessions only.
- Concurrent refreshes from the same client count as reuse; clients must serialise refresh calls.
- Expired `refresh_tokens` rows are not deleted yet (planned: periodic cleanup job).
- Rate-limit counters are in memory, per replica.
- No admin endpoints yet to change a user's role or disable an account (done via SQL for now);
  the first admin is created with a development-only script.
- No password reset, email verification or multi-factor authentication.
