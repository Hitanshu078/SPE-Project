# ADR 0001: RS256 (asymmetric) access tokens with a published JWKS

- **Status:** Accepted
- **Date:** 2026-11-28

## Context

YourSarthi will have several services (Identity, Academic, Assessment, Evaluation, and an
evaluation worker). Every one of them must decide, on every request, who the caller is. Two
common designs:

1. **HS256**: one shared HMAC secret signs and verifies tokens.
2. **RS256**: the Identity Service signs with an RSA **private** key; everyone else verifies with
   the matching **public** key.

We also do not want every request in every service to call the Identity Service: that would make
it a single point of failure and add a network hop to every request.

## Decision

- Access tokens are **RS256 JWTs**, 15 minutes by default, with header `typ: at+jwt` (RFC 9068)
  and a `kid`, and claims `sub, role, iss, aud, iat, exp, jti`.
- The Identity Service publishes its public keys at `GET /.well-known/jwks.json` (RFC 7517).
- Other services verify tokens **locally** with `createAccessTokenVerifier` from
  `@yoursarthi/common`, which fetches and caches the JWKS. It accepts only RS256, requires `kid`
  and `typ`, and checks issuer, audience, expiry, `sub` format and the role.
- Key rotation: the service signs with one active key and can keep publishing retired public keys
  (`JWT_PREVIOUS_PUBLIC_KEYS`) until tokens signed by them have expired.

## Consequences

**Good**

- Only the Identity Service can mint tokens. A compromised downstream service can read the public
  key but cannot forge a token. With HS256, any service holding the secret could forge an ADMIN.
- No per-request call to the Identity Service. If it is down, existing tokens keep working until
  they expire; only login and refresh stop.
- Standard formats (JWT, JWKS) mean any language or library can verify tokens.

**Costs**

- Access tokens cannot be revoked before they expire. Logout ends the refresh token immediately,
  but an already-issued access token stays valid for up to 15 minutes. The short lifetime is the
  mitigation. A deny-list would reintroduce the per-request lookup we wanted to avoid.
- RS256 signatures are larger (256 bytes for RSA-2048) and slower to create than HMAC. Both are
  negligible at our scale.
- Key management is real work: generation, secret storage, rotation. See the rotation procedure
  in [identity-service.md](../architecture/identity-service.md#key-rotation).
