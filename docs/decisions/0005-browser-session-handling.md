# ADR 0005: Browser session handling

- **Status:** Accepted
- **Date:** 2026-11-28

## Context

The web app must keep a user signed in across page reloads and tabs, using the tokens from
ADR 0001 (short-lived RS256 access tokens) and ADR 0002 (rotated refresh tokens with reuse
detection). Three forces pull against each other:

- **XSS exposure.** Anything stored where page JavaScript can read it (`localStorage`,
  `sessionStorage`, a non-HttpOnly cookie) can be stolen by injected script and used elsewhere.
- **Reuse detection.** The server ends the whole session if a refresh token is presented twice.
  That catches theft, but it also catches an honest client that refreshes twice at once, for
  example two tabs reloading together.
- **User experience.** Users should not be asked for a password on every reload, or signed out
  because the network blipped.

## Decision

1. **The access token is kept in memory only**: a closure variable in the API client, never in Web
   Storage or a readable cookie. A reload discards it on purpose.
2. **The refresh token stays in the HttpOnly cookie** the server sets (`SameSite=Strict`,
   `Path=/api/v1/auth`). The app calls the API on its own origin (`/api`, proxied in development,
   routed by the ingress in production), so the cookie works without CORS. Requests use
   `credentials: 'same-origin'`.
3. **On load, the session is restored with one refresh.** It then refreshes on a timer one minute
   before the access token expires, and refreshes-and-retries exactly once on
   `401 TOKEN_EXPIRED` / `INVALID_TOKEN`.
4. **Refreshes are single-flight within a tab and serialised across tabs** with the Web Locks API
   (`navigator.locks.request('yoursarthi:auth-refresh', …)`). The second tab waits, then sends the
   cookie the first tab's refresh just rotated, so it is never a replay. Where Web Locks are
   unavailable, the client falls back to the in-tab single flight.
5. **Only a definitive answer ends the session:** `INVALID_REFRESH_TOKEN` or
   `REFRESH_TOKEN_REUSED`. Network errors and 5xx responses keep it. The login page tells the user
   why they were signed out.
6. **An explicit sign-out forgets the current page**; a session that ends on its own remembers it,
   so the user returns there after signing in again.

## Consequences

- **XSS still matters.** Script running inside the page can call the API while it runs, but it
  cannot take a token away for later use: the access token is never stored where it can be read
  afterwards, and the refresh token is never readable at all. A strict Content Security Policy
  (planned with the ingress) remains the main defence.
- **Reloads cost one refresh request each.** That is cheap and keeps the access token out of
  storage.
- **Proof in a real browser.** Two independent clients refreshing at the same instant both
  succeeded with the lock, and the second was rejected as reuse without it, in every run. The
  lock prevents real false alarms, not theoretical ones.
- **Web Locks need a modern browser.** Every current evergreen browser has them. On an older one,
  two tabs refreshing at the same instant could end the session, and the user would simply sign in
  again.
- **Role changes apply at the next refresh**, at most one access-token lifetime later (see ADR 0001).
