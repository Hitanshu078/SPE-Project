import { randomUUID } from 'node:crypto';
import {
  EVALUATION_RESULT_APPROVED,
  type EvaluationJobMessage,
  type EvaluationResultApprovedEvent,
  type RubricJobMessage,
  type RubricScope,
} from '@yoursarthi/contracts';
import { withTransaction, type Db, type Logger, type Pool } from '@yoursarthi/common';
import type { MessagePublisher } from './broker.js';
import { Topology } from './topology.js';

export interface OutboxMessage {
  exchange: string;
  routingKey: string;
  messageId: string;
  payload: unknown;
}

/** Writes messages in the caller's transaction; the relay publishes them after commit. */
export async function enqueueOutbox(db: Db, messages: OutboxMessage[]): Promise<void> {
  if (messages.length === 0) return;
  await db.query(
    `INSERT INTO outbox (exchange, routing_key, message_id, payload)
     SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::jsonb[])`,
    [
      messages.map((m) => m.exchange),
      messages.map((m) => m.routingKey),
      messages.map((m) => m.messageId),
      messages.map((m) => JSON.stringify(m.payload)),
    ],
  );
}

export function jobMessage(sheet: {
  id: string;
  batchId: string;
  objectKey: string;
  mimeType: string;
}): OutboxMessage {
  const payload: EvaluationJobMessage = {
    kind: 'sheet',
    jobId: randomUUID(),
    batchId: sheet.batchId,
    sheetId: sheet.id,
    attempt: 1,
    objectKey: sheet.objectKey,
    mimeType: sheet.mimeType,
  };
  return {
    exchange: Topology.jobsExchange,
    routingKey: Topology.jobsRoutingKey,
    messageId: payload.jobId,
    payload,
  };
}

/** The job that writes a batch's rubric; `jobId` is also stored on the batch (rubric_job_id). */
export function rubricJobMessage(
  batchId: string,
  jobId: string,
  scope: RubricScope,
): OutboxMessage {
  const payload: RubricJobMessage = { kind: 'rubric', jobId, batchId, attempt: 1, scope };
  return {
    exchange: Topology.jobsExchange,
    routingKey: Topology.jobsRoutingKey,
    messageId: jobId,
    payload,
  };
}

export function resultApprovedMessage(event: EvaluationResultApprovedEvent): OutboxMessage {
  return {
    exchange: Topology.domainExchange,
    routingKey: EVALUATION_RESULT_APPROVED,
    messageId: event.eventId,
    payload: event,
  };
}

export interface OutboxRelay {
  start(): void;
  /** Publish soon (call after committing new outbox rows) instead of waiting for the next tick. */
  kick(): void;
  /** Runs one pass now; returns how many messages were published. Used by tests. */
  flush(): Promise<number>;
  stop(): Promise<void>;
}

export interface OutboxRelayOptions {
  pool: Pool;
  publisher: MessagePublisher;
  logger: Logger;
  intervalMs?: number;
  batchSize?: number;
  /** Published rows are kept this long for debugging, then deleted. */
  retentionHours?: number;
}

/**
 * Publishes outbox rows in id order. Rows are claimed with FOR UPDATE SKIP LOCKED, so several API
 * replicas can run relays without publishing the same row twice in parallel. Delivery is
 * at-least-once (a crash between publish and commit re-publishes); consumers are idempotent.
 */
export function createOutboxRelay(options: OutboxRelayOptions): OutboxRelay {
  const { pool, publisher, logger } = options;
  const intervalMs = options.intervalMs ?? 1_000;
  const batchSize = options.batchSize ?? 100;
  const retentionHours = options.retentionHours ?? 72;

  let timer: NodeJS.Timeout | undefined;
  let running: Promise<number> | null = null;
  let again = false;
  let passes = 0;

  async function pass(): Promise<number> {
    if (!publisher.isConnected()) return 0;
    return withTransaction(pool, async (tx) => {
      const { rows } = await tx.query<{
        id: string;
        exchange: string;
        routing_key: string;
        message_id: string;
        payload: unknown;
      }>(
        `SELECT id, exchange, routing_key, message_id, payload FROM outbox
         WHERE published_at IS NULL ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED`,
        [batchSize],
      );

      const published: string[] = [];
      for (const row of rows) {
        try {
          await publisher.publish(row.exchange, row.routing_key, row.payload, {
            messageId: row.message_id,
          });
          published.push(row.id);
        } catch (error) {
          // Keep order: stop at the first failure and try again on the next pass.
          await tx.query(
            'UPDATE outbox SET attempts = attempts + 1, last_error = $2 WHERE id = $1',
            [row.id, (error instanceof Error ? error.message : String(error)).slice(0, 500)],
          );
          logger.warn({ err: error, outboxId: row.id }, 'outbox publish failed; will retry');
          break;
        }
      }
      if (published.length > 0) {
        await tx.query('UPDATE outbox SET published_at = now() WHERE id = ANY($1::bigint[])', [
          published,
        ]);
      }
      if (++passes % 600 === 0) {
        await tx.query(
          `DELETE FROM outbox WHERE published_at < now() - make_interval(hours => $1)`,
          [retentionHours],
        );
      }
      return published.length;
    });
  }

  function run(): Promise<number> {
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      let total = 0;
      try {
        do {
          again = false;
          const n = await pass();
          total += n;
          if (n === batchSize) again = true; // more waiting
        } while (again);
      } catch (error) {
        logger.error({ err: error }, 'outbox relay pass failed');
      } finally {
        running = null;
      }
      return total;
    })();
    return running;
  }

  return {
    start() {
      timer ??= setInterval(() => void run(), intervalMs);
      timer.unref();
    },
    kick() {
      void run();
    },
    flush: run,
    async stop() {
      clearInterval(timer);
      timer = undefined;
      await running;
    },
  };
}
