# Web app architecture

The YourSarthi web app (`web/`) is a React single-page app. Phase 1 covers what the Identity
Service offers: sign-in, registration, the user's profile and sessions, and an administrator's
user list. Later phases add pages for the Academic, Assessment and Evaluation services on the same
foundations.

- [Stack](#stack)
- [Source layout](#source-layout)
- [Routes](#routes)
- [Session handling](#session-handling)
- [Talking to the API](#talking-to-the-api)
- [The admin users page](#the-admin-users-page)
- [Look and feel](#look-and-feel)
- [Testing](#testing)
- [Running it](#running-it)
- [Known limitations](#known-limitations)

## Stack

| Area      | Choice                                                                  |
| --------- | ----------------------------------------------------------------------- |
| UI        | React 19, TypeScript 6 (strict), plain CSS with design tokens           |
| Build     | Vite 8                                                                  |
| Routing   | React Router 7.18 (data router: `createBrowserRouter`)                  |
| Icons     | `@remixicon/react` (SVG components; only the icons used are bundled)    |
| Fonts     | `@fontsource/inter`, Latin and Latin Extended subsets, bundled (no CDN) |
| API types | `@yoursarthi/contracts`, the same types the services use                |
| Tests     | Vitest, Testing Library, jsdom 29, msw 3 (network-level fakes)          |

**Version pins.** React Router 8 and jsdom 31 require Node ≥ 22.22, and this project supports
Node 22.12 and later. React Router 7.18 has the same API, and jsdom is pinned to 29.1 with a root
`overrides` entry so there is exactly one copy. `npm run check` starts with `check:engines`
(`scripts/check-engines.mjs`), which fails if any installed package's `engines.node` excludes the
running Node version, so a dependency like this can no longer slip in as a mere npm warning.

## Source layout

```
web/src/
  api/           client.ts (typed API client, token refresh), errors.ts (ApiError, messages)
  auth/          AuthProvider (session state), guards (RequireAuth, RequireRole, GuestOnly),
                 token-store (in-memory access token), refresh-schedule
  components/ui/ design kit: Button, TextField, Card, Badge, Banner, Spinner
  layout/        AuthLayout (sign-in split screen), AppShell (sidebar + header), navigation
  pages/         Login, Register, Profile, AdminUsers, error pages
  styles/        tokens.css, base.css, components.css, layout.css
  test/          msw server, fake Identity Service for page tests
  routes.tsx     the route table (shared by the app and the tests)
```

## Routes

| Path           | Who                | Page                                                 |
| -------------- | ------------------ | ---------------------------------------------------- |
| `/login`       | signed-out users   | sign in; shows why you were signed out, if relevant  |
| `/register`    | signed-out users   | create a STUDENT account, then sign in automatically |
| `/`            | any signed-in user | profile, and "sign out of all devices"               |
| `/admin/users` | ADMIN              | all users: paginated, filterable by role             |
| anything else  | anyone             | "page not found"                                     |

Three guards wrap the routes:

- `RequireAuth` shows a loader while the session is being restored, then either renders the page
  or sends the visitor to `/login`, remembering where they were going (`from`).
- `RequireRole` (inside `RequireAuth`) renders a "you don't have access" panel in place for other
  roles. It does not redirect, so the address bar still shows what was typed.
- `GuestOnly` sends signed-in users away from `/login` and `/register`, to `from` or `/`.

**Guards are a convenience, not security.** They decide what to _show_. Every API route checks the
access token and role on the server (ADR 0004). A student who bypasses the guard still gets
`403 FORBIDDEN` from `GET /users`, and the page shows the same "no access" panel for that 403.

## Session handling

The browser follows the Identity Service's
[client integration guide](../api/identity-api.md#client-integration-guide). The reasoning is in
[ADR 0005](../decisions/0005-browser-session-handling.md).

- **Access token in memory only.** It lives in a closure in `token-store.ts`, never in
  `localStorage`, `sessionStorage` or a readable cookie, so injected script cannot read it after
  the fact. A reload loses it on purpose.
- **Refresh token in an HttpOnly cookie** (`ys_refresh_token`, `SameSite=Strict`,
  `Path=/api/v1/auth`). Page JavaScript cannot read it, and the browser sends it only to the auth
  endpoints.
- **Restore on load.** `AuthProvider` calls `POST /auth/refresh` once when the app starts. React
  StrictMode runs that effect twice in development; the client's single-flight refresh turns it
  into one request.
- **Refresh before expiry.** After every new access token, a timer refreshes it one minute before
  it expires (`refreshDelayMs`). Any authenticated call made within 5 s of expiry refreshes first.
  On `401 TOKEN_EXPIRED` or `INVALID_TOKEN`, the client refreshes and retries **once**.
- **One refresh at a time, across tabs.** Concurrent callers share one pending refresh, and the
  refresh runs under a Web Lock (`navigator.locks`, name `yoursarthi:auth-refresh`) shared by
  every tab. Without the lock, two tabs refreshing together would present the same refresh token
  twice, and the server would treat that as theft (`REFRESH_TOKEN_REUSED`) and end the session.
  This was verified in a real browser: with the lock two simultaneous refreshes both succeed;
  without it the second is rejected as reuse, every time.
- **Why you were signed out.** The login page explains an expired session, a reused (possibly
  stolen) session, "signed out on all devices", or an unreachable server. A visitor who simply has
  no session sees no message.
- **Where you land after signing in.** If your session ends on its own (expiry, revocation), you
  return to the page you were on, including its query string, after signing in again. If you press
  **Sign out**, the next sign-in starts at your profile instead: the next person on a shared
  computer should not land on the previous user's page.
- **Failures keep the session.** A network error or 5xx during a refresh does not sign you out.
  If "sign out of all devices" fails, you stay signed in and can try again.

## Talking to the API

`createApiClient()` (in `api/client.ts`) is the only code that calls `fetch`.

- **Same origin.** It calls the relative path `/api/v1`. In development Vite proxies `/api` to the
  Identity Service; in production the ingress will route it. There is no CORS, and requests use
  `credentials: 'same-origin'`, so cookies never go to another origin.
- **One error type.** Every failure rejects with `ApiError { status, code, message, details }`.
  `code` is one of the server's error codes, or `NETWORK_ERROR` (no response) or
  `UNEXPECTED_RESPONSE` (not the API's JSON envelope, e.g. a proxy's HTML error page). Pages branch
  on `code`, never on `message`.
- **Friendly messages.** `describeError()` maps each code to text for users. The map is typed
  over every code, so adding a code to `@yoursarthi/contracts` breaks the build until the web app
  has a message for it. `fieldErrors()` turns a `VALIDATION_ERROR` into per-field messages for
  forms.

## The admin users page

- **State in the URL.** Page and role filter are query parameters (`/admin/users?role=FACULTY&page=2`),
  so reloads, bookmarks and the Back button work. Changing the filter returns to page 1.
- **Clean queries.** The server rejects unknown or out-of-range parameters, so values edited by
  hand (`?page=abc`, `?role=WIZARD`) are normalised to defaults before the request is sent.
- **No stale results.** When the user changes page or filter quickly, responses for a page they
  have already left are ignored. The previous page stays on screen, dimmed, while the next loads.
- **Every state is handled:** first load, an empty filter ("No users found"), a page past the end
  ("This page is empty", with a link back), a 403 (the "no access" panel), and other errors (a
  message with **Try again**).

## Look and feel

The visual design is ported from an earlier prototype by the same author (`itm-lms`): an indigo
gradient accent, a white sidebar with a role label ("Administrator portal"), and a split-screen
sign-in page with a dark gradient hero. It is rebuilt as CSS custom properties (`tokens.css`) and
small components, not copied markup.

- **Nothing from a CDN.** Fonts and icons are bundled, so the app works offline and can run under
  a strict Content Security Policy.
- **The logo is a text monogram ("YS"),** because the Remix Icon licence does not allow its icons
  to be used as a logo.
- **Accessibility.**
  - Form fields have labels, and their errors are linked with `aria-describedby`.
  - Error banners use `role="alert"`.
  - The table has a caption and column headers.
  - Icons are `aria-hidden`.
- **Small screens.** Below 900 px the sign-in hero is hidden, the sidebar becomes a slide-in menu,
  and wide tables scroll inside their card instead of widening the page.

## Testing

```bash
npm test -w @yoursarthi/web        # or `npm test` from the root for every workspace
```

- **Unit tests** cover the API client (single-flight refresh, retry once, error mapping, the token
  never reaching Web Storage), `ApiError` and the UI kit.
- **App tests** (`App.test.tsx`) render the real route table and `AuthProvider` in StrictMode
  against a fake Identity Service (`test/fake-backend.ts`). msw intercepts `fetch` below the
  client, so the real client code runs. The fake mirrors the real endpoints, including the strict
  validation and ADMIN-only rule of `GET /users`. Tests act like a user: they find elements by role
  and label, type and click.
- **Mutation checks.** Each milestone's key rules were deliberately broken one at a time to make
  sure a test fails: the auth guard, role guard, return-to-page, stale-response guard, scheduled
  refresh, confirmation step, and others. All were caught.
- **Real-browser walkthroughs.** Headless Chrome, driven over the DevTools Protocol with a
  throwaway profile, against the real Identity Service and a test database. They checked:
  - the cookie flags, and that the cookie is invisible to page JavaScript
  - empty Web Storage
  - one refresh per reload
  - the cross-tab lock
  - admin paging and filtering
  - demotion taking effect after a refresh
  - no console errors
  - desktop and phone screenshots

**Playwright is deliberately not used yet.** The msw app tests already cover the flows, and the
browser walkthroughs covered what jsdom cannot (cookies, Web Locks, layout). A Playwright suite
needs a running Identity Service and database, so it belongs with the CI pipeline in a later
phase, where those exist as containers. It is the right tool there for a small smoke test of the
deployed stack.

## Running it

```bash
npm run dev -w @yoursarthi/web     # http://localhost:5173, with the Identity Service on :4001
npm run build -w @yoursarthi/web   # static files in web/dist
```

Port 5173 is fixed (`strictPort`). Set `IDENTITY_SERVICE_URL` to proxy to a different address. To
see the admin pages, create an administrator with `bootstrap:admin` (see the README).

## Known limitations

- **Role changes apply at the next token refresh.** The server reads the role from the access token,
  which lives 15 minutes by default (`JWT_ACCESS_TOKEN_TTL`). After an admin is demoted, the server keeps accepting their current
  token until it expires; the next refresh (or a reload) issues a token with the new role. This is
  the usual trade-off of stateless tokens (ADR 0001).
- **No account administration yet.** The users page lists accounts; changing roles or disabling
  accounts needs Identity Service endpoints that a later phase adds.
- **No production CSP or security headers for the static files yet.** Those belong to the
  container and ingress setup in a later phase.
