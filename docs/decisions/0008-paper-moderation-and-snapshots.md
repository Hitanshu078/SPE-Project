# 0008. Four-eyes paper moderation and immutable paper snapshots

- **Status:** Accepted
- **Date:** 2026-11-29

## Context

Question papers must be moderated before they are used. The blueprint mentions a moderator
role, but the Identity Service issues only ADMIN, FACULTY and STUDENT, and there is no role
management UI yet. Evaluation must also grade against exactly what the moderator approved, even
if questions in the bank are edited later or the Assessment Service is down.

## Decision

- **Four-eyes principle instead of a role:** any ADMIN or FACULTY member may moderate a paper,
  except its author. This is enforced in `canModerate`, by the moderation inbox query, and by a
  database CHECK (`decided_by <> created_by`). Adding a dedicated MODERATOR role later only
  changes `canModerate`.
- A small explicit state machine (DRAFT → SUBMITTED → APPROVED | CHANGES_REQUESTED | REJECTED),
  defined as data, with comments required to send a paper back or reject it, and an append-only
  audit trail of every transition.
- While a paper is SUBMITTED, it and its questions are frozen, so the moderator reviews exactly
  what was submitted.
- Approval writes an immutable **snapshot** (questions, marks, CO, Bloom level, model answers,
  rubrics, total). The Evaluation Service copies it into each batch at creation.

## Consequences

- Moderation works with today's roles and cannot be bypassed by self-approval.
- Editing a question never changes an approved paper or a running evaluation.
- Snapshots duplicate data (one JSON document per approved paper and per batch), which is cheap
  and is what makes evaluation independent of the Assessment Service's availability.
