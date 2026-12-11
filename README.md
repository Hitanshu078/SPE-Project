# YourSarthi

YourSarthi is a cloud-native Learning Management System with AI-assisted evaluation of answer
sheets, built as a set of microservices. It is the CSE 816 (Software Production Engineering)
capstone project.

> **Status: Phase 2.** Three services are implemented and tested:
>
> - **Identity Service**: accounts, Argon2id passwords, RS256 access tokens, rotated refresh
>   tokens with reuse detection, RBAC and a JWKS endpoint other services verify tokens with.
> - **Assessment Service**: question bank (Bloom level, difficulty, CO, model answer, rubric),
>   question papers, and a four-eyes moderation workflow that freezes approved papers into
>   immutable snapshots.
> - **Evaluation Service**: AI grading of scanned answer sheets with Google **Gemini** (free
>   tier) or a deterministic mock, through a RabbitMQ work queue with delayed retries, a
>   dead-letter queue and a transactional outbox; a separately scaled worker (KEDA-ready);
>   strict validation of AI output; faculty review, override and approval; live progress over
>   Socket.io.
>
> The **React web app** covers sign-in, profile, user administration, the question bank, the
> paper builder, moderation, and AI evaluation (batches, uploads, live progress, side-by-side
> review of each sheet with editable marks, approval).
>
> **CI/CD and Kubernetes:** GitHub Actions tests, scans, builds, signs and publishes what changed;
> Argo CD deploys it to a local Minikube cluster from Git (Helm charts, KEDA, Traefik). See
> [CI/CD and deployment](docs/ci-cd.md). Prometheus and Grafana
> monitor it ([Monitoring](docs/ci-cd.md#monitoring)). Still to come: the Academic and Results
> services.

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
- [CI/CD and Kubernetes](#cicd-and-kubernetes)
- [Documentation](#documentation)

## Technology stack

| Area       | Choice                                                                             |
| ---------- | ---------------------------------------------------------------------------------- |
| Runtime    | Node.js 22, TypeScript 6 (strict, ESM), Express 5                                  |
| Database   | PostgreSQL (one database per service), `pg`, node-pg-migrate (SQL migrations)      |
| Security   | `jose` (RS256 JWT, JWKS), Argon2id (`argon2`), helmet, CORS, express-rate-limit    |
| Validation | Zod 4 (request bodies, queries and environment configuration)                      |
| Logging    | pino / pino-http (structured JSON, request ids, redaction)                         |
| Messaging  | RabbitMQ (`amqplib` + `amqp-connection-manager`): quorum queue, retry, DLQ, outbox |
| Storage    | S3 API (`@aws-sdk/client-s3`) against MinIO, SeaweedFS or Garage                   |
| AI         | Google Gemini (`@google/genai`, `gemini-2.5-flash`, free tier) or a mock provider  |
| Realtime   | Socket.io (evaluation progress)                                                    |
| Metrics    | `prom-client` (`/metrics` on every service and on the worker)                      |
| Web        | React 19, Vite 8, React Router 7, msw + Testing Library for tests                  |
| Quality    | Vitest, Supertest, ESLint (type-aware), Prettier, npm workspaces                   |

## Repository layout

```
services/
  identity-service/     authentication, users, roles, JWT issuance, sessions, JWKS
    src/                config, keys, db, repositories, services, controllers, routes, middleware
    migrations/         versioned SQL migrations
    scripts/            dev tooling: keys:generate, bootstrap:admin
    tests/              unit/ and integration/ (Vitest + Supertest)
  assessment-service/   question bank, papers, moderation workflow, approved-paper snapshots
  evaluation-service/   AI answer-sheet evaluation: API (src/server.ts) + queue worker (src/worker.ts)
    src/llm/            Gemini and mock providers, grading prompt, free-tier rate limiter
    src/domain/         AI-output validation, upload rules
    src/queue/          RabbitMQ topology, broker connection, transactional outbox
packages/
  contracts/            shared API types: envelope, error codes, roles, tokens, assessment, evaluation
  common/               shared runtime: token verification, auth middleware, errors, validation,
                        logging, health probes, metrics, PostgreSQL and migration helpers
services/Dockerfile     one multi-stage image recipe for every backend service (--build-arg SERVICE=...)
web/Dockerfile          the web app image (Vite build served by unprivileged nginx; web/nginx/)
infra/docker/           docker-compose support files (PostgreSQL init script, RabbitMQ plugins,
                        the nginx proxy that stands in for the ingress in Compose)
web/                    React single-page app (Vite, TypeScript); calls the API via relative /api
  src/pages/assessment/ question bank, paper builder, moderation inbox
  src/api/              typed API client: in-memory access token, refresh, errors
  src/auth/             session state (AuthProvider) and route guards
  src/pages/            login, register, profile, admin users, error pages
  src/components/ui/    design kit: Button, TextField, Card, Badge, Banner, Spinner
  src/styles/           design tokens and component styles
scripts/                repo tooling: check-engines (Node version compatibility of dependencies),
                        burst.mjs (mock answer-sheet load generator for the autoscaling demo),
                        bootstrap.sh (local Kubernetes cluster + Argo CD)
.github/workflows/      CI/CD: ci.yml (gates, build, publish, promote), release.yml, rollback.yml
deploy/
  charts/               Helm: generic microservice chart, yoursarthi umbrella, platform (data services)
  envs/local/           values for the Minikube cluster; image-tags.yaml is written by CI only
  argocd/               Argo CD settings and the app of apps (GitOps)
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
- For the Evaluation Service: **RabbitMQ** and an **S3-compatible object store**. The easiest
  way is Docker: `docker compose up -d` starts PostgreSQL (port 5433), RabbitMQ (5672, UI on 15672) and MinIO (9000, console on 9001). See
  [Running the Assessment and Evaluation services](#running-the-assessment-and-evaluation-services).
- Optional: a free **Gemini API key** from <https://aistudio.google.com/apikey> for real AI
  grading. The mock provider needs none.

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

## Running the Assessment and Evaluation services

**1. Infrastructure.** With Docker installed, from the repository root:

```bash
cp .env.compose.example .env      # choose passwords
docker compose up -d              # PostgreSQL :5433, RabbitMQ :5672/:15672, MinIO :9000/:9001
docker compose ps                 # wait until all three are healthy
```

On first start, the PostgreSQL container creates one role plus a development and a test
database per service (`infra/docker/postgres-init`). Without Docker, create them by hand as in
step 2 of the local setup (`yoursarthi_assessment` owns `assessment_db` and
`assessment_test_db`; `yoursarthi_evaluation` owns `evaluation_db` and `evaluation_test_db`) and
point the Evaluation Service at your own RabbitMQ and S3 store.

**2. Assessment Service** (port 4002):

```bash
cd services/assessment-service
cp .env.example .env              # database password (and port 5433 when using compose)
npm run db:migrate
npm run dev
```

**3. Evaluation Service** (API on 4003, worker health and metrics on 4013), in two terminals:

```bash
cd services/evaluation-service
cp .env.example .env              # database, AMQP_URL and S3_* values (see the root .env)
npm run db:migrate
npm run dev                       # the API: batches, uploads, review, Socket.io
npm run dev:worker                # the worker: grades one sheet at a time from the queue
```

`LLM_PROVIDER=mock` (the default) grades deterministically with a 4-8 s delay. For real grading
set `LLM_PROVIDER=gemini` and `GEMINI_API_KEY` in the worker's `.env`, and keep
`GEMINI_MAX_RPM` times the number of workers under your model's free-tier limit. More workers
process a batch faster; on Kubernetes, KEDA adds and removes them from the queue depth.

The web dev server routes `/api/v1/assessment` to port 4002, `/api/v1/evaluations` and
`/socket.io` to 4003, and everything else to the Identity Service. Sign in as FACULTY or ADMIN
to see **Assessment → Question bank / Question papers / Moderation** and **Evaluation → AI
evaluation**: create a batch for an approved paper, drop in the scanned sheets (named
`<rollNo>.pdf`), press **Start evaluation**, watch the statuses change live, then open each
sheet to compare the scan with the AI's marks, adjust them and approve. For a FACULTY account in
development, register one and run `UPDATE users SET role = 'FACULTY' WHERE email = '...'` in
`identity_db`. Moderation needs a second staff account: nobody approves their own paper.

## Running the containers

Every service ships as a container image. These are the same images CI builds and Kubernetes
runs. The build context is always the repository root.

| Image                | Dockerfile                                           | Runs as                                                   | Port                       |
| -------------------- | ---------------------------------------------------- | --------------------------------------------------------- | -------------------------- |
| `identity-service`   | `services/Dockerfile` (`SERVICE=identity-service`)   | `node dist/server.js`                                     | 4001                       |
| `assessment-service` | `services/Dockerfile` (`SERVICE=assessment-service`) | `node dist/server.js`                                     | 4002                       |
| `evaluation-service` | `services/Dockerfile` (`SERVICE=evaluation-service`) | API: `node dist/server.js`; worker: `node dist/worker.js` | 4003 (worker health: 4013) |
| `web`                | `web/Dockerfile`                                     | nginx (static files)                                      | 8080                       |

- **Multi-stage:** TypeScript is compiled in a build stage; the final image holds only the compiled
  JavaScript, production dependencies and SQL migrations (no compiler, test tools or sources).
- **Non-root:** the services run as UID 1000 and nginx as UID 101. Code files are owned by root,
  so the process can't modify them.
- **One backend Dockerfile** for all three services (`--build-arg SERVICE=...`), so they're built
  identically. The evaluation image runs as both the API and the KEDA-scaled worker.
- **Signals:** `tini` is PID 1 and forwards `SIGTERM`, so each service shuts down gracefully
  (the worker finishes its current sheet first).
- **Migrations:** `node dist/db/migrate-cli.js up` in the same image (a Kubernetes
  initContainer; Compose runs it just before the API starts).
- The root `.dockerignore` is an allow-list, so `.env` files, `.keys/`, `node_modules` and documents
  never reach an image.

**Build one image by hand:**

```bash
docker build -f services/Dockerfile --build-arg SERVICE=identity-service --build-arg PORT=4001 -t yoursarthi/identity-service .
docker build -f web/Dockerfile -t yoursarthi/web .
docker images "yoursarthi/*"     # image sizes
```

**Run the whole stack in containers** with Docker Compose (profile `apps`):

```bash
cp .env.compose.example .env                                 # once; edit the passwords
npm run keys:generate -w @yoursarthi/identity-service        # once; JWT keys in services/identity-service/.keys
docker compose --profile apps up -d --build
docker compose --profile apps ps                             # wait until every service is "healthy"
```

Then open <http://localhost:8080>. nginx serves the app and forwards `/api` and `/socket.io` to the
services, the same routing the Kubernetes ingress will do. More workers:
`docker compose --profile apps up -d --scale evaluation-worker=3`. To create the first
administrator, run `bootstrap:admin` from the host as described below, with `DATABASE_URL`
pointing at `localhost:5433`. Use only letters and digits in the database passwords in `.env`,
because they're inserted into connection URLs unencoded.

## Demo data (seed script)

With the containers running (`docker compose --profile apps up -d`), one command fills the app
with everything a demo needs:

```bash
npm run seed:demo            # optional: DEMO_PASSWORD='...' (default "yoursarthi-demo")
```

- **Accounts** (all with the demo password): `admin@yoursarthi.test` (ADMIN),
  `priya.sharma@yoursarthi.test` and `arjun.mehta@yoursarthi.test` (FACULTY), and four students
  (`ananya.rao`, `rohan.gupta`, `kavya.nair`, `vikram.singh` `@yoursarthi.test`). No API sets
  roles, so these are written to the Identity database like `bootstrap:admin` does (development
  only).
- **Question bank** for CS816 with COs, Bloom levels, difficulty, model answers and rubrics.
- **Papers in every moderation state**: an approved mid-semester paper; an end-semester paper
  waiting for Arjun's review; a quiz waiting for Priya's review; a quiz with changes requested;
  a draft.
- **AI evaluation**: "Mid-Sem – Section A" graded by the AI, with five sheets approved, one
  faculty override and one illegible sheet in NEEDS_REVIEW; "Mid-Sem – Section B" uploaded but
  not started, so the demo can press **Start** and watch RabbitMQ and the live progress.

It is safe to rerun (only missing steps are done). `--no-grade` skips grading Section A,
`--base-url` points it at another deployment, and `--help` lists the options. To start from
scratch, run `docker compose --profile apps down -v`, bring the stack up again and reseed.

## Load testing with mock answer sheets (burst script)

`scripts/burst.mjs` drives the autoscaling demo. It uses the public API (the same calls the web app
makes) to:

1. log in;
2. create a batch for an approved paper;
3. wait for the AI rubric;
4. generate N mock answer-sheet PDFs in memory (`MOCK0001.pdf` … named by roll number);
5. upload them in chunks;
6. start the batch.

It has no dependencies and needs no build.

```bash
# bash / Git Bash: a FACULTY or ADMIN account (environment variables, never arguments)
export BURST_EMAIL=faculty@example.com BURST_PASSWORD='...'
npm run burst -- --sheets 300 --poison 2 --illegible 5 --watch
```

```powershell
$env:BURST_EMAIL = 'faculty@example.com'; $env:BURST_PASSWORD = '...'
npm run burst -- --sheets 300 --poison 2 --illegible 5 --watch
```

- `--poison N`: N sheets contain `MOCK:TRANSIENT`, so the mock AI always fails them. They go
  through retries, then the dead-letter queue, and end up `FAILED`.
- `--illegible N`: N sheets are flagged illegible and end up `NEEDS_REVIEW`.
- `--watch`: prints queue and progress counts every 5 seconds, then the total time, the time to
  the first result and the throughput in sheets per minute. These are the numbers for the report.
- `--base-url`: defaults to `http://localhost:8080` (Compose); on Minikube use the ingress host.
- `--paper <id>`: picks the paper; by default it uses the newest approved paper that has
  questions.
- `--upload-only`: fills the batch but leaves the start button to the UI.
- `--out <dir>`: only writes the PDFs to a folder, with no API calls, so you can drag them into
  the UI.
- `npm run burst -- --help` lists every option.

The sheets are meant for `LLM_PROVIDER=mock`, which ignores their content apart from the markers
above. For a real Gemini demo, use photographed handwritten answers to one of your own papers.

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

The Assessment and Evaluation services follow the same pattern: `npm run test:unit` needs
nothing, `npm run test:integration` needs the service's `TEST_DATABASE_URL`. The evaluation
integration tests replace RabbitMQ and object storage with in-memory fakes and use the mock
LLM, so they need only PostgreSQL. They cover the outbox during a broker outage, idempotent
redelivery, crash recovery, delayed retries up to the dead-letter queue, AI-output repair,
review, approval and the published events.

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

The Assessment Service (`/api/v1/assessment/*`) and the Evaluation Service
(`/api/v1/evaluations/*`), both staff only, are documented in the
[Assessment API](docs/api/assessment-api.md) and [Evaluation API](docs/api/evaluation-api.md)
references. Every service also serves `/health/live`, `/health/ready` and `/metrics`.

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

## CI/CD and Kubernetes

Every pull request runs the full gate: formatting, lint, typecheck, unit and integration tests,
SonarCloud, Trivy scans of the dependencies, each image and the Kubernetes manifests, plus Helm
lint and schema validation. A merge to `main` also pushes the changed images to GHCR (signed with
Cosign, with an SBOM) and commits their tags to `deploy/envs/local/image-tags.yaml`. Argo CD,
running in the cluster, applies that commit, so the change goes live with no manual step.

```bash
cp .env.compose.example .env      # once
scripts/bootstrap.sh              # Minikube + Secrets + Argo CD; the rest comes from Git
```

Setup, the one-time GitHub settings, rollback, releases and troubleshooting:
[docs/ci-cd.md](docs/ci-cd.md).

## Documentation

- [Identity Service architecture](docs/architecture/identity-service.md): components, login /
  refresh / verification flows, database design, security considerations, configuration,
  operations (key rotation, deployment notes) and how new services integrate.
- [Identity API reference](docs/api/identity-api.md): every endpoint, error codes, and the client
  integration guide for the frontend.
- [Web app architecture](docs/architecture/web-app.md): routes and guards, session handling,
  the API client, the admin users page, styling and testing.
- [Assessment Service architecture](docs/architecture/assessment-service.md) and
  [API](docs/api/assessment-api.md): data model, moderation state machine, snapshots.
- [Evaluation Service architecture](docs/architecture/evaluation-service.md) and
  [API](docs/api/evaluation-api.md): queue topology, worker, failure handling, Gemini and the
  mock provider, AI-output validation, free-tier capacity planning, metrics.
- [Architecture decision records](docs/decisions/README.md): RS256, refresh-token rotation,
  database per service, authentication/authorization middleware, browser session handling,
  transactional outbox, LLM provider and output validation, four-eyes moderation.
- [CI/CD and deployment](docs/ci-cd.md): pipeline stages and gates, GitHub setup, the local
  cluster, deploy / rollback / release, measured numbers.
- `docs/BLUEPRINT.md`: the overall project plan for all phases.
