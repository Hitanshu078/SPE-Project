# Assessment Service architecture

The Assessment Service owns the **question bank**, **question papers** and the **moderation
workflow**. Its one output that other services depend on is the **snapshot** of an approved
paper, which the Evaluation Service grades against.

|            |                                                                                                                |
| ---------- | -------------------------------------------------------------------------------------------------------------- |
| Port       | 4002 (`PORT`)                                                                                                  |
| Database   | `assessment_db`, owned by role `yoursarthi_assessment` ([ADR 0003](../decisions/0003-database-per-service.md)) |
| API prefix | `/api/v1/assessment` ([API reference](../api/assessment-api.md))                                               |
| Callers    | the web app; the Evaluation Service (snapshots only)                                                           |
| Calls      | nobody (leaf service). Tokens are verified locally with the Identity Service's JWKS.                           |

## Components

```
src/
  config/env.ts               validated configuration (Zod)
  domain/moderation.ts        the moderation state machine and four-eyes rules (pure, unit-tested)
  validators/                 request schemas: questions, papers, list queries, moderation
  repositories/               SQL for questions, papers, paper_questions, moderation_events
  services/                   questions.service.ts, papers.service.ts (transactions, locking)
  routes/assessment.routes.ts authenticate → authorizeRoles(ADMIN, FACULTY) → handlers
  app.ts / server.ts          Express app (testable without a port) / process lifecycle
```

Shared plumbing (error envelope, validation middleware, request logging, health probes,
Prometheus metrics, PostgreSQL helpers, migration CLI) comes from `@yoursarthi/common`.

## Data model

```mermaid
erDiagram
  questions ||--o{ paper_questions : "used in"
  papers ||--o{ paper_questions : contains
  papers ||--o{ moderation_events : "audit trail"
  questions {
    uuid id PK
    text course_code "CS816"
    text co_code "CO1..CO99"
    text text
    numeric max_marks "0.5 steps"
    text bloom_level "L1..L6"
    text difficulty "EASY|MEDIUM|HARD"
    text model_answer
    jsonb rubric "[{criterion, marks}]"
    uuid created_by
  }
  papers {
    uuid id PK
    text title
    text course_code
    text status
    jsonb snapshot "set once, at approval"
    uuid created_by
    uuid decided_by "never = created_by"
  }
  paper_questions {
    uuid paper_id FK
    uuid question_id FK "ON DELETE RESTRICT"
    int position "unique per paper"
  }
  moderation_events {
    uuid id PK
    text action
    text from_status
    text to_status
    uuid actor_id
    text comment
  }
```

Course and Course Outcome codes are plain, format-checked values until the Academic Service
owns them; user ids have no foreign key because users live in another service's database.

Database constraints back up the application rules: marks in 0.5 steps, `snapshot` present if
and only if the paper is `APPROVED`, and `decided_by <> created_by` (nobody decides on their own
paper, even if the application had a bug).

## Moderation workflow

```mermaid
stateDiagram-v2
  [*] --> DRAFT: create
  DRAFT --> SUBMITTED: submit (author)
  CHANGES_REQUESTED --> SUBMITTED: submit (author)
  SUBMITTED --> APPROVED: approve (moderator)
  SUBMITTED --> CHANGES_REQUESTED: request changes (moderator, comment required)
  SUBMITTED --> REJECTED: reject (moderator, comment required)
  APPROVED --> [*]
  REJECTED --> [*]
```

- **Author** means the paper's creator, or an administrator acting for them.
- **Moderator** means any ADMIN or FACULTY member _other than the author_ (four-eyes principle,
  [ADR 0008](../decisions/0008-paper-moderation-and-snapshots.md)). The Identity Service has no
  separate moderator role; adding one later only changes `canModerate`.
- Only `DRAFT` and `CHANGES_REQUESTED` papers can be edited. Submitted papers are frozen for
  review: their questions cannot be edited either (409 `RESOURCE_IN_USE`), so the moderator
  reviews exactly what was submitted.
- The transitions are data (`TRANSITIONS` in `domain/moderation.ts`), and the unit tests check
  every (action, status) pair that is _not_ in the table is refused with 409.
- Permission is checked before state, so a caller without rights learns nothing about a paper.

### Concurrency

Every workflow action runs in one transaction that locks the paper row (`SELECT … FOR UPDATE`)
and takes a share lock on its questions. Two moderators deciding at once: one wins, the other
gets 409 (tested). A question edit racing a submission is serialised by the question row lock.

## Snapshots

Approving a paper writes an immutable **snapshot** (contracts: `PaperSnapshot`): every question
with text, marks, CO, Bloom level, difficulty, model answer and rubric, plus the total. Later
edits to the questions never change it, and `GET /papers/:id/snapshot` (409
`PAPER_NOT_APPROVED` for unapproved papers) is what the Evaluation Service copies into each
batch. An approved paper's detail view shows the snapshot, not the live questions.

## Security

- Every route requires a valid access token and the ADMIN or FACULTY role: questions contain
  model answers and rubrics, which students must never see.
- Request bodies and queries are strict Zod schemas: unknown fields (e.g. `createdBy`) are
  rejected; codes are normalised to upper case; text may not contain control characters.
- Malformed ids answer 404, never a database error. LIKE wildcards in searches are escaped.

## Operations

- `GET /health/live`, `GET /health/ready` (PostgreSQL), `GET /metrics` (Prometheus: HTTP RED
  metrics by route pattern, Node runtime metrics, `build_info`).
- Migrations: `npm run db:migrate` (or `node dist/db/migrate-cli.js up` in a container). They run
  in one transaction under an advisory lock, so replicas can start concurrently.
- Graceful shutdown: SIGTERM makes readiness fail, drains in-flight requests, then closes the pool.

## Known limitations

- Course and CO codes are not validated against a catalogue (Academic Service not built yet).
- Moderation events record actor ids; the UI shows "You" or a short id, because the identity
  user list is admin-only. A small "display names" lookup would fix that.
- A submitted paper cannot be withdrawn by its author; a moderator sends it back instead.
