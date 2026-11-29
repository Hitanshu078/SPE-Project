# 0006. Transactional outbox for evaluation jobs and domain events

- **Status:** Accepted
- **Date:** 2026-11-29

## Context

Starting a batch must do two things: mark its sheets QUEUED in PostgreSQL and publish one job
per sheet to RabbitMQ. Approving a sheet must update the database and publish
`evaluation.result.approved`. Doing these as two independent steps has two failure windows:

- Commit, then the publish fails (broker down, network, crash): sheets sit QUEUED forever with
  no job, or an approval never reaches the Results Service.
- Publish, then the commit fails: a worker grades a sheet the database says was never queued.

The blueprint also requires uploads and approvals to keep working while the broker is down.

## Decision

Messages are written to an `outbox` table **in the same transaction** as the state change. A
relay in the API process publishes unpublished rows in id order, waits for publisher confirms,
then marks them published. It runs every second and is kicked right after each commit, claims
rows with `FOR UPDATE SKIP LOCKED` (so several API replicas can run relays), and stops at the
first failure to keep ordering. Published rows are deleted after 72 hours.

Delivery is therefore **at-least-once**: a crash between publishing and marking can publish a
row twice. Every consumer is idempotent (the worker claims sheets with a conditional UPDATE and
upserts results by `(sheet_id, question_id)`; events carry an `eventId`).

The worker's own messages (progress events, delayed retries) are published directly: progress
is best effort, and a retry is published before the original message is acked, so a failure
there leads to redelivery of the original rather than loss.

## Consequences

- A broker outage delays work; it never loses it or leaves inconsistent state. Readiness reports
  the broker but does not depend on it.
- One extra table and a background loop; up to about a second of added latency per message.
- Change data capture (e.g. Debezium) would remove the polling, at the cost of another component
  on the laptop. Not worth it at this scale.
