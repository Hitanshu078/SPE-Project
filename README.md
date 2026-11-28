# YourSarthi

Cloud-native Learning Management System with AI-assisted answer-sheet evaluation.
CSE 816 (Software Production Engineering) capstone.

> **Status:** Phase 1, Milestone M6 (RBAC). The Identity Service supports registration, login,
> refresh-token rotation with reuse detection, logout, logout-all, role-based access control and
> profile endpoints, and publishes its JWKS. Full documentation arrives in M7.

## Repository layout

```
services/identity-service/   Authentication, users, roles, RS256 JWT + JWKS (in progress)
packages/contracts/          Shared API types: response envelope, error codes, roles, token claims
packages/common/             Shared runtime code: access-token verification via JWKS
docs/                        Architecture notes, API reference, ADRs
```

## Prerequisites

- Node.js >= 22.12 and npm >= 10
- PostgreSQL 16+

## Database setup (once)

Each service owns its own database. Create the Identity Service role and databases as a
PostgreSQL superuser (`psql -U postgres -h localhost`):

```sql
CREATE ROLE yoursarthi_identity WITH LOGIN PASSWORD 'choose-a-strong-password';
CREATE DATABASE identity_db      OWNER yoursarthi_identity;
CREATE DATABASE identity_test_db OWNER yoursarthi_identity;
```

Then set `DATABASE_URL` and `TEST_DATABASE_URL` in `services/identity-service/.env`.
Percent-encode special characters in the password (`@` becomes `%40`).

## Quick start

```bash
npm install                                   # installs all workspaces
cp services/identity-service/.env.example services/identity-service/.env   # then edit it
npm run keys:generate -w @yoursarthi/identity-service   # RSA signing keys into .keys/ (gitignored)
npm run db:migrate -w @yoursarthi/identity-service
npm run dev -w @yoursarthi/identity-service   # http://localhost:4001/health/ready
```

## Creating the first administrator (development only)

Public registration (`POST /api/v1/auth/register`) always creates a `STUDENT`. To create the
first `ADMIN`, run the bootstrap script from `services/identity-service`. The password is read
from an environment variable, not an argument, so it does not end up in shell history or the
process list.

```bash
# bash / Git Bash
read -rs BOOTSTRAP_ADMIN_PASSWORD && export BOOTSTRAP_ADMIN_PASSWORD
npm run bootstrap:admin -- --email admin@example.com --name "Admin"
unset BOOTSTRAP_ADMIN_PASSWORD
```

```powershell
# PowerShell
$env:BOOTSTRAP_ADMIN_PASSWORD = Read-Host -MaskInput 'Admin password'
npm run bootstrap:admin -- --email admin@example.com --name "Admin"
Remove-Item Env:BOOTSTRAP_ADMIN_PASSWORD
```

It refuses to run when `NODE_ENV=production` or when any admin already exists, and never
promotes an existing account. It is not part of the production build.

## Endpoints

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

`refresh` and `logout` require `Content-Type: application/json`. The refresh cookie is `Secure` by
default; set `REFRESH_COOKIE_SECURE=false` only for local HTTP development, otherwise browsers and
curl will not send it over `http://`. A full API reference arrives in M7.

## Migrations (`services/identity-service`)

Versioned plain-SQL files in `migrations/`, applied with node-pg-migrate. There is no automatic
schema synchronisation.

| Command                                 | What it does                                  |
| --------------------------------------- | --------------------------------------------- |
| `npm run db:migrate`                    | apply all pending migrations (`DATABASE_URL`) |
| `npm run db:rollback [-- <n>\|all]`     | revert the last migration (or n / all)        |
| `npm run db:migrate:test`               | migrate `TEST_DATABASE_URL`                   |
| `npm run db:create-migration -- <name>` | create a new timestamped `.sql` migration     |

The integration test suite reverts and re-applies every migration on each run, so broken down
migrations are caught immediately.

## Commands (from the repo root)

| Command             | What it does                                                  |
| ------------------- | ------------------------------------------------------------- |
| `npm run check`     | format check + lint + typecheck + tests + build (the CI gate) |
| `npm test`          | run every workspace's tests                                   |
| `npm run lint`      | ESLint (type-aware, strict)                                   |
| `npm run typecheck` | `tsc --noEmit` in every workspace                             |
| `npm run format`    | apply Prettier                                                |
| `npm run build`     | compile every workspace to `dist/`                            |
