# ADR 0004: Shared `authenticate` + `authorizeRoles` middleware

- **Status:** Accepted
- **Date:** 2026-11-28

## Context

Every service must answer two separate questions for each request:

- **Authentication**: _who is calling?_ Answered by verifying the access token.
- **Authorization**: _is this caller allowed to do this?_ Answered by checking the caller's role
  (and, later, finer-grained rules such as "faculty may grade only their own course").

If each service implemented these itself, they would drift, and one mistake (trusting an
`X-User-Role` header, forgetting to check `aud`) would be enough to break the whole system.

## Decision

`@yoursarthi/common` provides two Express middleware functions that every service uses:

```ts
router.get('/users', authenticate(verifier), authorizeRoles('ADMIN'), handler);
```

- `authenticate(verifier)` accepts only `Authorization: Bearer <token>`, verifies it locally
  (ADR 0001), and sets `req.auth` to the verified claims. Failures map to:
  `401 UNAUTHENTICATED` (no token), `401 INVALID_TOKEN`, `401 TOKEN_EXPIRED` (client should
  refresh), or `503 AUTH_UNAVAILABLE` (keys unreachable: not the caller's fault).
- `authorizeRoles(...roles)` allows the request only if `req.auth.role` is listed; otherwise
  `403 FORBIDDEN`.
- Rules built into both:
  - **Deny by default.** Unknown roles in a token are rejected by the verifier; roles not listed
    in `authorizeRoles` are refused.
  - **Identity only from the verified token.** Headers such as `X-User-Id` / `X-User-Role` and
    ids in the URL or body are never treated as proof of identity.
  - **Fail closed.** `requireAuth(req)` and `authorizeRoles` throw (500) on a route that forgot
    `authenticate`, rather than letting the request through.
  - **Fail fast.** `authorizeRoles()` with no roles or an unknown role throws when the route is
    defined, so typos crash at startup.

**`authorizePermissions` is deliberately not implemented yet.** Every current route needs only a
role check, and an unused permission layer is code to maintain and get wrong. When a feature
needs finer rules, the plan is a static `Role -> Permission[]` map in `@yoursarthi/contracts`
and an `authorizePermissions(...)` middleware next to `authorizeRoles`. The token stays the same
(it already carries `role`), so no route or token format changes are needed. Resource-level rules
("only the course's own faculty") belong in each service's business logic, not in middleware.

## Consequences

**Good**

- One audited implementation of the security-critical path, tested once (including mutation
  tests that remove each check and confirm a test fails).
- Route definitions show their access rules at a glance.
- Clear 401 vs 403 semantics for clients.

**Costs**

- All services depend on `@yoursarthi/common` and must upgrade it together for security fixes.
- Role changes take effect at the user's next token refresh (at most 15 minutes), because the
  role is read from the token. Endpoints that must see the current role (like `/users/me`) read
  the database.
