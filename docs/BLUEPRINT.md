# YourSarthi — SPE Capstone Engineering Blueprint

> CSE 816 Software Production Engineering · Capstone (25 marks) · Team of two
> Written 19-Nov-2026 · Final demo window 07–12-Dec-2026 · **18 calendar days remain**

**Sources this plan is based on**

1. `SPE_Capstone_Project.docx`, the official problem statement. Where the two disagree, this one wins.
2. The existing EduCore AI / YourSarthi prototype (`Music/SDE/Lms-Demo/Lms-demo`): a React + Express monolith of about 8k lines, with `CLAUDE.md`, `EduCore_AI_Product_Profile.txt`, `DATABASE_DESIGN.txt` and `PROJECT_REPORT.txt`.

Nothing in this document is built yet. Every "we will" is a plan, not a claim.

---

## Table of contents

1. [Executive summary](#1-executive-summary)
2. [Project scope and differentiation](#2-project-scope-and-differentiation)
3. [Recommended architecture](#3-recommended-architecture)
4. [Microservices breakdown](#4-microservices-breakdown)
5. [Technology stack and rationale](#5-technology-stack-and-rationale)
6. [Application and DevOps diagrams](#6-application-and-devops-diagrams)
7. [Detailed CI/CD pipeline](#7-detailed-cicd-pipeline)
8. [Kubernetes and infrastructure design](#8-kubernetes-and-infrastructure-design)
9. [Cutting-edge extension implementation](#9-cutting-edge-extension-implementation)
10. [Development roadmap with dates](#10-development-roadmap-with-dates)
11. [Two-person task allocation](#11-two-person-task-allocation)
12. [Repository structure](#12-repository-structure)
13. [Viva demonstration plan](#13-viva-demonstration-plan)
14. [Rubric-to-implementation mapping](#14-rubric-to-implementation-mapping)
15. [Resume positioning](#15-resume-positioning)
16. [Risks, trade-offs and final recommendations](#16-risks-trade-offs-and-final-recommendations)

---

## 1. Executive summary

**The rule that shapes everything else.** The problem statement says: *"We assess DevOps engineering, not application complexity. A simple app with a flawless, automated, observable pipeline scores far higher than an impressive app deployed by hand."* Twenty of the 25 marks are for pipeline, infrastructure, observability and the extension. Only the 3 design marks and part of the viva marks depend on the application. The plan below is built around that.

### Verdicts on your proposal

| Your proposal | Verdict | Why |
|---|---|---|
| 10 microservices | **Too many. Use 5 backend services, 1 worker and the frontend; 1 more service is stretch.** | Gateway, Notification, File and Analytics don't own data or behaviour that justifies a separate deployable. Each extra service costs a Dockerfile, chart values, CI filter, probes, dashboards and viva questions. |
| Phase order: app first, CI/CD in Phase 3 | **Reorder. Build the pipeline first as a "walking skeleton".** | The "pipeline working" milestone is **25-Nov, six days from now**. With the CI/CD from Phase 3, you would miss it. Get one trivial service to flow from git push to the cluster by 22-Nov, then add features into a pipeline that already works. |
| RabbitMQ + KEDA as the primary extension | **Keep it, but harden it.** | A bare `ScaledObject` is about 20 lines of YAML and an examiner can see that. It earns 4/4 with scale-to-zero, a dead-letter queue with retries, graceful shutdown, idempotent workers, replica limits set from the Gemini quota, and a Grafana panel showing queue depth against replica count. The domain also justifies it, which most teams can't say. |
| Second extension | **Cosign + Kyverno, timeboxed to 1.5 days (03–04 Dec).** | It is self-contained and makes a vivid demo (an unsigned image gets rejected). GitOps with Argo CD is already your deploy mechanism (see below), so you get it anyway. |
| GitHub Actions or Jenkins | **GitHub Actions for CI, Argo CD for CD.** | GitHub-hosted runners can't reach Minikube on your laptop. Argo CD runs inside the cluster and pulls from GitHub, so the reachability problem disappears. Jenkins would mean running and securing a CI server on the same laptop. |
| Helm, Terraform or Ansible | **Helm, with Argo CD app-of-apps. No Terraform. Ansible is optional, for laptop bootstrap only.** | Terraform's Kubernetes and Helm providers would duplicate what Argo CD already does. Ansible doesn't run natively on Windows (it needs WSL). |
| Kong / NGINX API Gateway | **Use an ingress controller (Traefik) as the edge. No separate gateway.** | Path routing, websockets, rate-limit middleware and metrics are enough. JWTs are verified inside each service with the RS256 public key. Kong would add a database or CRD surface and earn no marks. |
| Redis | **Leave it out of the MVP.** | Refresh tokens live in Postgres, and Socket.io fan-out goes over a RabbitMQ fanout exchange. Add Redis only if you build a cross-worker Gemini rate limiter. |
| Jaeger, Loki, OpenTelemetry, self-hosted SonarQube | **Stretch, or replace.** | Self-hosted SonarQube needs 2–3 GB of RAM on a laptop that already runs everything else. Use SonarCloud (free for public repos). Loki and OTel come only after the 02-Dec milestone is green. |
| RAG assistant | **Stretch (after 02-Dec).** | It's a good feature, but it adds nothing to any rubric line that the evaluation pipeline doesn't already cover. Use the `pgvector` Postgres image from day one so adding it later is cheap. |

### The "mock LLM" decision (important)

Gemini's free tier allows roughly 10–15 requests per minute for Flash models (check the current limits in AI Studio). Ten KEDA-scaled workers firing at once will mostly get HTTP 429. So the worker code goes through an `LlmProvider` interface with two implementations:

- `gemini`: real multimodal evaluation, used in the product and for the 2–3 sheet "real AI" demo.
- `mock`: deterministic marks with configurable latency (for example 4–8 s), used in CI tests and in the 200-sheet autoscaling demo.

This is standard practice and easy to defend in the viva: *"Scaling workers beyond the upstream quota does nothing, so `maxReplicaCount` comes from the quota. The scaling demo uses a latency-faithful stub so it measures our system, not Google's rate limiter."*

### Reusing your prototype honestly

The prototype already has real domain logic: evaluation prompts, the RAG pipeline (`services/ai/*`), grading (`services/results/grading.service.js`), CO/PO attainment (`services/obe/attainment.service.js`, 268 lines) and a 755-line schema. Its architecture is not reusable: header-based identity (`x-user-role` can be spoofed by any client), a JSON-file fallback store, no tests, and evaluation running inside the web process.

**Rule:** port the *logic* into new TypeScript services, with tests, through PRs authored by both members. Do not copy the old repo or its history. Say this openly in the report ("domain formulas and prompt designs were adapted from a prior personal prototype by one member; all services, pipeline and infrastructure are new"). The plagiarism policy concerns *other teams'* work, but undisclosed reuse looks bad at an individual viva.

---

## 2. Project scope and differentiation

### 2.1 Scope tiers

| Tier | Features | Deadline |
|---|---|---|
| **MVP (must ship, demo-critical)** | Login with RS256 JWT plus refresh tokens; four roles. Departments, programs, courses, Course Outcomes (COs), enrollment, faculty assignment. Question bank with Bloom level, difficulty and CO tags. Question-paper builder with a moderation workflow (draft → submitted → approved/rejected). **Bulk answer-sheet evaluation**: upload → queue → autoscaled workers → per-question marks and feedback → validation → faculty review/approve, with live progress. Results: approved marks, grade calculation, **CO attainment for one exam**. | 01-Dec |
| **Target (should ship)** | Configurable assessment weightages, PO attainment from the CO–PO matrix, results dashboard (per-CO bar chart, grade distribution). | 04-Dec |
| **Stretch (only if everything above is green)** | AI assistant (RAG over course PDFs with pgvector; summaries, quizzes, viva questions), PDF marksheet, Loki logs, OTel tracing, Argo Rollouts canary. | 05-Dec |
| **Out of scope (say so in the report)** | Email/notifications, syllabus engine, career counsellor, attendance, multi-tenant setup, SSO. | — |

### 2.2 Differentiation (the one paragraph examiners should remember)

Most capstone apps are CRUD plus a database, where autoscaling is staged with a CPU-burner. YourSarthi's core workload, **LLM evaluation of scanned answer sheets**, is genuinely asynchronous (5–30 s per sheet), bursty (a whole class is submitted at once after an exam), long-running, and limited by an external quota. That is exactly the kind of workload queue-based autoscaling exists for, so the KEDA extension follows from the domain rather than being bolted on. The second extension, supply-chain verification, protects a system that handles student assessment data. Both are motivated by the product.

---

## 3. Recommended architecture

### 3.1 Architecture decisions

| # | Decision | Choice | Rejected alternative and why |
|---|---|---|---|
| D1 | Repo layout | **Monorepo** (npm workspaces) | Polyrepo: 7 repos × CI × branch rules for 2 people. Shared `common` library versioning would be painful. Argo CD would need 7 sources. |
| D2 | Service granularity | 5 services + 1 worker + web | 10 services (see §4.1) |
| D3 | Edge | Traefik ingress controller, path-based routing | Kong (extra control plane). ingress-nginx: the Kubernetes project announced its retirement in Nov 2025 (best-effort maintenance ended Mar 2026), so check its status before choosing it. Its 1 MB default body limit also breaks uploads unless annotated. |
| D4 | AuthN/Z | Identity service signs **RS256** JWTs and publishes JWKS. Every service verifies locally with the public key (`jose`) and enforces roles itself. | HS256 shared secret (every service could forge tokens). Gateway-only checks (no defence in depth). |
| D5 | Data | **One Postgres instance, one database and one DB role per service.** Each role can connect only to its own DB. | One Postgres per service (7 StatefulSets, about 1.5 GB of RAM on a laptop). One shared schema (breaks service ownership). |
| D6 | Sync communication | REST/JSON over cluster DNS | gRPC (more tooling, no extra marks) |
| D7 | Async communication | RabbitMQ: a work queue for evaluation jobs and a topic exchange for domain events | Kafka (heavy, and its log semantics aren't needed). Redis Streams (weaker DLQ and routing). |
| D8 | Real-time | Socket.io in evaluation-service. Workers publish progress to a fanout exchange, and each API replica consumes it through its own exclusive queue. | Redis adapter (adds a component). Polling (worse UX). |
| D9 | Files | S3 API (AWS SDK v3) against in-cluster object storage. See the MinIO note in §5. | PVC shared between worker pods (couples storage to pods; not how production systems work) |
| D10 | CI | GitHub Actions | Jenkins (self-hosted server on the laptop) |
| D11 | CD | **Argo CD pull-based GitOps**. CI commits image tags; Argo CD syncs. | Self-hosted runner running `helm upgrade` (§7.6) |
| D12 | Packaging | One generic `microservice` Helm chart reused through aliases in a `yoursarthi` umbrella chart, plus a `platform` chart for data services | One hand-written chart per service (copy-paste drift) |
| D13 | Secrets | Created out-of-band by the bootstrap script from a git-ignored `.env`; charts reference `existingSecret`. | Committing secrets. Sealed Secrets, SOPS and Vault are stretch options; name them in the report as known trade-offs. |
| D14 | Migrations | `node-pg-migrate` run by an **initContainer** in each service; Postgres advisory locks make concurrent replicas safe. | Argo PreSync Job (fails on first install, before Postgres exists) |

### 3.2 Request paths

- **Browser → system:** everything goes through `http://yoursarthi.local` (Traefik). `/` serves the SPA. `/api/<domain>/…` routes to the owning service. `/socket.io` routes to evaluation-service.
- **Service → service (sync):** only three edges, all read-only:
  1. evaluation → assessment: snapshot the paper and rubric when a batch is created.
  2. evaluation → academic: validate the student roster.
  3. results → academic: read the CO–PO matrix and course data.
- **Service → service (async):** evaluation publishes `evaluation.result.approved`; results consumes it. Nothing else is asynchronous. Keep it that way.

---

## 4. Microservices breakdown

### 4.1 Consolidation from your 10 proposed services

| Proposed | Decision | Reason |
|---|---|---|
| API Gateway | **Removed.** Traefik ingress does this. | Routing and rate limiting are infrastructure concerns. |
| Authentication Service | **Kept as `identity-service`**, which also owns users and roles | Login, refresh tokens and user records share one consistency boundary. Splitting them creates a distributed transaction on registration. |
| Academic/User Service | **Kept as `academic-service`** (user *profiles* go to identity) | Owns the institutional structure. |
| Examination Service | **Kept as `assessment-service`** | Question bank, papers and moderation share one lifecycle. |
| AI Evaluation Service | **Kept as `evaluation-service` + `evaluation-worker`** (same image, two Deployments) | The heart of the extension. The API and worker scale differently, so they get separate Deployments, but one codebase owns the data. |
| AI Assistant/RAG | **Stretch: `assistant-service`** | Independent data (document chunks and vectors). Add after 02-Dec. |
| Results Service | **Kept as `results-service`**, which also takes over Analytics | CO/PO attainment *is* computed from results. |
| Analytics Service | **Merged into results** | No data of its own. |
| Notification Service | **Removed** | Socket.io in evaluation covers the one real-time need. Email is out of scope. |
| File Management Service | **Removed.** The object store is the file service. | A service whose only job is proxying S3 adds latency and a failure point. |

### 4.2 Service cards

Ports are uniform: every service listens on **8080** for HTTP and serves `/metrics` on the same port. Probes are `GET /health/live` (process only) and `GET /health/ready` (database and broker reachable).

#### `web` (frontend)

| Aspect | Detail |
|---|---|
| Responsibilities | React SPA: login, academic admin, question bank, paper builder and moderation, evaluation upload/progress/review, results dashboards |
| Container | Vite build stage → `nginxinc/nginx-unprivileged:alpine` on port 8080, non-root. API base is the relative path `/api`, so one image works in every environment. |
| K8s | Deployment (2 replicas, as a rolling-update showcase) + ClusterIP Service; Ingress `/` |
| Talks to | All backends via `/api` (same origin, so no CORS); evaluation via `/socket.io` |
| Scaling | Static content; no HPA needed |
| Failure | If one pod is lost, the second serves. If a backend is down, the page shows a scoped error per panel and the rest of the UI keeps working. |

#### `identity-service`

| Aspect | Detail |
|---|---|
| Responsibilities | Registration (admin-created users), login, refresh-token rotation, logout/revocation, roles (`admin`, `faculty`, `moderator`, `student`), user profiles, JWKS publication |
| APIs | `POST /api/auth/login`, `POST /api/auth/refresh`, `POST /api/auth/logout`, `GET /api/auth/.well-known/jwks.json` (also served internally), `GET/POST/PATCH /api/users`, `GET /api/users/me` |
| DB `identity` | `users(id, email, password_hash, role, name, roll_no, status)`, `refresh_tokens(id, user_id, token_hash, family_id, expires_at, revoked_at)` |
| Tokens | Access JWT RS256, 15 min, claims `sub, role, name, iss, aud, kid`. Refresh token: opaque, 7 days, stored *hashed*, rotated on each use. Reusing an old one revokes the whole token family (theft detection, a strong viva point). |
| Container / K8s | Node image; Deployment with 2 replicas; private key mounted from Secret `identity-jwt` |
| Talks to | Nobody. It is a leaf dependency, so it must never call other services. |
| Scaling | Light CPU (password hashing is the hot path); HPA on CPU 1–3 |
| Failure | If it's down, new logins and refreshes fail, but **existing access tokens keep working** for up to 15 minutes because other services verify locally with a cached JWKS. Say this in the viva. |

#### `academic-service`

| Aspect | Detail |
|---|---|
| Responsibilities | Departments, programs, semesters, courses, **Course Outcomes**, **Program Outcomes**, CO–PO mapping matrix (0–3 strength), faculty–course assignment, student enrollment |
| APIs | CRUD under `/api/academic/{departments,programs,semesters,courses,outcomes}`; `GET /api/academic/courses/:id/roster`; `GET /api/academic/courses/:id/co-po-matrix`; `POST /api/academic/courses/:id/enrollments` (bulk CSV) |
| DB `academic` | `departments`, `programs`, `semesters`, `courses`, `course_outcomes`, `program_outcomes`, `co_po_map`, `course_faculty`, `enrollments` |
| Talks to | Nobody (leaf). Called by evaluation and results. |
| Scaling | Read-heavy and light; 1–2 replicas |
| Failure | Evaluation batch *creation* fails (it can't validate the roster) and returns 503 to the faculty member. Batches already queued are unaffected because they carry snapshots. |

#### `assessment-service`

| Aspect | Detail |
|---|---|
| Responsibilities | Question bank (text, marks, Bloom level L1–L6, difficulty, CO tag, model answer, rubric points). Question papers (sections, question selection, total marks). Moderation workflow: `DRAFT → SUBMITTED → (CHANGES_REQUESTED → SUBMITTED)* → APPROVED → LOCKED`, with a comments audit trail. Only `APPROVED` papers can be evaluated. |
| APIs | `/api/assessment/questions` (CRUD plus filters by course, CO, Bloom, difficulty); `/api/assessment/papers` (CRUD); `POST /papers/:id/submit`, `/approve`, `/request-changes` (moderator); `GET /papers/:id/snapshot` (internal: the immutable paper + rubric + CO map used by evaluation) |
| DB `assessment` | `questions`, `papers`, `paper_questions`, `moderation_events` |
| Talks to | Nobody synchronously (it receives course and CO IDs from the client and validates them lazily). Called by evaluation. |
| Scaling | Light; HPA on CPU 1–3 (also gives you a second HPA example) |
| Failure | Paper authoring is unavailable. Evaluation of *already created* batches continues (snapshot). |

#### `evaluation-service` (API) and `evaluation-worker`

| Aspect | Detail |
|---|---|
| Responsibilities (API) | Create an evaluation batch for an approved paper. Accept uploads: one ZIP, or many PDFs/images named `<rollNo>.pdf` (alternatively a CSV manifest). Validate against the roster. Store files in the object store. Insert `sheet` rows. **Publish one job per sheet.** Stream progress over Socket.io. Faculty review screen: edit marks, approve or reject a sheet or the whole batch. Publish `evaluation.result.approved`. |
| Responsibilities (worker) | Consume a job → fetch the file from S3 → build the multimodal prompt (paper snapshot, model answers, rubric) → call the LLM provider (`gemini` or `mock`) with a JSON response schema → **validate** → persist → publish progress → ack. Details in §9. |
| APIs | `POST /api/evaluations/batches`, `POST /api/evaluations/batches/:id/sheets` (multipart, streamed to S3), `POST /batches/:id/start`, `GET /batches/:id`, `GET /batches/:id/sheets`, `PATCH /sheets/:id` (faculty override, with audit), `POST /sheets/:id/approve`, `POST /batches/:id/approve-all`, `POST /sheets/:id/retry`; Socket.io room `batch:<id>` |
| DB `evaluation` | `batches(id, paper_id, course_id, paper_snapshot JSONB, status, created_by)`, `sheets(id, batch_id, student_id, object_key, status, attempts, last_error)`, `sheet_results(sheet_id, question_id, marks, max_marks, feedback, confidence, source ai/faculty)`, `review_events` |
| Object storage | Bucket `answer-sheets`, key `batches/<batchId>/<sheetId>.<ext>` |
| Container / K8s | **One image, two Deployments**: `evaluation-service` (`node dist/server.js`, ClusterIP, Ingress `/api/evaluations` and `/socket.io`, HPA on CPU 1–3) and `evaluation-worker` (`node dist/worker.js`, no Service, **KEDA ScaledObject, 0 to N**) |
| Talks to | assessment (REST snapshot), academic (REST roster), RabbitMQ (publish jobs, consume progress, publish approved results), S3 |
| Scaling | API scales on CPU and connections. The worker scales on **queue depth**. This is the extension. |
| Failure | Worker crash mid-job: the message is unacked, RabbitMQ redelivers it, and the idempotent upsert means no duplicates. Gemini 429 or 5xx: the job is nacked to a retry queue with a delay, and after 3 attempts it goes to the DLQ and the sheet is marked `FAILED` (faculty can retry). Invalid AI output: one repair attempt, then `NEEDS_REVIEW`. Broker down: uploads still succeed and the batch is marked `PENDING_ENQUEUE`; a sweeper re-publishes when the broker is back. |

#### `results-service`

| Aspect | Detail |
|---|---|
| Responsibilities | Consume approved evaluation results (idempotent upsert keyed by `sheet_id`). Manual marks entry for non-AI components (quiz, assignment). Weightage templates (must sum to 100). Grade calculation (port `grading.service.js`). **CO attainment** (direct method: % of students scoring ≥ a threshold on each CO's questions, mapped to levels 1–3). **PO attainment** (CO attainment × CO–PO matrix strength, normalised). Dashboards API. PDF marksheet is stretch. |
| APIs | `/api/results/marks` (CRUD, bulk CSV), `/api/results/templates`, `GET /api/results/courses/:id/grades`, `GET /api/results/courses/:id/co-attainment?examId=`, `GET /api/results/courses/:id/po-attainment`, `GET /api/results/students/:id` (students see only their own; enforced by the `sub` claim) |
| DB `results` | `component_marks`, `question_marks` (from evaluation, with `question_id` and `co_id`), `weightage_templates`, `grade_scales`, `attainment_snapshots` |
| Talks to | Consumes `evaluation.result.approved`; calls academic for the CO–PO matrix (cached in memory for 5 minutes) |
| Scaling | Light; 1 replica plus consumer `prefetch=10` |
| Failure | If it's down, approved results stay safely in its durable queue (`results.evaluation-approved.q`) and are processed when it comes back. This is the async decoupling story for the viva. |

#### `assistant-service` (stretch)

The RAG assistant. Upload PDF → `pdf-parse` → chunk (port `chunking.service.js`) → `gemini-embedding-001` → `vector(…)` column in Postgres via **pgvector** (DB `assistant`) → cosine top-k → grounded answer with citations. Quiz, flashcard, summary and viva modes are prompt templates over the same retrieval. Deployment with 1 replica. Ingestion can run on the same RabbitMQ (`assistant.ingest`) if time allows; otherwise it runs inline.

### 4.3 Communication patterns

| Mechanism | Use it for | Don't use it for | Where in YourSarthi |
|---|---|---|---|
| **REST (sync)** | Reads where the caller needs the answer *now* to continue; user-facing CRUD | Long work (> ~2 s), fan-out, anything that must survive the callee being down | Browser → all services; evaluation → assessment/academic snapshot; results → academic matrix |
| **RabbitMQ (async)** | Long or bursty work, retries, decoupling producer and consumer availability, events with multiple consumers | Queries that need a response | `eval.jobs` work queue; `eval.progress` fanout; `domain.events` topic (`evaluation.result.approved`) |
| **Socket.io (push to browser)** | Live progress for a user watching a screen | Service-to-service; guaranteed delivery (the client re-fetches state on reconnect) | Batch progress bar and per-sheet status in the evaluation UI |

Every sync call has a **2 s timeout**, **one retry with jitter** (idempotent GETs only), and an explicit 503 back to the user. No circuit-breaker library is needed at this scale; mention that you considered one.

### 4.4 Data stores

| Store | Decision | Notes |
|---|---|---|
| PostgreSQL 16 (`pgvector/pgvector:pg16` image) | MVP | One StatefulSet with a 5 Gi PVC. One database and one login role per service, created by an init SQL ConfigMap. |
| RabbitMQ 3.13 or 4.x (`rabbitmq:*-management-alpine`) | MVP | StatefulSet with a 1 Gi PVC. Enable the `rabbitmq_prometheus` plugin (port 15692). Durable **quorum** queue for `eval.jobs.q`. |
| Object storage (S3 API) | MVP | **Caution:** in late 2025 MinIO moved its community edition to source-only and stopped publishing new community images. Either pin an existing MinIO image tag and pre-pull it, or use **SeaweedFS** or **Garage** (both S3-compatible and maintained). Because the code only uses the S3 API, the backend is swappable. Decide by 21-Nov after a 30-minute spike. |
| Redis | **Not in MVP** | Add only for a cross-worker Gemini token bucket (stretch). |

> **Bitnami caution:** in 2025 Bitnami restricted its free public catalog of images and charts. Don't build on `bitnami/postgresql` or `bitnami/rabbitmq` without checking they still pull. Writing your own small StatefulSets with official images is safer, *and* it is your own IaC, which helps the 2 IaC marks.

---

## 5. Technology stack and rationale

Complexity scale: 1 = an afternoon, 5 = a week of fighting.

| Area | Choice | Purpose | Advantages | Disadvantages | Cx | Tier |
|---|---|---|---|---|---|---|
| Frontend | React 18 + TypeScript + Vite, React Router, TanStack Query | SPA | You already know React; Vite builds fast; TanStack Query handles caching and refetch on socket events | Moving to TS takes ramp-up time | 2 | MVP |
| Backend | **Express + TypeScript** + Zod | HTTP services | Prototype code ports directly; little magic to explain in the viva; fast to scaffold from a template | Less structure than NestJS, which a shared `common` package fixes | 2 | MVP |
| (rejected) | NestJS | — | DI and modules, testable | 3–4 days of learning you don't have; decorators hide behaviour you'll be asked to explain | 3 | — |
| DB access | `pg` + `node-pg-migrate` (Kysely optional) | SQL + migrations | Plain SQL is easy to port from `schema_clean.sql`; migrations take advisory locks | More hand-written SQL than an ORM | 2 | MVP |
| Auth | `jose` (JWT/JWKS), `bcryptjs` | RS256 tokens | Pure JS, so no native build in alpine images | bcryptjs is slower than native (fine at this scale) | 2 | MVP |
| Messaging | RabbitMQ + `amqplib` (via `amqp-connection-manager` for reconnects) | Work queue + events | DLX, TTL, quorum queues, management UI, Prometheus plugin, KEDA scaler | Another stateful component | 3 | MVP |
| AI | Gemini (`@google/genai` SDK), `gemini-2.5-flash` configurable | Multimodal evaluation | Accepts PDFs and images inline; JSON response schema | Free-tier quotas; sends student data to an external API (state this as a privacy trade-off; the provider interface allows an on-prem model later) | 3 | MVP |
| Embeddings | `gemini-embedding-001` + pgvector | RAG | No extra vector DB | — | 2 | Stretch |
| Edge | Traefik (Helm chart) | Ingress, websockets, rate-limit middleware, metrics | Maintained, no body-size gotcha, Prometheus metrics built in | One more chart than the minikube addon | 2 | MVP |
| Containers | Docker + Buildx, multi-stage, non-root | Images | Course default; GHA layer cache | — | 2 | MVP |
| Orchestration | **Minikube** (docker driver), 4 CPU / 10 GB | Local K8s | Addons (metrics-server); `minikube tunnel` for LoadBalancer; well documented on Windows | Heavier than kind or K3s | 2 | MVP |
| Packaging | **Helm 3** | IaC for K8s | Templating plus values per environment; Argo CD renders it natively | Go templates get ugly; keep the generic chart small | 3 | MVP |
| CD | **Argo CD** (app-of-apps) | GitOps sync, health, drift correction | Solves laptop reachability; visual demo; self-heal | ~600 MB of RAM; CRD-heavy charts need `ServerSideApply=true` | 3 | MVP |
| CI | **GitHub Actions** | Build, test, scan, publish | Free for public repos; marketplace actions for Trivy, Syft and Cosign; OIDC | YAML sprawl (use a reusable workflow) | 3 | MVP |
| Registry | **GHCR** | Images | Free, sits next to the repo, `GITHUB_TOKEN` auth | Make packages public or create a pull secret | 1 | MVP |
| Static analysis | ESLint + `tsc --noEmit` + **SonarCloud** quality gate | SAST, code smells | SonarCloud is free for public repos and uses no laptop RAM | Needs a public repo; it's an external service (acceptable because CI runs on GitHub anyway) | 2 | MVP |
| Security scan | **Trivy** (fs + image) | Dependency CVEs and image CVEs, misconfigurations (`trivy config` on charts) | One tool covers three scan types; SARIF goes to the GitHub Security tab | False positives need a `.trivyignore` with reasons | 1 | MVP |
| SBOM | **Syft** (`anchore/sbom-action`) | CycloneDX/SPDX per image | One step; attachable as a Cosign attestation | — | 1 | MVP-lite |
| Signing | **Cosign** (key pair in GH secrets) | Image signatures | Simple, works offline from the transparency log if configured | Key management; keyless OIDC is nicer but adds Fulcio/Rekor dependencies during verification | 2 | Ext. 2 |
| Admission | **Kyverno** `verifyImages` | Reject unsigned images | YAML policies (no Rego); autogen covers Deployments | ~300 MB of RAM; webhook timeouts on slow networks | 3 | Ext. 2 |
| Autoscaling | **KEDA** (RabbitMQ scaler) + HPA (CPU) | Event-driven and resource-driven scaling | Scale to zero; queue-aware | Don't attach an HPA *and* a ScaledObject to the same Deployment (KEDA creates its own HPA) | 2 | Ext. 1 |
| Monitoring | **kube-prometheus-stack** (Prometheus, Grafana, Alertmanager, node-exporter, kube-state-metrics) | Metrics, dashboards, alerts | One chart; ServiceMonitor CRDs; dashboards provisioned from ConfigMaps (dashboards as code) | ~1.5 GB RAM; trim retention to 2 days | 3 | MVP |
| App metrics | `prom-client` in `@ys/common` | RED metrics + business metrics | One middleware for every service | — | 1 | MVP |
| Logging | `pino` JSON to stdout (MVP); Loki + **Grafana Alloy** (stretch; Promtail is deprecated) | Structured logs | `kubectl logs` + JSON is enough for MVP | Loki adds ~400 MB | 2/3 | MVP / Stretch |
| Tracing | OpenTelemetry Node auto-instrumentation → Tempo or Jaeger v2 | Distributed traces | Shows an upload → queue → worker trace (needs context propagation through AMQP headers) | Context propagation through RabbitMQ is manual work | 4 | Stretch |
| Tests | Vitest + Supertest; GHA service containers for Postgres/RabbitMQ; k6 or a TS script for burst load | Unit, integration, smoke, load | Fast; real dependencies in CI | — | 2 | MVP |

**MVP stack (must exist by 02-Dec):** React/Vite, Express/TS, Postgres (pgvector image), RabbitMQ, S3-compatible store, Gemini + mock provider, Docker, Minikube, Traefik, Helm, Argo CD, GitHub Actions, GHCR, SonarCloud, Trivy, Syft, KEDA, kube-prometheus-stack.

**Final target stack:** the MVP plus Cosign + Kyverno (04-Dec), then Loki/Alloy, OTel/Tempo, pgvector RAG and Argo Rollouts, in that order and only if time allows.

---

## 6. Application and DevOps diagrams

### 6.1 Application architecture

```mermaid
flowchart LR
  U["Users: student, faculty, moderator, admin"] --> B["Browser - React SPA"]
  B -->|"HTTPS /api, /socket.io"| T["Traefik Ingress - yoursarthi.local"]

  subgraph NS_APP["namespace: yoursarthi"]
    T --> WEB["web - nginx-unprivileged"]
    T --> ID["identity-service"]
    T --> AC["academic-service"]
    T --> AS["assessment-service"]
    T --> EV["evaluation-service API + Socket.io"]
    T --> RS["results-service"]
    T -.->|stretch| AI["assistant-service"]
    EW["evaluation-worker x0..N"]
  end

  subgraph NS_DATA["namespace: data"]
    PG[("PostgreSQL 16 + pgvector\nDBs: identity, academic, assessment,\nevaluation, results, assistant")]
    MQ[["RabbitMQ\neval.jobs.q, retry, DLQ,\neval.progress, domain.events"]]
    S3[("S3-compatible object store\nbucket: answer-sheets")]
  end

  GEM["Gemini API"]

  ID --> PG
  AC --> PG
  AS --> PG
  EV --> PG
  RS --> PG
  AI -.-> PG
  EV -->|"REST: paper snapshot"| AS
  EV -->|"REST: roster"| AC
  RS -->|"REST: CO-PO matrix"| AC
  EV -->|"publish job per sheet"| MQ
  MQ -->|"consume prefetch=1"| EW
  EW -->|"progress fanout"| MQ
  MQ -->|"progress"| EV
  EV -->|"evaluation.result.approved"| MQ
  MQ --> RS
  EV --> S3
  EW --> S3
  EW --> PG
  EW -->|"multimodal JSON-schema call"| GEM
  ID -. "JWKS public key - every service verifies JWT locally" .-> AC
```

### 6.2 CI/CD architecture

```mermaid
flowchart LR
  DEV["Developer laptop\nfeature branch"] -->|"git push"| GH["GitHub repo"]
  GH -->|"pull_request"| PR["CI on PR\nlint, typecheck, unit, integration,\nSonarCloud, Trivy fs, docker build,\nTrivy image, helm lint + kubeconform"]
  PR -->|"required checks + 1 review"| MERGE["Merge to main"]
  MERGE --> MAIN["CI on main\nsame gates + push image sha-xxxxxxx\nSyft SBOM, Cosign sign + attest"]
  MAIN -->|"docker push"| REG[("GHCR\nghcr.io/org/yoursarthi/*")]
  MAIN --> PROMO["promote job\nyq bump deploy/envs/local/image-tags.yaml\ncommit via deploy key"]
  PROMO --> GH
  subgraph LAPTOP["Laptop - Minikube"]
    ARGO["Argo CD\npolls repo every 60s"] -->|"helm template + apply"| K8S["Deployments roll out\nreadiness gates traffic"]
    K8S -->|"pull + Kyverno verifies signature"| REG
    HOOK["PostSync smoke-test Job"]
    ARGO --> HOOK
  end
  GH -->|"pull - outbound only"| ARGO
  ARGO -.->|"optional: Argo CD Notifications\ncommit status"| GH
```

### 6.3 Kubernetes deployment architecture

```mermaid
flowchart TB
  subgraph MK["Minikube node - 4 vCPU / 10 GiB"]
    subgraph argocd["ns argocd"]
      A1["argocd-server, repo-server,\napplication-controller"]
    end
    subgraph traefik["ns traefik"]
      TR["Traefik Deployment\nService type LoadBalancer via minikube tunnel"]
    end
    subgraph ys["ns yoursarthi"]
      W["web Deploy x2"]
      I["identity Deploy x2 + HPA"]
      C["academic Deploy x1"]
      Q["assessment Deploy x1 + HPA"]
      E["evaluation Deploy x1 + HPA"]
      EW["evaluation-worker Deploy 0..8\nKEDA ScaledObject"]
      R["results Deploy x1"]
      CM["ConfigMaps: service URLs, flags"]
      SE["Secrets: db creds, jwt key, gemini key, s3 keys"]
      IN["Ingress rules"]
    end
    subgraph data["ns data"]
      P["postgres StatefulSet + PVC 5Gi"]
      M["rabbitmq StatefulSet + PVC 1Gi"]
      O["object-store StatefulSet + PVC 5Gi"]
    end
    subgraph mon["ns monitoring"]
      PR["Prometheus + ServiceMonitors"]
      G["Grafana + dashboards ConfigMaps"]
      AM["Alertmanager"]
      KSM["kube-state-metrics, node-exporter"]
    end
    subgraph keda["ns keda"]
      K["keda-operator, metrics-apiserver"]
    end
    subgraph kyv["ns kyverno - ext 2"]
      KY["admission controller\nClusterPolicy verify-images"]
    end
  end
  TR --> IN
  K -->|"queue length via management API"| M
  K -->|"scales"| EW
  PR -->|"scrape /metrics"| ys
  PR -->|"scrape :15692"| M
```

### 6.4 AI evaluation and event-driven autoscaling

```mermaid
sequenceDiagram
  autonumber
  actor F as Faculty
  participant UI as React UI
  participant EV as evaluation-service
  participant AS as assessment-service
  participant S3 as Object store
  participant MQ as RabbitMQ eval.jobs.q
  participant K as KEDA
  participant W as evaluation-worker pods
  participant L as Gemini or mock
  participant RS as results-service

  F->>UI: Create batch for approved paper
  UI->>EV: POST /batches
  EV->>AS: GET /papers/:id/snapshot
  EV-->>UI: batchId
  F->>UI: Upload 200 sheets as zip
  UI->>EV: POST /batches/:id/sheets
  EV->>S3: PUT objects
  EV->>MQ: publish 200 jobs, persistent, messageId=sheetId
  UI--)EV: socket join batch:id
  loop every 5s
    K->>MQ: queue length?
    K->>W: scale replicas = ceil(len/5), max 8
  end
  W->>MQ: consume prefetch=1
  W->>S3: GET sheet
  W->>L: prompt + rubric + file, JSON schema
  L-->>W: per-question marks + feedback
  W->>W: validate, recompute totals, clamp, flag
  W->>EV: progress via eval.progress fanout
  EV--)UI: sheet 37/200 done
  W->>MQ: ack
  Note over K,W: queue empty for cooldown 60s, so scale to 0
  F->>UI: Review, override, approve
  UI->>EV: POST /batches/:id/approve-all
  EV->>MQ: evaluation.result.approved x200
  MQ->>RS: consume, idempotent upsert, recompute CO attainment
```

Sheet state machine:

```mermaid
stateDiagram-v2
  [*] --> UPLOADED
  UPLOADED --> QUEUED: published
  QUEUED --> PROCESSING: worker picked
  PROCESSING --> EVALUATED: valid output
  PROCESSING --> NEEDS_REVIEW: invalid after repair / low confidence / illegible
  PROCESSING --> QUEUED: transient error, retry less than 3
  PROCESSING --> FAILED: 3 attempts, DLQ
  FAILED --> QUEUED: faculty retry
  EVALUATED --> APPROVED: faculty approves
  NEEDS_REVIEW --> APPROVED: faculty edits and approves
  EVALUATED --> REJECTED
  APPROVED --> [*]
```

### 6.5 End-to-end DevOps workflow

```mermaid
flowchart LR
  P1["Plan\nGitHub Issues + Project board"] --> P2["Code\nfeature branch, conventional commits"]
  P2 --> P3["PR\nCODEOWNERS review by other member"]
  P3 --> P4["CI gates\ntest, Sonar, Trivy, build"]
  P4 --> P5["Merge\nmain protected"]
  P5 --> P6["Release build\nimage, SBOM, signature to GHCR"]
  P6 --> P7["Promote\ncommit image tag to deploy/envs/local"]
  P7 --> P8["GitOps sync\nArgo CD on Minikube"]
  P8 --> P9["Admit\nKyverno verifies signature"]
  P9 --> P10["Roll out\nreadiness probes, maxUnavailable 0"]
  P10 --> P11["Verify\nPostSync smoke test"]
  P11 --> P12["Operate\nPrometheus, Grafana, alerts, KEDA"]
  P12 -->|"incident or regression: git revert"| P7
```

### 6.6 How one code change reaches the cluster (narrative)

1. A developer changes `services/assessment-service/src/routes/papers.ts` on `feat/assessment-bloom-filter` and pushes.
2. A PR opens. `ci.yml` runs `dorny/paths-filter`, which finds that only `assessment-service` changed, so the matrix has one entry. The reusable workflow runs install, lint, typecheck, unit tests, integration tests (Postgres service container), SonarCloud, Trivy fs, `docker build` (not pushed) and a Trivy image scan. Helm lint and kubeconform run against the umbrella chart.
3. All checks are green and the other member approves, so the PR merges to `main`.
4. `ci.yml` runs on `main`. The same gates pass, the image is pushed as `ghcr.io/<org>/yoursarthi/assessment-service:sha-3f9c2ab`, and Syft produces an SBOM. Cosign signs the **digest** and attaches the SBOM as an attestation.
5. The `promote` job (serialised by a `concurrency` group) sets `assessment-service.image.tag: sha-3f9c2ab` in `deploy/envs/local/image-tags.yaml` and pushes with a deploy key that bypasses branch protection. `paths-ignore` stops this commit from re-triggering CI.
6. Argo CD in Minikube polls the repo (reconciliation set to 60 s, or press **Refresh**), sees the diff, and renders the Helm umbrella. Only the assessment Deployment's pod template changes.
7. The Kubernetes API server calls Kyverno's admission webhook, which verifies the Cosign signature on the image and admits the pod.
8. A RollingUpdate with `maxSurge: 1, maxUnavailable: 0` starts. The initContainer runs migrations. The new pod becomes Ready only when `/health/ready` passes (DB reachable), and then the old pod terminates.
9. Argo CD marks the app Healthy, and the PostSync smoke-test Job calls `GET /api/assessment/health/ready` through the Service plus one authenticated read.
10. Grafana shows the new `version` label on `build_info{service="assessment-service"}`, request rate continues, and the error rate stays flat.

---

## 7. Detailed CI/CD pipeline

### 7.1 What happens at each trigger

| Trigger | Jobs | Pushes images? | Changes the cluster? |
|---|---|---|---|
| **Pull request → main** | change detection; per changed service: install, lint, typecheck, unit, integration, SonarCloud (PR decoration), Trivy fs (fail on fixable HIGH/CRITICAL), docker build, Trivy image; helm lint, kubeconform, `trivy config deploy/`; frontend build | No | No |
| **Push / merge to main** | All of the above, plus: GHCR push `sha-<7>`, Syft SBOM, Cosign sign + attest, **promote** commit | Yes | Yes, via Argo CD (pull) |
| **Tag `v*.*.*`** | `release.yml`: retag the *already verified* `sha-` images to `vX.Y.Z` with `crane`/`docker buildx imagetools` (no rebuild), sign the new tag, create a GitHub Release with SBOMs and generated notes | Yes (retag) | Optional: promote the semver tags |
| **`workflow_dispatch` rollback** | `rollback.yml`: `git revert` the last `deploy(local)` commit and push | No | Yes, Argo CD syncs back |
| **Argo CD sync** (in-cluster) | Render Helm → apply in sync-wave order → wait for health → PostSync smoke Job → optionally post commit status to GitHub | — | Yes |

### 7.2 Branch protection and collaboration settings

- A ruleset on `main`: require a PR, 1 approval, **required status checks** (`ci / gate`), dismiss stale approvals, require a linear history *or* merge commits (choose **merge commits** so each member's individual commits stay visible in history; squash hides commit granularity, which costs collaboration evidence).
- Bypass list: **only the deploy key** used by the `promote` job. Alternative: keep `deploy/envs/` in a separate `yoursarthi-gitops` repo. That is cleaner in principle but means one more repo to manage.
- `CODEOWNERS`: each member owns their services and the other is the required reviewer, so every PR has visible cross-review.
- PR template: what/why, test evidence, "touches deploy/?" checkbox, a screenshot for UI changes.
- Conventional commits (`feat(evaluation): …`, `ci: …`, `deploy(local): …`).

### 7.3 Workflow files

```
.github/
├── workflows/
│   ├── ci.yml              # PR + main: detect changes → matrix → gate → promote
│   ├── _service.yml        # reusable: one service end-to-end
│   ├── _chart.yml          # reusable: helm lint, kubeconform, trivy config
│   ├── release.yml         # tags → retag + sign + GitHub Release
│   └── rollback.yml        # manual revert of last deploy commit
├── CODEOWNERS
├── pull_request_template.md
└── dependabot.yml          # weekly npm + actions + docker updates
```

### 7.4 Example: `ci.yml`

```yaml
name: ci
on:
  pull_request:
    branches: [main]
  push:
    branches: [main]
    paths-ignore: ["deploy/envs/**", "docs/**", "**/*.md"]

permissions:
  contents: read

concurrency:
  group: ci-${{ github.ref }}
  cancel-in-progress: ${{ github.event_name == 'pull_request' }}

jobs:
  changes:
    runs-on: ubuntu-latest
    outputs:
      services: ${{ steps.filter.outputs.changes }}
      chart: ${{ steps.chart.outputs.chart }}
    steps:
      - uses: actions/checkout@v4
      - id: filter
        uses: dorny/paths-filter@v3
        with:
          filters: |
            identity-service:   ["services/identity-service/**",   "packages/common/**", "infra/docker/**"]
            academic-service:   ["services/academic-service/**",   "packages/common/**", "infra/docker/**"]
            assessment-service: ["services/assessment-service/**", "packages/common/**", "infra/docker/**"]
            evaluation-service: ["services/evaluation-service/**", "packages/common/**", "infra/docker/**"]
            results-service:    ["services/results-service/**",    "packages/common/**", "infra/docker/**"]
            web:                ["web/**"]
      - id: chart
        uses: dorny/paths-filter@v3
        with:
          filters: |
            chart: ["deploy/charts/**", "deploy/envs/**"]

  service:
    needs: changes
    if: needs.changes.outputs.services != '[]'
    strategy:
      fail-fast: false
      matrix:
        service: ${{ fromJSON(needs.changes.outputs.services) }}
    uses: ./.github/workflows/_service.yml
    with:
      service: ${{ matrix.service }}
      publish: ${{ github.event_name == 'push' }}
    secrets: inherit
    permissions:
      contents: read
      packages: write
      id-token: write
      security-events: write

  chart:
    needs: changes
    if: needs.changes.outputs.chart == 'true'
    uses: ./.github/workflows/_chart.yml

  # Single required status check. Branch protection points here.
  gate:
    if: always()
    needs: [service, chart]
    runs-on: ubuntu-latest
    steps:
      - run: |
          echo '${{ toJSON(needs) }}' | jq -e 'all(.[]; .result == "success" or .result == "skipped")'

  promote:
    needs: [changes, gate]
    if: github.event_name == 'push' && needs.changes.outputs.services != '[]'
    runs-on: ubuntu-latest
    concurrency: { group: promote-local, cancel-in-progress: false }
    permissions: { contents: write }
    steps:
      - uses: actions/checkout@v4
        with:
          ref: main
          ssh-key: ${{ secrets.DEPLOY_KEY }}   # deploy key is in the ruleset bypass list
      - name: Bump image tags
        run: |
          TAG="sha-${GITHUB_SHA::7}"
          for svc in $(echo '${{ needs.changes.outputs.services }}' | jq -r '.[]'); do
            yq -i ".\"$svc\".image.tag = \"$TAG\"" deploy/envs/local/image-tags.yaml
            if [ "$svc" = "evaluation-service" ]; then
              yq -i ".\"evaluation-worker\".image.tag = \"$TAG\"" deploy/envs/local/image-tags.yaml
            fi
          done
          git config user.name  "yoursarthi-bot"
          git config user.email "yoursarthi-bot@users.noreply.github.com"
          git commit -am "deploy(local): $TAG ${{ needs.changes.outputs.services }}"
          git pull --rebase origin main && git push origin HEAD:main
```

### 7.5 Example: `_service.yml` (reusable)

```yaml
name: service
on:
  workflow_call:
    inputs:
      service: { type: string, required: true }
      publish: { type: boolean, default: false }

env:
  IMAGE: ghcr.io/${{ github.repository_owner }}/yoursarthi/${{ inputs.service }}

jobs:
  test:
    runs-on: ubuntu-latest
    services:
      postgres:
        image: pgvector/pgvector:pg16
        env: { POSTGRES_PASSWORD: test }
        ports: ["5432:5432"]
        options: >-
          --health-cmd "pg_isready -U postgres" --health-interval 5s --health-retries 10
      rabbitmq:
        image: rabbitmq:3.13-alpine
        ports: ["5672:5672"]
    steps:
      - uses: actions/checkout@v4
        with: { fetch-depth: 0 }            # SonarCloud needs history
      - uses: actions/setup-node@v4
        with: { node-version: 22, cache: npm }
      - run: npm ci
      - run: npm run lint      -w ${{ inputs.service == 'web' && 'web' || format('services/{0}', inputs.service) }}
      - run: npm run typecheck -w ${{ inputs.service == 'web' && 'web' || format('services/{0}', inputs.service) }}
      - run: npm run test:unit -w ${{ inputs.service == 'web' && 'web' || format('services/{0}', inputs.service) }} -- --coverage
      - if: inputs.service != 'web'
        run: npm run test:integration -w services/${{ inputs.service }}
        env:
          DATABASE_URL: postgres://postgres:test@localhost:5432/postgres
          AMQP_URL: amqp://guest:guest@localhost:5672
          LLM_PROVIDER: mock
      - uses: SonarSource/sonarqube-scan-action@v5   # SonarCloud; check current major
        with:
          projectBaseDir: ${{ inputs.service == 'web' && 'web' || format('services/{0}', inputs.service) }}
        env:
          SONAR_TOKEN: ${{ secrets.SONAR_TOKEN }}
          SONAR_HOST_URL: https://sonarcloud.io
      - name: Trivy filesystem (deps)
        uses: aquasecurity/trivy-action@0.28.0       # pin to a current release
        with:
          scan-type: fs
          scan-ref: .
          severity: HIGH,CRITICAL
          ignore-unfixed: true
          exit-code: "1"

  image:
    needs: test
    runs-on: ubuntu-latest
    permissions: { contents: read, packages: write, id-token: write, security-events: write }
    steps:
      - uses: actions/checkout@v4
      - uses: docker/setup-buildx-action@v3
      - uses: docker/login-action@v3
        if: inputs.publish
        with: { registry: ghcr.io, username: "${{ github.actor }}", password: "${{ secrets.GITHUB_TOKEN }}" }
      - id: build
        uses: docker/build-push-action@v6
        with:
          context: .
          file: ${{ inputs.service == 'web' && 'web/Dockerfile' || 'infra/docker/node-service.Dockerfile' }}
          build-args: SERVICE=${{ inputs.service }}
          tags: ${{ env.IMAGE }}:sha-${{ github.sha }}
          load: true
          push: false
          cache-from: type=gha,scope=${{ inputs.service }}
          cache-to: type=gha,mode=max,scope=${{ inputs.service }}
          labels: org.opencontainers.image.revision=${{ github.sha }}
      - name: Trivy image gate
        uses: aquasecurity/trivy-action@0.28.0
        with:
          image-ref: ${{ env.IMAGE }}:sha-${{ github.sha }}
          severity: HIGH,CRITICAL
          ignore-unfixed: true
          exit-code: "1"
      - name: Push short tag
        if: inputs.publish
        id: push
        run: |
          SHORT="sha-${GITHUB_SHA::7}"
          docker tag $IMAGE:sha-${{ github.sha }} $IMAGE:$SHORT
          docker push $IMAGE:$SHORT
          echo "digest=$(docker inspect --format='{{index .RepoDigests 0}}' $IMAGE:$SHORT)" >> "$GITHUB_OUTPUT"
      - uses: anchore/sbom-action@v0
        if: inputs.publish
        with: { image: "${{ steps.push.outputs.digest }}", format: cyclonedx-json, output-file: sbom.cdx.json }
      - uses: sigstore/cosign-installer@v3
        if: inputs.publish
      - name: Sign + attest by digest
        if: inputs.publish
        env:
          COSIGN_KEY: ${{ secrets.COSIGN_PRIVATE_KEY }}
          COSIGN_PASSWORD: ${{ secrets.COSIGN_PASSWORD }}
        run: |
          cosign sign   --yes --key env://COSIGN_KEY "${{ steps.push.outputs.digest }}"
          cosign attest --yes --key env://COSIGN_KEY --type cyclonedx \
                        --predicate sbom.cdx.json "${{ steps.push.outputs.digest }}"
```

Notes:

- Pin every third-party action to a release (or better, a commit SHA). Check versions on 20-Nov, because the ones above are written from memory.
- Sign the **digest**, never a tag. Tags are mutable.
- Cosign key mode uploads to the public Rekor log by default. That is fine for a public repo. If you disable it (`--tlog-upload=false`), set Kyverno's `rekor.ignoreTlog: true` to match.
- Target duration for one service: **under 6 minutes** with the GHA cache. Measure it; it goes in your report and on your resume.

### 7.6 Laptop reachability: self-hosted runner vs Argo CD

| | Self-hosted runner on the laptop (`helm upgrade` from CI) | **Argo CD pull-based GitOps (recommended)** |
|---|---|---|
| Network | The runner connects outbound to GitHub, so it works | Argo CD connects outbound to GitHub, so it works |
| Security | Runs repo code (including PR code) with cluster-admin on your laptop. GitHub advises against self-hosted runners on public repos. | CI never holds cluster credentials |
| Laptop off during a merge | The job queues or fails | Argo catches up on the next start; Git is the source of truth |
| Drift | `kubectl edit` changes persist silently | Self-heal reverts them, which is itself a demo |
| Rollback | Re-run an old pipeline | `git revert` |
| Rubric value | CI/CD only | CI/CD plus GitOps (also a listed cutting-edge item) |
| Setup | ~1 hour | ~3 hours |

**Recommendation:** Argo CD. Keep the self-hosted runner as an emergency fallback only, registered just for `workflow_dispatch` jobs and never for PRs.

Argo CD settings that matter:

- `timeout.reconciliation: 60s` in `argocd-cm` (the default is 180 s). GitHub webhooks can't reach the laptop, so polling is the only signal. You can also press **Refresh** during the demo.
- `syncPolicy.automated: { prune: true, selfHeal: true }` with `syncOptions: [CreateNamespace=true, ServerSideApply=true]`. Server-side apply is required for kube-prometheus-stack's large CRDs.
- Sync waves: `-3` CRDs/operators (Traefik, KEDA, Kyverno, monitoring), `-2` policies, `-1` platform data, `0` app.

### 7.7 Deployment health checks and rollback

1. **Before the cluster:** CI gates stop broken code and vulnerable images.
2. **During rollout:** readiness probes plus `maxUnavailable: 0` mean a broken image never receives traffic and old pods keep serving. `progressDeadlineSeconds: 120` marks the Deployment failed, and Argo CD shows **Degraded**.
3. **After rollout:** a PostSync hook Job (`argocd.argoproj.io/hook: PostSync`, `hook-delete-policy: BeforeHookCreation`) runs `smoke.sh`: health of every service plus a login and one authenticated GET. If it fails, the sync is marked **Failed**.
4. **Rollback:** this is GitOps, so a rollback is a commit. `rollback.yml` (workflow_dispatch) reverts the last `deploy(local):` commit and Argo CD syncs back. Note that `argocd app rollback` refuses to run while auto-sync is on. The examiner may ask about this.
5. **Fully automatic rollback** on a metrics regression needs Argo Rollouts with an `AnalysisTemplate` on the Prometheus error rate. This is stretch. In the report, describe it as the next step and explain why it was left out (time, RAM).
6. *Optional, high value for 1–2 hours:* Argo CD Notifications with the GitHub service, which posts an `argocd/sync` commit status. The examiner then sees deployment health **on the commit in GitHub**, which closes the loop that GitHub Actions can't.

---

## 8. Kubernetes and infrastructure design

### 8.1 Laptop sizing (put this in the README; the problem statement requires it)

```bash
minikube start --driver=docker --cpus=4 --memory=10240 --disk-size=40g --kubernetes-version=stable
minikube addons enable metrics-server
minikube tunnel            # separate terminal, as admin on Windows; gives Traefik's LoadBalancer an IP
```

Minimum host: **16 GB RAM, 4 physical cores, 60 GB free disk**. Measure both laptops by 21-Nov and run the demo on the stronger one.

| Component | Approx. requests | Approx. actual |
|---|---|---|
| Argo CD | 300 Mi | 500–700 Mi |
| kube-prometheus-stack (2-day retention) | 800 Mi | 1.2–1.6 Gi |
| KEDA | 100 Mi | ~150 Mi |
| Kyverno (1 replica) | 200 Mi | ~300 Mi |
| Traefik | 64 Mi | ~80 Mi |
| Postgres / RabbitMQ / object store | 256 / 256 / 128 Mi | ~700 Mi total |
| 6 app Deployments (≈9 pods) + up to 8 workers | 128 Mi each | ~1.2–2 Gi at peak |
| **Total** | | **~5–6.5 Gi**, which fits in 10 Gi with headroom |

These are estimates. Record real numbers with `kubectl top pods -A` on 02-Dec for the report.

### 8.2 Namespaces and resources

| Namespace | Contents |
|---|---|
| `argocd` | Argo CD |
| `traefik` | Ingress controller |
| `data` | postgres, rabbitmq, object-store StatefulSets + PVCs + headless Services |
| `yoursarthi` | All app Deployments, Services, ConfigMaps, Secrets, Ingress, HPAs, ScaledObject |
| `monitoring` | kube-prometheus-stack, dashboards, PrometheusRules |
| `keda` | KEDA operator |
| `kyverno` | Kyverno + ClusterPolicies (ext. 2) |

### 8.3 Per-workload specification

| Workload | Kind | Replicas | Requests (cpu / mem) | Limits (mem) | Probes | Autoscaling |
|---|---|---|---|---|---|---|
| web | Deployment | 2 | 20m / 32Mi | 64Mi | HTTP `/` | — |
| identity-service | Deployment | 2 | 50m / 96Mi | 256Mi | live/ready | HPA CPU 70%, 2–3 |
| academic-service | Deployment | 1 | 50m / 96Mi | 256Mi | live/ready | — |
| assessment-service | Deployment | 1 | 50m / 96Mi | 256Mi | live/ready | HPA CPU 70%, 1–3 |
| evaluation-service | Deployment | 1 | 100m / 128Mi | 384Mi | live/ready | HPA CPU 70%, 1–3 |
| evaluation-worker | Deployment | 0 (KEDA) | 100m / 128Mi | 384Mi | exec/live file, or HTTP on an admin port | **KEDA 0–8** |
| results-service | Deployment | 1 | 50m / 96Mi | 256Mi | live/ready | — |
| postgres | StatefulSet | 1 | 100m / 256Mi | 512Mi | `pg_isready` | — |
| rabbitmq | StatefulSet | 1 | 100m / 256Mi | 512Mi | `rabbitmq-diagnostics -q ping` | — |
| object-store | StatefulSet | 1 | 50m / 128Mi | 256Mi | HTTP health | — |

Design choices to defend in the viva:

- **No CPU limits, only memory limits.** CPU limits cause CFS throttling and latency spikes, while memory limits prevent noisy-neighbour OOM on the node. Requests drive scheduling and HPA percentages.
- **Liveness ≠ readiness.** Liveness checks only that the process isn't wedged. If liveness depended on the database, a DB outage would cause restart storms across every service.
- `startupProbe` on services that run migrations, so slow first boots aren't killed.
- `terminationGracePeriodSeconds: 60` on workers, plus a SIGTERM handler that stops consuming, finishes the current job, then exits. This matters when KEDA scales down.
- `securityContext`: `runAsNonRoot: true`, `readOnlyRootFilesystem: true` (with `/tmp` as an emptyDir), `allowPrivilegeEscalation: false`, `capabilities.drop: [ALL]`, `seccompProfile: RuntimeDefault`.
- Image tags are always `sha-…`. Use `imagePullPolicy: IfNotPresent`. Never use `latest` (enforce with a Kyverno policy if ext. 2 is done).

### 8.4 Service discovery and configuration

- In-cluster calls use DNS: `http://academic-service.yoursarthi.svc.cluster.local:8080`, set in the `yoursarthi-config` ConfigMap as `ACADEMIC_URL`, `ASSESSMENT_URL`, `IDENTITY_JWKS_URL`, `AMQP_URL` (host only; credentials come from a Secret), `S3_ENDPOINT`, `LLM_PROVIDER`, `GEMINI_MODEL`.
- Secrets (created by bootstrap from `.env`, never in git): `db-<service>` (each service's own DB credentials), `identity-jwt` (private key), `gemini`, `s3`, `rabbitmq`.
- The same image runs in compose, CI and Kubernetes. Only environment variables differ (12-factor).

### 8.5 Ingress (Traefik, standard Ingress API)

| Path | Backend |
|---|---|
| `/` | web:8080 |
| `/api/auth`, `/api/users` | identity-service:8080 |
| `/api/academic` | academic-service:8080 |
| `/api/assessment` | assessment-service:8080 |
| `/api/evaluations`, `/socket.io` | evaluation-service:8080 |
| `/api/results` | results-service:8080 |
| `grafana.yoursarthi.local`, `argocd.yoursarthi.local`, `rabbitmq.yoursarthi.local` | tool UIs |

Add the hostnames to `C:\Windows\System32\drivers\etc\hosts` pointing to `127.0.0.1` (with `minikube tunnel` on the docker driver). Socket.io clients use `transports: ['websocket']`, which avoids sticky-session requirements when the API has several replicas.

### 8.6 Helm design

```
deploy/charts/
├── microservice/            # generic chart; every app workload is an instance of this
│   ├── templates/{deployment,service,ingress,hpa,scaledobject,servicemonitor,configmap,_helpers}.yaml
│   └── values.yaml          # sane defaults: probes, securityContext, resources
├── yoursarthi/              # umbrella: depends on microservice 7 times via alias
│   ├── Chart.yaml           # dependencies: - name: microservice, alias: identity-service, repository: file://../microservice
│   ├── values.yaml
│   └── templates/{smoke-test-job,shared-configmap,network-policies}.yaml
└── platform/                # postgres, rabbitmq, object-store StatefulSets + init SQL + rabbit definitions
```

Example values excerpt (umbrella):

```yaml
evaluation-service:
  image: { repository: ghcr.io/ORG/yoursarthi/evaluation-service }
  command: ["node", "dist/server.js"]
  ingress: { enabled: true, paths: ["/api/evaluations", "/socket.io"] }
  envFromSecrets: [db-evaluation, s3, rabbitmq]
  hpa: { enabled: true, min: 1, max: 3, cpu: 70 }

evaluation-worker:
  image: { repository: ghcr.io/ORG/yoursarthi/evaluation-service }   # same image
  command: ["node", "dist/worker.js"]
  service: { enabled: false }
  envFromSecrets: [db-evaluation, s3, rabbitmq, gemini]
  terminationGracePeriodSeconds: 60
  keda:
    enabled: true
    queueName: eval.jobs.q
    targetPerReplica: "5"
    min: 0
    max: 8
```

`deploy/envs/local/values.yaml` holds environment overrides. `deploy/envs/local/image-tags.yaml` is **the only file CI writes**.

### 8.7 Bootstrap (config management)

`scripts/bootstrap.ps1` (Windows) and `scripts/bootstrap.sh` (WSL/Linux), both idempotent:

1. Check tool versions (minikube, kubectl, helm, argocd CLI).
2. `minikube start …` if it isn't running; enable metrics-server.
3. Create namespaces and the Secrets from `.env`, and generate the JWT keypair if missing.
4. `helm upgrade --install argocd argo/argo-cd -n argocd -f deploy/argocd/values.yaml`.
5. `kubectl apply -f deploy/argocd/root-app.yaml`. Everything else (Traefik, monitoring, KEDA, Kyverno, platform, app) comes from Git.
6. Print URLs and the initial Argo CD password.

The **cold-start test** (a fresh `minikube delete` → bootstrap → fully healthy) is an acceptance criterion. Time it; it's a strong IaC data point (target under 15 minutes on good internet).

**Optional Ansible version (½ day, only if one member uses WSL/Linux):** the same steps as `infra/ansible/bootstrap.yml` using the `kubernetes.core` collection. Ansible is the course default, so mentioning it costs nothing and having it gives the IaC examiner one more thing to see. It isn't required: Helm is explicitly acceptable.

### 8.8 Docker standards

One parameterised Dockerfile for all Node services, `infra/docker/node-service.Dockerfile`:

```dockerfile
# syntax=docker/dockerfile:1.7
ARG NODE_IMAGE=node:22-alpine

FROM ${NODE_IMAGE} AS build
ARG SERVICE
WORKDIR /repo
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/common/package.json packages/common/
COPY services/${SERVICE}/package.json services/${SERVICE}/
RUN npm ci --workspace=@ys/common --workspace=@ys/${SERVICE} --include-workspace-root
COPY packages/common packages/common
COPY services/${SERVICE} services/${SERVICE}
RUN npm run build -w @ys/common && npm run build -w @ys/${SERVICE}

FROM ${NODE_IMAGE} AS prod-deps
ARG SERVICE
WORKDIR /repo
COPY package.json package-lock.json ./
COPY packages/common/package.json packages/common/
COPY services/${SERVICE}/package.json services/${SERVICE}/
RUN npm ci --omit=dev --ignore-scripts --workspace=@ys/common --workspace=@ys/${SERVICE}

FROM ${NODE_IMAGE} AS runtime
ARG SERVICE
ENV NODE_ENV=production PORT=8080
RUN apk add --no-cache tini
WORKDIR /repo
COPY --from=prod-deps --chown=node:node /repo/node_modules ./node_modules
COPY --from=build --chown=node:node /repo/packages/common/package.json packages/common/package.json
COPY --from=build --chown=node:node /repo/packages/common/dist         packages/common/dist
COPY --from=build --chown=node:node /repo/services/${SERVICE}/package.json services/${SERVICE}/package.json
COPY --from=build --chown=node:node /repo/services/${SERVICE}/dist          services/${SERVICE}/dist
COPY --from=build --chown=node:node /repo/services/${SERVICE}/migrations    services/${SERVICE}/migrations
WORKDIR /repo/services/${SERVICE}
USER node
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=3s CMD wget -qO- http://127.0.0.1:8080/health/live || exit 1
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "dist/server.js"]
```

- Check that `node_modules/@ys/common` resolves inside the image (`docker run --rm img ls -l node_modules/@ys`). npm workspace linking with `--workspace` filters is the one fiddly part. If it breaks, fall back to `npm pack` for common.
- `HEALTHCHECK` is used by Docker Compose. **Kubernetes ignores it and uses the probes.** Examiners like hearing that you know this.
- `.dockerignore`: `node_modules`, `dist`, `.git`, `**/*.test.ts`, `.env*`.
- Record image sizes (naive single-stage vs multi-stage) for the report.
- `docker-compose.yml` at the repo root runs Postgres, RabbitMQ, the object store and all services for local development, with `LLM_PROVIDER=mock`.

---

## 9. Cutting-edge extension implementation

### 9.1 Is RabbitMQ + KEDA strong enough?

**Assessment:** it is explicitly listed as acceptable (problem statement topics 22, 25 and 44 name KEDA / queue-based autoscaling), and the domain motivates it. Done minimally, it's weak: one ScaledObject, a sleep-loop consumer and a screenshot. What separates 2/4 from 4/4 is **correctness under failure** and **evidence**:

| Weak version | Strong version (do this) |
|---|---|
| min 1 replica | **Scale to zero** when idle (saves cost, and the 0 → N jump is visible in the demo) |
| Auto-ack | Manual ack, `prefetch=1`, **at-least-once** delivery with **idempotent** result upserts (`ON CONFLICT (sheet_id, question_id) DO UPDATE`) |
| Errors are dropped | Retry queue with a 30 s TTL dead-lettering back into the main queue (attempt count in a header); after 3 attempts → **DLQ** + `FAILED` state + Grafana alert |
| Pods killed mid-job | SIGTERM handler: `channel.cancel(consumerTag)`, finish the in-flight job, ack, exit; `terminationGracePeriodSeconds: 60` |
| `maxReplicaCount: 50` | **Max replicas from the upstream quota** (see §9.4). Shows capacity planning, not just YAML. |
| "It scaled" | A Grafana panel overlaying **queue depth, ready worker replicas and completion rate** on one time axis, plus measured scale-out latency |
| Works only with the mock | The mock *and* real Gemini share the same code path; the provider is chosen by env var |

### 9.2 RabbitMQ topology (declared as code)

Put this in the `platform` chart as a RabbitMQ `definitions.json` ConfigMap loaded at boot, and also assert it idempotently at service startup:

| Name | Type | Purpose |
|---|---|---|
| `eval.jobs` | direct exchange | Entry point for jobs |
| `eval.jobs.q` | **quorum queue**, `x-dead-letter-exchange: eval.dlx` | Work queue (KEDA watches this) |
| `eval.retry.q` | classic queue, `x-message-ttl: 30000`, DLX → `eval.jobs` | Delayed retry |
| `eval.dlx` → `eval.jobs.dlq` | direct exchange → queue | Poison messages after 3 attempts |
| `eval.progress` | fanout exchange | Worker → every API replica (exclusive auto-delete queue per replica) |
| `domain.events` | topic exchange | `evaluation.result.approved` → `results.evaluation-approved.q` |

The job message is small; files are never put on the queue:

```json
{ "jobId": "uuid", "batchId": "uuid", "sheetId": "uuid", "attempt": 1,
  "objectKey": "batches/<b>/<s>.pdf", "mimeType": "application/pdf",
  "paperSnapshotRef": "<batchId>", "traceparent": "optional-w3c-header" }
```

### 9.3 Worker algorithm

```text
on message m:
  sheet = db.lock_sheet(m.sheetId)                   # SELECT … FOR UPDATE SKIP LOCKED
  if sheet.status in (EVALUATED, APPROVED): ack; return     # idempotency
  mark PROCESSING; publish progress
  file = s3.get(m.objectKey)
  snapshot = db.batch(m.batchId).paper_snapshot      # questions, max marks, model answers, rubric, CO ids
  try:
    raw = llm.evaluate(snapshot, file, schema=EvaluationSchema, temperature=0)
    result = validate(raw, snapshot)                 # see rules below
    if !result.ok: raw = llm.repair(raw, result.errors); result = validate(raw, snapshot)
    status = result.ok && result.minConfidence >= 0.6 ? EVALUATED : NEEDS_REVIEW
    db.tx: upsert sheet_results; update sheet status
    publish progress; ack
  catch Transient (429, 5xx, timeout, S3 error):
    if m.attempt < 3: publish to eval.retry.q with attempt+1; ack
    else: nack(requeue=false) → DLQ; mark FAILED
  catch Permanent (unreadable file, unsupported mime):
    mark FAILED with reason; ack
```

**AI output validation rules** (never trust the model's arithmetic):

1. The JSON matches the Zod schema: `{ questions: [{ questionId, marksAwarded, feedback, confidence, illegible }] }`.
2. Every `questionId` in the snapshot is present exactly once, with no extra IDs.
3. `0 ≤ marksAwarded ≤ maxMarks`, rounded to the paper's step (0.5).
4. The **total is recomputed server-side** from per-question marks; any model-provided total is ignored.
5. `illegible: true` or `confidence < 0.6` → `NEEDS_REVIEW`.
6. Feedback is non-empty and ≤ 600 characters.
7. Metrics: `evaluation_validation_failures_total{reason}`.

Port the prompt structure from the prototype's `gemini.service.js` and `prompt.service.js`, but switch to a **response schema** (structured output) instead of parsing free text.

### 9.4 KEDA configuration

```yaml
apiVersion: keda.sh/v1alpha1
kind: TriggerAuthentication
metadata: { name: rabbitmq-auth, namespace: yoursarthi }
spec:
  secretTargetRef:
    - parameter: host
      name: rabbitmq
      key: management-url      # http://user:pass@rabbitmq.data.svc:15672/
---
apiVersion: keda.sh/v1alpha1
kind: ScaledObject
metadata: { name: evaluation-worker, namespace: yoursarthi }
spec:
  scaleTargetRef: { name: evaluation-worker }
  minReplicaCount: 0
  maxReplicaCount: 8          # see quota math below
  pollingInterval: 5
  cooldownPeriod: 60
  advanced:
    horizontalPodAutoscalerConfig:
      behavior:
        scaleUp:   { stabilizationWindowSeconds: 0,  policies: [{ type: Pods, value: 4, periodSeconds: 15 }] }
        scaleDown: { stabilizationWindowSeconds: 60, policies: [{ type: Pods, value: 2, periodSeconds: 30 }] }
  triggers:
    - type: rabbitmq
      authenticationRef: { name: rabbitmq-auth }
      metadata:
        protocol: http         # management API; check in the KEDA docs whether your version counts unacked messages in QueueLength
        queueName: eval.jobs.q
        mode: QueueLength
        value: "5"             # target 5 pending sheets per worker
```

**Quota math (put it on a slide):**

```
useful_max_workers = floor( provider_RPM_limit × avg_seconds_per_call / 60 )
e.g. 15 RPM × 20 s / 60 = 5 workers with real Gemini
     mock provider (no upstream limit): bounded by laptop CPU/RAM → 8
```

`maxReplicaCount` comes from `values.yaml` per environment (`gemini` vs `mock`), so it's a configuration decision you can explain, not a magic number.

**Scale-out latency:** KEDA polls every 5 s and the HPA syncs about every 15 s. The worker image is already cached on the node, so expect roughly 10–30 s from a burst to new Ready pods. *Measure it* with the Grafana panel and quote your measured number.

### 9.5 Observability for the extension

Metrics (from `@ys/common` plus the worker):

- `evaluation_jobs_total{status="evaluated|needs_review|failed|retried"}`
- `evaluation_job_duration_seconds` (histogram)
- `llm_requests_total{provider,model,status}`, `llm_request_duration_seconds`, `llm_tokens_total{direction}` (from response usage metadata; this also gives you a cost panel, which is AIOps-flavoured for free)
- `evaluation_inflight_jobs` (gauge)
- RabbitMQ: `rabbitmq_queue_messages_ready`, `rabbitmq_queue_messages_unacked` (plugin; enable per-object metrics, or use the `/metrics/detailed` endpoint for per-queue series)
- KEDA/HPA: `kube_horizontalpodautoscaler_status_current_replicas` and `kube_deployment_status_replicas_available{deployment="evaluation-worker"}`

The **"Evaluation Autoscaling" dashboard** has four panels sharing one time axis:

1. Queue ready + unacked
2. Worker replicas (desired vs available)
3. Completions per minute by status
4. p50/p95 job duration and LLM latency

Alerts (`PrometheusRule`): `EvalQueueBacklog` (ready > 100 for 5 min with workers at max), `EvalDLQNotEmpty`, `EvalFailureRateHigh` (> 10% over 5 min), `PodCrashLooping`.

### 9.6 Viva demonstration of the extension

1. Before: queue 0, workers **0 pods** (`kubectl get pods -l app=evaluation-worker -w` in a visible terminal).
2. Run `npm run burst -- --sheets 200 --provider mock` (a script that creates a batch via the API and uploads 200 generated PDFs), or upload the prepared ZIP through the UI.
3. Watch the queue jump to about 200 in the RabbitMQ UI and Grafana. Within roughly 15–30 s, pods go 0 → 4 → 8.
4. The UI progress bar climbs live through Socket.io.
5. Kill a worker mid-job (`kubectl delete pod …`). Its message is redelivered and no duplicate result appears (show the row count).
6. A poison sheet (a corrupt PDF in the batch) → 3 retries → DLQ → the `EvalDLQNotEmpty` alert fires → the sheet shows `FAILED` with a Retry button.
7. The queue drains. After the 60 s cooldown, workers return to 0.
8. Switch to `provider=gemini` and evaluate **2 real sheets**. Show the per-question marks and feedback, edit one mark as faculty, approve it, and show CO attainment updating in results.

### 9.7 Second extension: Cosign + Kyverno (timeboxed 03–04 Dec)

Steps:

1. `cosign generate-key-pair`. Store the private key and password in GH secrets and commit the public key as `deploy/policies/cosign.pub`.
2. CI signs by digest and attests the SBOM (already in `_service.yml`).
3. Install Kyverno through Argo CD (wave −3) and the policy (wave −2).

```yaml
apiVersion: kyverno.io/v1
kind: ClusterPolicy
metadata:
  name: verify-yoursarthi-images
spec:
  webhookTimeoutSeconds: 30
  background: false
  rules:
    - name: require-cosign-signature
      match:
        any:
          - resources:
              kinds: [Pod]
              namespaces: [yoursarthi]
      verifyImages:
        - imageReferences: ["ghcr.io/ORG/yoursarthi/*"]
          failureAction: Enforce     # older Kyverno: spec.validationFailureAction: Enforce
          mutateDigest: true         # rewrites tag → digest at admission (prevents tag swaps)
          verifyDigest: true
          attestors:
            - entries:
                - keys:
                    publicKeys: |-
                      -----BEGIN PUBLIC KEY-----
                      <contents of cosign.pub>
                      -----END PUBLIC KEY-----
```

Add a second small policy that disallows `:latest` and requires resource requests (cheap, and it shows policy-as-code beyond signing).

Demo:

```bash
docker build -t ghcr.io/ORG/yoursarthi/evil:demo . && docker push …   # not signed
kubectl run evil -n yoursarthi --image=ghcr.io/ORG/yoursarthi/evil:demo
# → admission webhook "mutate.kyverno.svc-fail" denied the request: … failed to verify image … no matching signatures
kubectl run ok -n yoursarthi --image=ghcr.io/ORG/yoursarthi/identity-service:sha-xxxx   # admitted
```

Risks: the Kyverno webhook needs to reach GHCR, so a demo without internet breaks image verification. Set `failurePolicy` deliberately (Fail is secure, Ignore keeps the demo alive) and **explain the trade-off** instead of hiding it.

**If 03-Dec arrives and the core isn't green, drop extension 2.** One excellent extension beats two half-working ones.

---

## 10. Development roadmap with dates

Today is **Thu 19-Nov**. Calendar milestones from the problem statement: **25-Nov pipeline working · 02-Dec deployed + observable · 04-Dec final briefing · 07–12-Dec demo/viva.**

The phases below keep your six names, but they **overlap**. Phase 3 (CI/CD) and Phase 4 (K8s) start on day 1 with a skeleton service, because 25-Nov comes before any real feature could be finished.

```mermaid
gantt
  title YourSarthi capstone - 19 Nov to 12 Dec 2026
  dateFormat  YYYY-MM-DD
  axisFormat  %d %b
  section Milestones
  Pipeline working           :milestone, m1, 2026-11-25, 0d
  Deployed and observable    :milestone, m2, 2026-12-02, 0d
  Final briefing             :milestone, m3, 2026-12-04, 0d
  Code freeze                :milestone, m4, 2026-12-06, 0d
  Demo and viva window       :crit, 2026-12-07, 6d
  section P1 Foundation
  Repo, template, common lib :p1a, 2026-11-19, 2d
  identity-service + web login :p1b, 2026-11-20, 3d
  section P3 CI-CD (early)
  CI v1 build-push-promote   :p3a, 2026-11-20, 2d
  Gates: Sonar Trivy integ tests :p3b, 2026-11-22, 4d
  section P4 Kubernetes (early)
  Minikube Traefik ArgoCD skeleton :p4a, 2026-11-20, 3d
  Platform chart data layer  :p4b, 2026-11-22, 3d
  section P2 Core app
  academic-service           :p2a, 2026-11-23, 3d
  assessment-service + moderation :p2b, 2026-11-24, 4d
  Frontend pages             :p2c, 2026-11-24, 6d
  section P5 Extension
  evaluation API + worker + mock :p5a, 2026-11-26, 3d
  KEDA + DLQ + graceful shutdown :p5b, 2026-11-28, 3d
  Gemini provider + validation :p5c, 2026-11-28, 3d
  results-service + CO attainment :p5d, 2026-11-29, 3d
  section P6 Observability and final
  kube-prometheus-stack + dashboards :p6a, 2026-11-27, 5d
  Cosign + Kyverno (ext 2)   :p6b, 2026-12-03, 2d
  Negative tests, smoke, rollback :p6c, 2026-12-03, 2d
  Report, recording, rehearsals :p6d, 2026-12-04, 3d
```

### Phase 1: Foundation (19–22 Nov)

| | |
|---|---|
| **Tasks** | Create the GitHub repo (public), ruleset, CODEOWNERS, PR template, Issues + Project board. npm workspaces; `packages/common` (logger, metrics middleware, JWT verify middleware with `requireRole`, Zod error handler, health router, AMQP helper, config loader). A service template copied for every service. `identity-service`: login, refresh rotation, JWKS, user CRUD, seed admin. `web`: Vite + TS + Router shell, login page, auth context with silent refresh. `docker-compose.yml`. Decide on the object store (30-min spike). |
| **Deliverables** | Running locally through compose: log in as the seeded admin and see a dashboard shell. |
| **Estimated time** | 2 people × 3.5 days (overlaps Phases 3/4) |
| **Dependencies** | None |
| **Acceptance criteria** | `npm test` green; access token verified by a *different* service using only JWKS (prove it with a test in `academic-service` stub); refresh reuse revokes the family (test) |
| **Risks** | TS/monorepo setup eating a day. **Mitigation:** copy a known-good `tsconfig.base.json` + Vitest setup; don't bikeshed. |

### Phase 2: Core application (23–29 Nov)

| | |
|---|---|
| **Tasks** | `academic-service`: departments, programs, courses, COs/POs, CO–PO matrix, enrollments (CSV), roster endpoint. `assessment-service`: question bank with Bloom/difficulty/CO, paper builder, moderation state machine and audit trail, snapshot endpoint. Frontend: admin academic pages, question bank table with filters, paper builder, moderation inbox. Seed script with one realistic course (5 COs, 30 questions, 1 approved paper, 60 students). |
| **Deliverables** | A faculty member can author a paper, a moderator can approve it, and everything is deployed through the pipeline. |
| **Estimated time** | ~5 person-days |
| **Dependencies** | P1 common lib, P3 CI v1, P4 platform chart |
| **Acceptance criteria** | Unit tests for the moderation state transitions (illegal transitions rejected); integration tests per route group against real Postgres; RBAC tests (a student can't create questions → 403) |
| **Risks** | Scope creep into UI polish. **Mitigation:** plain tables and forms; no design system work before 03-Dec. |

### Phase 3: Containerization and CI/CD (20–25 Nov) — milestone 25-Nov

| | |
|---|---|
| **Tasks** | Parameterised Node Dockerfile + web Dockerfile; `.dockerignore`. `ci.yml`, `_service.yml`, `_chart.yml`. GHCR publish. Promote job with deploy key. SonarCloud project + token. Trivy fs/image/config gates. GHA service containers for integration tests. Dependabot. Syft SBOM step. |
| **Deliverables** | A merge to `main` changes the running pod's image on Minikube with no manual command. |
| **Estimated time** | ~3 person-days |
| **Dependencies** | P1 template service; P4 Argo CD skeleton |
| **Acceptance criteria** | (1) A PR with a failing unit test is blocked. (2) A PR adding a known-vulnerable dependency is blocked by Trivy. (3) Merge → new `sha-` tag on GHCR → `image-tags.yaml` commit → Argo Synced/Healthy, in **under 10 minutes total**. (4) A docs-only change builds nothing. |
| **Risks** | Promote-commit loops; branch protection blocking the bot. **Mitigation:** `paths-ignore` + deploy-key bypass, tested on 21-Nov. |

### Phase 4: Kubernetes (20–26 Nov, refined continuously)

| | |
|---|---|
| **Tasks** | Bootstrap script. Argo CD + root app-of-apps. Traefik. Generic `microservice` chart (deployment, service, ingress, hpa, scaledobject, servicemonitor). `platform` chart: postgres (init SQL creates per-service DBs and roles), rabbitmq (definitions), object store, PVCs. Secrets from `.env`. Migration initContainers. Probes, resources, securityContext. HPA on identity/assessment/evaluation. PostSync smoke Job. |
| **Deliverables** | `bootstrap` from an empty Minikube → everything Healthy in Argo CD. |
| **Estimated time** | ~4 person-days |
| **Dependencies** | P1 images |
| **Acceptance criteria** | Cold start under 15 min; `kubectl delete pod postgres-0` → data survives (PVC); `kubectl scale` + rolling update with zero failed requests during a `hey`/k6 run; HPA visible in `kubectl get hpa` |
| **Risks** | Windows networking quirks with `minikube tunnel`/hosts. **Mitigation:** spike on 20-Nov on *both* laptops; fall back to `kubectl port-forward` for the demo if needed. |

### Phase 5: Cutting-edge extension (26 Nov – 01 Dec)

| | |
|---|---|
| **Tasks** | evaluation-service API (batches, upload to S3, roster validation, enqueue, Socket.io progress, review/approve). Worker (§9.3) with mock + Gemini providers, validation, retry/DLQ, graceful shutdown. RabbitMQ definitions. ScaledObject + TriggerAuthentication. Burst script + PDF generator. results-service consumer, grade calculation, CO attainment (port + test the prototype formulas). Evaluation UI (upload, live progress, review grid). |
| **Deliverables** | 200 mock sheets → 0→8 workers → drained → back to 0; 2 real Gemini sheets evaluated and approved; CO attainment shown. |
| **Estimated time** | ~6 person-days (the largest phase; both members work here) |
| **Dependencies** | P2 approved paper + roster; P4 platform; P3 pipeline |
| **Acceptance criteria** | Kill-a-worker test gives no duplicates; poison message → DLQ in 3 attempts; SIGTERM during a job → job completes and is acked; validation rejects out-of-range marks (unit tests with recorded bad LLM outputs); scale-out latency measured and recorded |
| **Risks** | Gemini quota or outage on demo day → the mock path covers scaling, and you can pre-record a real evaluation as backup. PDF size limits → cap uploads at 20 MB per sheet and reject larger ones. |

### Phase 6: Monitoring and finalization (27 Nov – 06 Dec) — milestone 02-Dec

| | |
|---|---|
| **Tasks** | kube-prometheus-stack via Argo CD (retention 2 d, Grafana ingress). ServiceMonitors from the generic chart. Dashboards as code: *Service RED* (rate, errors, p50/p95/p99 per service), *Evaluation Autoscaling* (§9.5), *Cluster* (built-in), *LLM usage*. PrometheusRules + Alertmanager (webhook or just the UI). **03–04 Dec:** Cosign + Kyverno. Negative-test branches (§13.3). `rollback.yml`. **04–06 Dec:** report (4–6 pages), backup screen recording, contribution statement, 3 timed rehearsals, code freeze 06-Dec 20:00. Stretch only if everything is green: PO attainment UI, Loki + Alloy, RAG assistant. |
| **Deliverables** | Live dashboards with real traffic; signed images enforced; report PDF; recording; rehearsed script |
| **Estimated time** | ~5 person-days |
| **Dependencies** | Everything |
| **Acceptance criteria** | Every rubric line in §14 has demonstrable evidence; a full cold-start-to-demo rehearsal on the demo laptop completes in under 25 min |
| **Risks** | Starting the report on 06-Dec. **Mitigation:** write report sections as each phase finishes (the diagrams in this file are reusable). |

### Mandatory vs optional summary

| Mandatory (rubric-critical) | Optional (only when everything mandatory is green) |
|---|---|
| Git/PR flow with both members' commits; CI gates (test, Sonar, Trivy); GHCR; Argo CD deploy; Helm charts; probes/limits/HPA/PVC/Ingress/Secrets; Prometheus + Grafana with app metrics; RabbitMQ + KEDA extension with failure handling; report, recording, contribution statement | Cosign + Kyverno (planned, strongly recommended); Argo CD Notifications commit status; Ansible bootstrap; Loki; OTel tracing; Argo Rollouts canary; RAG assistant; PO attainment UI; PDF marksheets; NetworkPolicies (need `minikube start --cni=calico`) |

---

## 11. Two-person task allocation

The split is **vertical**: each member owns some application services *and* some infrastructure, so both appear in app code, CI, K8s, tests and docs in Git history.

| Area | Member A | Member B |
|---|---|---|
| Application | `identity-service`, `evaluation-service` API, **evaluation-worker**, evaluation UI | `academic-service`, `assessment-service`, `results-service` (grades, CO/PO), academic/assessment/results UI |
| Shared libs | JWT/JWKS middleware, AMQP helper in `@ys/common` | metrics middleware, logger, health router in `@ys/common` |
| CI/CD | Reusable `_service.yml`, Trivy, Syft, **Cosign**, `release.yml` | `ci.yml` change detection, **promote job**, SonarCloud, `_chart.yml`, `rollback.yml` |
| Kubernetes / IaC | **KEDA** ScaledObject, RabbitMQ definitions, **Kyverno** policies | Generic **Helm** chart + umbrella, `platform` chart, **Argo CD** app-of-apps, bootstrap script |
| Observability | Evaluation Autoscaling dashboard, LLM metrics, eval alerts | kube-prometheus-stack install, Service RED dashboard, cluster alerts |
| Testing | Worker idempotency/DLQ/shutdown tests, burst script | Integration-test harness (service containers), smoke Job, RBAC tests |
| Docs | Report: extension + security sections; viva slides for the eval flow | Report: architecture, CI/CD, IaC sections; README + runbook |

**Shared (pair work, both commit):** day-1 repo/template setup, Docker Compose, the 25-Nov and 02-Dec integration days, the frontend shell and navigation, rehearsals.

**Cross-training rule (protects individual viva marks):** each member must be able to explain the other's components. Every PR is reviewed by the other member (CODEOWNERS), and the reviewer must leave at least one substantive comment or question. On 05-Dec, run a **swap viva**: A explains Helm/Argo/Prometheus and B explains KEDA/worker/Cosign, each questioned by the other for 15 minutes.

### Git contribution strategy

- Short-lived branches (`feat/…`, `fix/…`, `ci/…`, `infra/…`) that live at most 1–2 days. Every member opens **at least one PR per working day**.
- Small, conventional commits (`feat(results): compute CO attainment levels`). No "final changes" mega-commits.
- Merge commits (not squash) so individual history is preserved.
- Configure Git identity on both laptops *before* the first commit (`git config user.name/email` matching the GitHub accounts). Commits under the wrong email don't count as yours.

### Weekly milestones and integration checkpoints

| Date | Checkpoint | Exit criterion |
|---|---|---|
| **Fri 20-Nov** | Both laptops run Minikube + Argo CD with the skeleton | `hello` pod via Argo CD on both machines |
| **Sun 22-Nov** | **Walking skeleton end-to-end** | Merge → GHCR → Argo → pod with new tag, without touching kubectl |
| **Wed 25-Nov** | **Milestone: pipeline working** | Acceptance criteria of Phase 3 demoed to each other; tag `v0.1.0` |
| Sun 29-Nov | Evaluation flow on cluster | 50 mock sheets through queue → workers → DB → UI |
| **Wed 02-Dec** | **Milestone: deployed + observable** | All dashboards live with real traffic; KEDA demo works; tag `v0.2.0` |
| Fri 04-Dec | Final briefing + ext 2 | Unsigned image rejected; report draft complete |
| Sat 05-Dec | Full dress rehearsal (cold start) | Under 25 min from `minikube start` to final demo step; recording made |
| **Sun 06-Dec** | **Code freeze 20:00**; tag `v1.0.0` | Only demo-blocking fixes afterwards |

A daily 15-minute sync covers yesterday's work, today's plan, and blockers. Use the GitHub Project board as the single task list.

---

## 12. Repository structure

```
yoursarthi/
├── .github/
│   ├── workflows/                 # ci.yml, _service.yml, _chart.yml, release.yml, rollback.yml
│   ├── CODEOWNERS
│   ├── dependabot.yml
│   └── pull_request_template.md
├── web/                           # React + TS + Vite SPA, its own Dockerfile + nginx.conf
│   ├── src/{api,auth,pages,components,hooks}/
│   ├── Dockerfile
│   └── nginx.conf
├── services/
│   ├── identity-service/
│   │   ├── src/{routes,domain,db,server.ts}
│   │   ├── migrations/            # node-pg-migrate
│   │   ├── test/{unit,integration}/
│   │   └── package.json
│   ├── academic-service/          # same layout
│   ├── assessment-service/
│   ├── evaluation-service/
│   │   └── src/{server.ts,worker.ts,llm/{provider.ts,gemini.ts,mock.ts},validation/,queue/}
│   ├── results-service/
│   └── assistant-service/         # stretch; created only if started
├── packages/
│   └── common/                    # @ys/common: auth (JWKS verify, requireRole), metrics, logger,
│                                  # health, errors, amqp, config. Shared by all services.
├── infra/
│   ├── docker/
│   │   └── node-service.Dockerfile   # one parameterised Dockerfile for all Node services
│   └── ansible/                   # optional bootstrap playbook (WSL/Linux)
├── deploy/                        # everything Argo CD reads; the GitOps source of truth
│   ├── argocd/
│   │   ├── root-app.yaml          # app-of-apps entry point (applied once by bootstrap)
│   │   ├── values.yaml            # Argo CD's own Helm values (reconciliation 60s, etc.)
│   │   └── apps/                  # traefik, monitoring, keda, kyverno, policies, platform, yoursarthi
│   ├── charts/
│   │   ├── microservice/          # generic workload chart
│   │   ├── yoursarthi/            # umbrella: 7 aliases of microservice + smoke-test job
│   │   └── platform/              # postgres, rabbitmq, object store StatefulSets + init config
│   ├── envs/
│   │   └── local/
│   │       ├── values.yaml        # environment overrides (LLM_PROVIDER, maxReplicas, hosts)
│   │       └── image-tags.yaml    # ONLY file written by CI
│   ├── monitoring/
│   │   ├── dashboards/            # Grafana JSON → ConfigMaps (label grafana_dashboard: "1")
│   │   ├── rules/                 # PrometheusRule YAML
│   │   └── values.yaml            # kube-prometheus-stack overrides
│   └── policies/                  # Kyverno ClusterPolicies + cosign.pub
├── tests/
│   ├── smoke/                     # smoke.sh used by PostSync Job and locally
│   ├── load/                      # burst.ts (evaluation burst), k6 scripts
│   └── fixtures/                  # sample answer sheets, recorded LLM outputs (good + malformed)
├── scripts/
│   ├── bootstrap.ps1 / bootstrap.sh
│   ├── seed.ts                    # demo data: course, COs, questions, approved paper, students
│   └── gen-sheets.ts              # generate N synthetic answer-sheet PDFs
├── docs/
│   ├── BLUEPRINT.md               # this file
│   ├── adr/                       # Architecture Decision Records: one page per D1–D14
│   ├── runbook.md                 # start/stop, demo steps, failure recovery
│   ├── report/                    # final report source + exported PDF
│   └── diagrams/
├── docker-compose.yml             # local dev: data services + all services, LLM_PROVIDER=mock
├── package.json                   # npm workspaces root
├── tsconfig.base.json
├── .env.example                   # every variable documented; real .env is git-ignored
└── README.md                      # what, architecture image, laptop specs, quick start, demo
```

Directory purposes:

- `services/*` and `web/` are the deployable units. Their folder names are the CI change-detection keys and the Helm alias keys, so they must match exactly.
- `packages/common` keeps the seven services consistent. A change to it intentionally rebuilds every service.
- `deploy/` is what the cluster becomes. Anything not in `deploy/` (or created by bootstrap) shouldn't exist in the cluster.
- `infra/` holds build-time infrastructure (Dockerfile) and optional host provisioning.
- `docs/adr/` holds short records that justify each decision in §3.1. They make the 3 design marks easy to earn in the viva.

> **Local note:** `C:\Users\hitan\Music\SPE_Project` currently sits inside a git repository rooted at your home directory. Create the GitHub repo and clone it fresh (for example into `C:\dev\yoursarthi`) so project commits don't land in the home-directory repo.

---

## 13. Viva demonstration plan

### 13.1 Before the examiner arrives (T−30 min)

- `minikube start`; `minikube tunnel`; wait for Argo CD to show all apps Healthy.
- Pre-pull images (they're cached on the node after the last rehearsal).
- Open tabs: GitHub repo (Actions), Argo CD, Grafana (*Service RED*, *Evaluation Autoscaling*), RabbitMQ UI, YourSarthi UI (logged in as faculty), a terminal with `kubectl get pods -n yoursarthi -w`.
- Phone hotspot ready as a network fallback. The backup recording is on the desktop.
- Have a one-line change prepared but uncommitted (for example a version string or a visible footer text in `assessment-service`).

### 13.2 Main script (~15 minutes)

| # | Step | What the examiner sees | Talk track |
|---|---|---|---|
| 1 | Architecture slide (1 min) | §6.1 + §6.3 diagrams | Why 5 services and not 10; data ownership; where sync vs async is used |
| 2 | Push the prepared change on a branch, open a PR, merge (an approved PR prepared earlier can be used to save time) | GitHub Actions starts; only one service in the matrix | Path-based change detection |
| 3 | While CI runs (~5 min), go to step 7 and come back | Jobs: lint → unit → integration → Sonar → Trivy fs → build → Trivy image → push → SBOM → sign | What each gate blocks |
| 4 | Image in GHCR | New `sha-` tag, signature + SBOM attestation (`cosign verify …`) | Digest vs tag |
| 5 | Promote commit appears | `deploy(local): sha-…` commit by the bot touching only `image-tags.yaml` | GitOps: CI never touches the cluster |
| 6 | Argo CD | App goes OutOfSync → Syncing → rolling update (one pod at a time) → Healthy; PostSync smoke Job green | Readiness gates, `maxUnavailable: 0` |
| 7 | **Extension demo** (during CI) | §9.6 steps 1–7: burst of 200 → workers 0→8 → drain → 0; kill a worker; DLQ alert | Quota math; at-least-once + idempotency |
| 8 | Real AI | 2 real Gemini sheets; per-question marks/feedback; faculty override; approve | Validation rules; why the model's total isn't trusted |
| 9 | Results | CO attainment updates (async through the results queue) | Event-driven decoupling |
| 10 | Grafana | RED dashboard shows the new `build_info` version; latency/error rates; cluster CPU/memory | The metrics behind each panel |
| 11 | Kyverno (if ext. 2 is done) | `kubectl run` with an unsigned image is denied with a clear message | Supply-chain threat model |
| 12 | Show the UI change live | The visible change is in the app | The loop is closed |

### 13.3 Negative tests and failure scenarios

Prepare these as **ready branches or commands**. Show 2–3 live and keep the rest as recorded evidence or for when the examiner asks.

| Scenario | How to trigger | What the evaluator should observe |
|---|---|---|
| Vulnerable dependency | Branch `demo/vuln-dep` adds an old package with a known HIGH CVE (pick one from Trivy's DB on 03-Dec, for example an old `lodash` or `axios`) | PR check **Trivy fs** fails, the CVE ID is listed, merge is blocked, SARIF appears in the Security tab |
| Failing unit test | Branch `demo/failing-test` breaks a grade-boundary function | **Unit tests** red with an assertion diff; no image built; merge blocked |
| Broken deployment | Branch `demo/bad-readiness` makes `/health/ready` return 503 (or a bad env var), merged deliberately | New pod never Ready; old pods keep serving (show a `curl` loop with no errors); Argo **Degraded** after the progress deadline; `rollback.yml` → revert commit → Healthy |
| Crashed pod | `kubectl delete pod <identity-pod>` or `kubectl exec … kill 1` | ReplicaSet recreates it; with 2 replicas, no user-visible errors; restart count in Grafana |
| Drift | `kubectl scale deploy academic-service --replicas=0` | Argo CD self-heal restores 1 replica within seconds |
| Unsigned image | §9.7 | Admission denied by Kyverno |
| Large queue backlog | Burst of 500 with `maxReplicaCount=8` | Workers cap at 8; `EvalQueueBacklog` alert fires; queue drains linearly at the measured throughput (state the number) |
| Poison message | Corrupt PDF in a batch | 3 attempts (visible in the retry queue) → DLQ → `FAILED` sheet + alert; other sheets unaffected |
| Broker restart | `kubectl delete pod rabbitmq-0` during a burst | Quorum queue persists on the PVC; workers reconnect (amqp-connection-manager); processing resumes; no lost jobs (compare counts) |

---

## 14. Rubric-to-implementation mapping

| Rubric criterion (marks) | Implementation | Evidence to demonstrate | Completion criteria |
|---|---|---|---|
| **Proposal & architecture (3)** | §3 decisions D1–D14 with rejected alternatives; 5+1 services with clear data ownership; diagrams; ADRs | Architecture diagrams in the report and README; ADR folder; an articulate "why not 10 services" answer | Every component in the diagram exists in the cluster; each member can justify any decision |
| **Version control & collaboration (2)** | Monorepo, ruleset, CODEOWNERS cross-review, PR template, conventional commits, daily PRs, merge commits | GitHub Insights → Contributors graph (both members, steady over 3 weeks); closed PRs with review comments; Project board | ≥ 15 merged PRs per member; no single-author bursts; every PR reviewed by the other member |
| **CI/CD pipeline (4)** | GHA: change detection, lint/typecheck/unit/integration, SonarCloud, Trivy fs/image/config, buildx with cache, GHCR, SBOM, promote; Argo CD auto-sync; smoke hook; rollback workflow | Live push-to-deploy during the viva; a blocked PR (failing test / CVE); Actions run history | One change flows to the cluster with **zero manual steps**; gates provably block; under 10 min end to end |
| **Containerization & K8s (5)** | Multi-stage non-root images; Deployments, StatefulSets, Services, Ingress, ConfigMaps, Secrets, PVCs, probes, requests/limits, HPA, KEDA, rolling updates, securityContext | `kubectl get all,pvc,hpa,scaledobject,ingress -A`; rolling update with zero errors; pod-kill recovery; PVC persistence | All workloads Healthy; image sizes recorded; HPA and KEDA both demonstrably scale |
| **Config management / IaC (2)** | Helm generic chart + umbrella + platform chart; Argo CD app-of-apps; bootstrap script (optional Ansible); dashboards/alerts/policies as code | `helm template` output; cold-start bootstrap from an empty cluster; drift self-heal | Entire cluster state reproducible from Git + `.env`; cold start under 15 min |
| **Monitoring & observability (3)** | kube-prometheus-stack; ServiceMonitors; RED metrics from `@ys/common`; business/LLM/queue metrics; 4 dashboards as code; PrometheusRules | Live Grafana with traffic during the demo; an alert firing (DLQ / backlog) | Latency, throughput, errors, CPU/mem and job metrics all visible for every service |
| **Cutting-edge extension (4)** | **Primary:** RabbitMQ + KEDA with scale-to-zero, DLQ/retry, idempotency, graceful shutdown, quota-based max. **Secondary:** Cosign + Kyverno. **Implicit:** GitOps with Argo CD. | §9.6 live burst; kill-a-worker; poison message; unsigned image denial | Measured scale-out latency and throughput in the report; failure behaviour correct |
| **Report, demo & viva (2)** | 4–6 page report; backup recording; contribution statement; rehearsed script; swap-viva preparation | Report PDF; recording file; signed statement | Demo rehearsed 3× on the demo laptop; both members answer cross-component questions |

### Gaps that could cost marks (and the fix)

1. **Late or one-sided commits** (collaboration) → daily PRs from both members, starting 19-Nov.
2. **The pipeline "works" but needs a manual `kubectl` step** (CI/CD) → the 22-Nov checkpoint explicitly forbids manual steps.
3. **Dashboards show only cluster metrics, not application metrics** (observability) → `@ys/common` metrics middleware lands in Phase 1, not Phase 6.
4. **The extension is just YAML** → the failure-handling items in §9.1 are acceptance criteria, not nice-to-haves.
5. **No internet at the viva** → hotspot, cached images, mock provider, backup recording. Note: *"screenshots or recordings alone do not earn the deployment and observability marks"*, so the live path must work.
6. **The approved proposal named different tools** → if your 11-Nov proposal listed tools that differ from this plan (for example Jenkins or Kong), send a short change note to the faculty now, explaining why.
7. **No documented laptop specs** (an explicit infrastructure constraint) → README section from §8.1 with measured numbers.
8. **Secrets handling questioned** → state the out-of-band Secret creation as a conscious trade-off and name Sealed Secrets / SOPS / Vault as the production path.

### Report outline (4–6 pages)

1. Problem and application (½ page)
2. Architecture + diagram (1 page)
3. Pipeline: CI gates, GitOps CD, rollback (1 page)
4. Kubernetes + IaC design (¾ page)
5. Observability (½ page + 1 dashboard screenshot)
6. Extension(s): design, failure handling, measured results (1 page)
7. Challenges and lessons; future work (½ page)
8. Appendix: laptop specs, contribution summary

---

## 15. Resume positioning

**Title:** *YourSarthi — Cloud-Native AI Answer-Sheet Evaluation Platform* (Microservices · Kubernetes · GitOps · Event-Driven Autoscaling)

**Two-line summary:**
> Microservices platform that grades scanned university answer sheets with a multimodal LLM through a queue of autoscaled workers. It ships through a fully automated GitHub Actions + Argo CD pipeline with security gates, signed images and Prometheus/Grafana observability on Kubernetes.

**Bullets.** Fill the `[…]` values with **your measured numbers** only; leave a bullet out if the feature didn't ship.

- Designed and built a TypeScript microservices system (5 services + autoscaled worker) with RS256 JWT/JWKS auth, database-per-service on PostgreSQL, and RabbitMQ events; evaluation runs asynchronously with at-least-once delivery, idempotent upserts and DLQ-backed retries.
- Implemented event-driven autoscaling with KEDA on RabbitMQ queue depth, scaling evaluation workers from 0 to [N] pods in ~[X] s under a [M]-sheet burst and draining it at [Y] sheets/min; capped replicas from LLM quota analysis.
- Built a GitOps CI/CD pipeline (GitHub Actions → GHCR → Argo CD) with path-based builds, unit and integration tests, SonarCloud, Trivy gates, SBOMs and Cosign signing enforced by Kyverno admission; merge-to-running-pod in ~[Z] min with zero manual steps.
- Packaged the platform as reusable Helm charts with probes, resource budgets, HPA and non-root multi-stage images (reduced from [A] MB to [B] MB); instrumented RED, queue and LLM-token metrics with Prometheus alerts and Grafana dashboards as code.

**Technologies line:** TypeScript, Node.js/Express, React, PostgreSQL (pgvector), RabbitMQ, Gemini API, Docker, Kubernetes, Helm, Argo CD, GitHub Actions, KEDA, Prometheus, Grafana, Trivy, SonarCloud, Syft, Cosign, Kyverno.

**Metrics to collect during development** (in a spreadsheet; screenshot each source):

| Metric | Where it comes from |
|---|---|
| CI duration per service, p50 (cold vs warm cache) | GitHub Actions run times |
| Merge → pod Ready time | Commit timestamp vs Argo CD sync-finished event |
| Image size: single-stage vs multi-stage | `docker images` |
| Scale-out latency (burst → first new Ready worker) | Grafana panel / `kubectl get pods -w` timestamps |
| Throughput at 1 worker vs N workers (mock), sheets/min | `evaluation_jobs_total` rate |
| Real Gemini latency p50/p95 per sheet; tokens per sheet | `llm_request_duration_seconds`, `llm_tokens_total` |
| Validation failure / needs-review rate on real sheets | `evaluation_validation_failures_total` |
| Tests: count + coverage per service | Vitest coverage |
| CVEs blocked by gates over the project | Trivy run logs / Security tab |
| Cold-start bootstrap time | Stopwatch, 3 runs |

**What it demonstrates, by role:**

| Role | Skills and likely interview topics |
|---|---|
| SDE | Service decomposition and data ownership, REST API design, state machines (moderation, sheet lifecycle), testing strategy (unit vs integration with real dependencies), TypeScript |
| Backend Engineer | AuthN/Z (RS256, JWKS, refresh rotation, reuse detection), message queues (at-least-once, idempotency, DLQ, prefetch), Postgres (row locking with `SKIP LOCKED`, migrations), validating LLM output, timeouts and retries |
| DevOps Engineer | CI design (path filters, caching, reusable workflows, gates), GitOps (pull vs push, drift, rollback-as-revert), Helm, Docker optimisation, supply chain (SBOM, signing, admission) |
| SRE | Probes semantics, rolling updates, failure-mode analysis (§13.3), RED metrics, alert design, capacity planning (quota-bound scaling), graceful shutdown |
| Platform Engineer | Generic chart as a "golden path", app-of-apps, policy-as-code, a reproducible bootstrap, developer experience (compose + mock provider) |

---

## 16. Risks, trade-offs and final recommendations

### Risk register

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Missing the 25-Nov pipeline milestone | High if phases run sequentially | High | Walking skeleton first; the 22-Nov checkpoint |
| Laptop RAM exhaustion with everything installed | Medium | High | 2-day Prometheus retention; 1 replica for Kyverno/Argo components; measure on 21-Nov; drop Loki/OTel first |
| Gemini quota or outage during the viva | Medium | Medium | Mock provider for scaling; 2 real sheets only; a recorded real run as backup |
| No or poor internet at the viva | Medium | High | Hotspot; cached images; Kyverno `failurePolicy` decision; recording |
| Windows networking (`minikube tunnel`, hosts file) | Medium | Medium | Test on 20-Nov; `kubectl port-forward` fallback documented in the runbook |
| Unbalanced contributions | Medium | Medium (individual marks) | Vertical split + daily PRs + swap viva |
| MinIO/Bitnami availability changes | Medium | Low–Medium | Use official images or your own StatefulSets; S3 abstraction; decide by 21-Nov |
| Scope creep (RAG, PDFs, UI polish) | High | Medium | Stretch only after 02-Dec is green; this list is the contract |
| A last-minute "small fix" breaking the demo | Medium | High | Freeze at 06-Dec 20:00; tag `v1.0.0`; demo from that tag |

### Trade-offs you should be ready to defend

- **Microservices for a 2-person team.** Honestly, a modular monolith would be simpler to *build*. Microservices are justified here because the evaluation workload scales independently of everything else, and because the course is about operating distributed deployments. Saying that unprompted earns respect.
- **One Postgres instance, many databases.** Ownership is enforced logically, not physically. You accept a shared failure domain for laptop feasibility; production would use separate instances or a managed service.
- **Mock LLM in the scaling demo.** You are testing *your* system's elasticity, not Google's rate limiter. Real-provider behaviour is shown separately and the quota math is explicit.
- **Secrets created out-of-band.** Pragmatic for a laptop; Sealed Secrets, SOPS or Vault is the production answer.
- **No automatic metric-based rollback.** Readiness gates plus revert-based rollback cover correctness; Argo Rollouts analysis is the documented next step.

### Final recommendations

1. **Today (19-Nov):** create the repo, ruleset and board; both members commit the workspace skeleton; start Minikube + Argo CD on both laptops.
2. **Build the pipeline before the product.** By 22-Nov, a "hello" `identity-service` should deploy itself on merge.
3. **Keep to 5 services + worker + web.** Treat any new service idea as stretch.
4. **Make the KEDA extension correct under failure.** That is where the 4 innovation marks are won or lost.
5. **Add Cosign + Kyverno only from 03-Dec, and only if 02-Dec is green.**
6. **Measure everything in §15** as you go; those numbers become your report, your viva answers and your resume.
7. **Rehearse the cold start three times** on the demo laptop. Most capstone demos fail on environment issues, not code.
