# ADR 0003: Each service owns its own PostgreSQL database

- **Status:** Accepted
- **Date:** 2026-11-28

## Context

Several services need data about users. The quickest path would be one shared database that
every service reads and writes. That couples every service to every other service's tables:
a schema change in one can silently break another, and there is no clear owner for any row.

## Decision

- Each service owns **one dedicated database** (Identity: `identity_db`) and a dedicated
  PostgreSQL role. No other service connects to it.
- The schema is changed **only** through versioned SQL migrations in that service's
  `migrations/` folder (node-pg-migrate). There is no automatic schema synchronisation.
- Other services learn about users through the **access token** (`sub`, `role`) and, where they
  need more, through the Identity Service's API, never by reading `identity_db`.
- Tests run against a separate database whose name must end in `_test` or `_test_db`; the test
  helpers refuse anything else, because they truncate tables.

## Consequences

**Good**

- Clear ownership and independent deployment: a service can change its schema without
  coordinating with the others, as long as its API contract holds.
- Constraints live next to the code that relies on them (e.g. normalised unique emails, the
  refresh-token revocation invariants).
- Failure isolation: a runaway query in one service's database does not lock another's tables.

**Costs**

- No cross-service SQL joins. A service that needs a user's name stores the user id and asks the
  Identity Service (or keeps its own copy, updated from events, in a later phase).
- No cross-service transactions; consistency between services will need events or sagas later.
- One PostgreSQL server can still host all the databases for local development and the
  Minikube deployment, so this costs no extra infrastructure at our scale.
