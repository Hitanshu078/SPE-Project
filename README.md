# YourSarthi

YourSarthi is a cloud-native Learning Management System with AI-assisted evaluation of answer
sheets, built as a set of microservices. It is the CSE 816 (Software Production Engineering)
capstone project.

> **Status: Phase 1 complete.** The **Identity Service** is implemented, tested and documented:
> accounts, Argon2id passwords, RS256 access tokens, rotated refresh-token sessions with reuse
> detection, role-based access control and a JWKS endpoint that lets future services verify tokens
> locally. A **React web app** covers it end to end: sign-in, registration, profile, sign out
> everywhere, and an administrator's user list. Later phases add the Academic, Assessment and
> Evaluation services, the evaluation worker, their pages, and the container, Kubernetes, CI/CD and
> observability stack.

- [Technology stack](#technology-stack)
- [Repository layout](#repository-layout)
- [Prerequisites](#prerequisites)
- [Local setup](#local-setup)
- [Development commands](#development-commands)
- [Testing](#testing)
- [Database migrations](#database-migrations)
- [Creating the first administrator](#creating-the-first-administrator-development-only)
- [API summary](#api-summary)
- [Try it with curl](#try-it-with-curl)
- [Documentation](#documentation)

## Technology stack

| Area       | Choice                                                                          |
| ---------- | ------------------------------------------------------------------------------- |
| Runtime    | Node.js 22, TypeScript 6 (strict, ESM), Express 5                               |
| Database   | PostgreSQL (one database per service), `pg`, node-pg-migrate (SQL migrations)   |
| Security   | `jose` (RS256 JWT, JWKS), Argon2id (`argon2`), helmet, CORS, express-rate-limit |
| Validation | Zod 4 (request bodies, queries and environment configuration)                   |
| Logging    | pino / pino-http (structured JSON, request ids, redaction)                      |
| Web        | React 19, Vite 8, React Router 7, msw + Testing Library for tests               |
| Quality    | Vitest, Supertest, ESLint (type-aware), Prettier, npm workspaces                |

## Repository layout

```
services/
  identity-service/     authentication, users, roles, JWT issuance, sessions, JWKS
    src/                config, keys, db, repositories, services, controllers, routes, middleware
    migrations/         versioned SQL migrations
    scripts/            dev tooling: keys:generate, bootstrap:admin
    tests/              unit/ and integration/ (Vitest + Supertest)
packages/
  contracts/            shared API types: envelope, error codes, roles, token claims
  common/               shared runtime: access-token verifier, authenticate, authorizeRoles, AppError
web/                    React single-page app (Vite, TypeScript); calls the API via relative /api
  src/api/              typed API client: in-memory access token, refresh, errors
  src/auth/             session state (AuthProvider) and route guards
  src/pages/            login, register, profile, admin users, error pages
  src/components/ui/    design kit: Button, TextField, Card, Badge, Banner, Spinner
  src/styles/           design tokens and component styles
scripts/                repo tooling: check-engines (Node version compatibility of dependencies)
docs/
  architecture/         identity-service.md and web-app.md: design, flows, security, operations
  api/                  identity-api.md: endpoint reference and client guide
  decisions/            architecture decision records (ADRs)
```

Each service is independently buildable and runnable. Shared packages contain only code that more
than one service needs. In development they resolve to their TypeScript source, so no build step
is needed; production builds use their compiled `dist/`.

## Prerequisites

- **Node.js ≥ 22.12** and **npm ≥ 10**
- **PostgreSQL ≥ 16**, running locally (developed against PostgreSQL 18)
- Git

## Local setup

**1. Install dependencies** (all workspaces):

```bash
npm install
```

**2. Create the database role and databases.** As a PostgreSQL superuser
(`psql -U postgres -h localhost`):

```sql
CREATE ROLE yoursarthi_identity WITH LOGIN PASSWORD 'choose-a-strong-password';
CREATE DATABASE identity_db      OWNER yoursarthi_identity;
CREATE DATABASE identity_test_db OWNER yoursarthi_identity;
```

**3. Configure the environment:**

```bash
cd services/identity-service
cp .env.example .env
```

Edit `.env` and set `DATABASE_URL` and `TEST_DATABASE_URL` to your password. Percent-encode
special characters in it (`@` becomes `%40`, `#` becomes `%23`). For local HTTP development, keep
`REFRESH_COOKIE_SECURE=false`. Every variable is documented in `.env.example` and in the
[configuration reference](docs/architecture/identity-service.md#configuration). The service
validates its configuration at startup and exits with a clear message if anything is missing or
invalid. `.env` is gitignored; never commit it.

**4. Generate the token-signing keys** (into `.keys/`, gitignored):

```bash
npm run keys:generate
```

**5. Apply the migrations and start the service:**

```bash
npm run db:migrate
npm run dev                 # http://localhost:4001, restarts on file changes
curl http://localhost:4001/health/ready
```

**6. Start the web app** (in a second terminal, from the repository root):

```bash
npm run dev -w @yoursarthi/web   # http://localhost:5173
```

The Vite dev server forwards `/api/*` to the Identity Service, so the browser talks to one origin
(no CORS, and the refresh cookie works as it will in production). Point it elsewhere with
`IDENTITY_SERVICE_URL=http://host:port`. Port 5173 is required (`strictPort`); if another app is
using it, Vite stops with "Port 5173 is in use" instead of silently picking another port.

Sign in, register, view your profile and sign out (here or on all devices); the session survives
page reloads. Administrators also get **Administration → Users** (`/admin/users`): every account
with role and status, paginated and filterable by role. Create an admin first with
`bootstrap:admin` (see below) to see the admin portal. Details:
[web app architecture](docs/architecture/web-app.md).

## Development commands

From the repository root:

| Command                 | What it does                                                  |
| ----------------------- | ------------------------------------------------------------- |
| `npm run check`         | engines + format + lint + typecheck + tests + build (CI gate) |
| `npm test`              | run every workspace's tests                                   |
| `npm run lint`          | ESLint (strict, type-aware); `lint:fix` to auto-fix           |
| `npm run typecheck`     | `tsc --noEmit` in every workspace                             |
| `npm run format`        | apply Prettier; `format:check` to verify                      |
| `npm run build`         | compile every workspace to `dist/`, in dependency order       |
| `npm run check:engines` | fail if a dependency does not support this Node version       |

From `services/identity-service`:

| Command                   | What it does                                             |
| ------------------------- | -------------------------------------------------------- |
| `npm run dev`             | run from TypeScript with reload (reads `.env`)           |
| `npm run build`           | compile to `dist/`                                       |
| `npm start`               | run the compiled service (`node dist/server.js`)         |
| `npm run keys:generate`   | generate the RSA signing key pair (refuses to overwrite) |
| `npm run bootstrap:admin` | create the first administrator (development only)        |

## Testing

Integration tests need the **test database** from step 2 (`TEST_DATABASE_URL` in `.env`). Its
name must end in `_test` or `_test_db`; the test helpers refuse any other database, because they
truncate tables. Before the integration suite runs, every migration is reverted and re-applied,
so broken down-migrations are caught too.

```bash
npm test                                     # everything (from the root)
cd services/identity-service
npm run test:unit                            # no database needed
npm run test:integration                     # needs TEST_DATABASE_URL
npm run test:watch
```

The suite covers password hashing, token signing and verification (including forged, expired,
`alg: none`, HS256 key-confusion, wrong issuer/audience/`kid`/`typ` tokens), RBAC, validation,
registration, login, refresh rotation and replay detection (including a deterministic row-lock
test), logout, logout-all, the JWKS contract across processes, health probes, security headers,
CORS and rate limiting.

The web app's tests (`npm test -w @yoursarthi/web`, no database needed) render the real pages
against a fake Identity Service at the network level: sign-in, registration, session restore and
refresh, sign-out notices, route guards and the admin users page. See
[Testing](docs/architecture/web-app.md#testing) in the web app architecture.

## Database migrations

Versioned plain-SQL files in `services/identity-service/migrations/`, applied with
node-pg-migrate. There is no automatic schema synchronisation. Run from
`services/identity-service`:

| Command                                 | What it does                                  |
| --------------------------------------- | --------------------------------------------- |
| `npm run db:migrate`                    | apply all pending migrations (`DATABASE_URL`) |
| `npm run db:rollback [-- <n>\|all]`     | revert the last migration (or n / all)        |
| `npm run db:migrate:test`               | migrate `TEST_DATABASE_URL`                   |
| `npm run db:create-migration -- <name>` | create a new timestamped `.sql` migration     |

In a container, run `node dist/db/migrate-cli.js up` (no dev tooling needed).

## Creating the first administrator (development only)

Public registration always creates a `STUDENT`. To create the first `ADMIN`, run the bootstrap
script from `services/identity-service`. The password is read from an environment variable, not
an argument, so it does not end up in shell history or the process list.

```bash
# bash / Git Bash
read -rs BOOTSTRAP_ADMIN_PASSWORD && export BOOTSTRAP_ADMIN_PASSWORD
npm run bootstrap:admin -- --email admin@example.com --name "Admin"
unset BOOTSTRAP_ADMIN_PASSWORD
```

```powershell
# PowerShell (Windows PowerShell 5.1 and PowerShell 7)
$secure = Read-Host -AsSecureString 'Admin password'
$env:BOOTSTRAP_ADMIN_PASSWORD = [System.Net.NetworkCredential]::new('', $secure).Password
npm run bootstrap:admin -- --email admin@example.com --name "Admin"
Remove-Item Env:BOOTSTRAP_ADMIN_PASSWORD
```

It refuses to run when `NODE_ENV=production` or when any admin already exists, never promotes an
existing account, and is not part of the production build.

## API summary

Full details, request and response examples and error codes are in the
[API reference](docs/api/identity-api.md).

| Method & path                  | Auth                           | Purpose                                                       |
| ------------------------------ | ------------------------------ | ------------------------------------------------------------- |
| `POST /api/v1/auth/register`   | none                           | create a STUDENT account                                      |
| `POST /api/v1/auth/login`      | none                           | access token in the body; refresh token as an HttpOnly cookie |
| `POST /api/v1/auth/refresh`    | refresh cookie                 | rotate the refresh token, get a new access token              |
| `POST /api/v1/auth/logout`     | refresh cookie                 | end this session                                              |
| `POST /api/v1/auth/logout-all` | Bearer token                   | end every session of the caller                               |
| `GET /api/v1/users/me`         | Bearer token                   | the caller's own profile                                      |
| `GET /api/v1/users`            | Bearer token, ADMIN            | paginated user list (`page`, `pageSize`, `role`)              |
| `GET /api/v1/rbac-demo/staff`  | Bearer token, ADMIN or FACULTY | RBAC demonstration route                                      |
| `GET /.well-known/jwks.json`   | none                           | public signing keys for other services                        |
| `GET /health/live`             | none                           | liveness (process is up)                                      |
| `GET /health/ready`            | none                           | readiness (PostgreSQL reachable, not shutting down)           |

Responses use one envelope: `{ "success": true, "data": …, "message": … }` or
`{ "success": false, "error": { "code": …, "message": … } }`. `refresh` and `logout` require
`Content-Type: application/json`.

## Try it with curl

With the service running (`npm run dev`) and `REFRESH_COOKIE_SECURE=false` in `.env`:

```bash
API=http://localhost:4001/api/v1
JSON='Content-Type: application/json'

curl -s -X POST $API/auth/register -H "$JSON" \
  -d '{"name":"Asha Rao","email":"asha@example.com","password":"a-long-passphrase"}'

# Log in; the refresh cookie goes into cookies.txt, the access token into $TOKEN
TOKEN=$(curl -s -c cookies.txt -X POST $API/auth/login -H "$JSON" \
  -d '{"email":"asha@example.com","password":"a-long-passphrase"}' \
  | node -e "process.stdout.write(JSON.parse(require('fs').readFileSync(0,'utf8')).data.accessToken)")

curl -s $API/users/me -H "Authorization: Bearer $TOKEN"            # 200: your profile
curl -s $API/users -H "Authorization: Bearer $TOKEN"               # 403: students are not admins
curl -s -b cookies.txt -c cookies.txt -X POST $API/auth/refresh -H "$JSON" -d '{}'  # rotate
curl -s -b cookies.txt -X POST $API/auth/logout -H "$JSON" -d '{}'                   # end session
```

## Documentation

- [Identity Service architecture](docs/architecture/identity-service.md): components, login /
  refresh / verification flows, database design, security considerations, configuration,
  operations (key rotation, deployment notes) and how new services integrate.
- [Identity API reference](docs/api/identity-api.md): every endpoint, error codes, and the client
  integration guide for the frontend.
- [Web app architecture](docs/architecture/web-app.md): routes and guards, session handling,
  the API client, the admin users page, styling and testing.
- [Architecture decision records](docs/decisions/README.md): RS256, refresh-token rotation,
  database per service, authentication/authorization middleware, browser session handling.
- `docs/BLUEPRINT.md`: the overall project plan for all phases.
