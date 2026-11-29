import { AppError, assertTestDatabaseUrl, createLogger } from '@yoursarthi/common';
import { ErrorCode, type PaperSnapshot } from '@yoursarthi/contracts';
import pg from 'pg';
import { createApp } from '../../src/app.js';
import type { AssessmentClient } from '../../src/clients/assessment-client.js';
import { parseConfig } from '../../src/config/env.js';
import { createEvaluationMetrics } from '../../src/metrics.js';
import type { MessagePublisher, PublishOptions } from '../../src/queue/broker.js';
import { createOutboxRelay } from '../../src/queue/outbox.js';
import { createMemoryObjectStore } from '../../src/storage/memory-store.js';
import { validEnv } from './env.js';
import { snapshot as defaultSnapshot } from './fixtures.js';
import { testVerifier } from './tokens.js';

export const testConfig = parseConfig(validEnv());
export const testLogger = createLogger({ name: 'evaluation-service', level: 'silent' });

export function testDatabaseUrl(): string {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) {
    throw new Error(
      'TEST_DATABASE_URL is not set. Add it to services/evaluation-service/.env (see .env.example).',
    );
  }
  assertTestDatabaseUrl(url);
  return url;
}

export function createTestPool(): pg.Pool {
  return new pg.Pool({ connectionString: testDatabaseUrl(), max: 5 });
}

export async function resetDatabase(pool: pg.Pool): Promise<void> {
  await pool.query(
    'TRUNCATE TABLE outbox, review_events, sheet_results, sheets, batches RESTART IDENTITY CASCADE',
  );
}

export interface Published {
  kind: 'publish' | 'queue';
  target: string;
  routingKey: string;
  payload: unknown;
  options: PublishOptions;
}

/** Records messages instead of talking to RabbitMQ. Set `connected = false` to simulate an outage. */
export function createFakePublisher(): MessagePublisher & {
  messages: Published[];
  connected: boolean;
  failNext: number;
} {
  const fake = {
    messages: [] as Published[],
    connected: true,
    failNext: 0,
    publish(exchange: string, routingKey: string, payload: unknown, options: PublishOptions) {
      if (fake.failNext > 0) {
        fake.failNext--;
        return Promise.reject(new Error('broker unavailable'));
      }
      fake.messages.push({ kind: 'publish', target: exchange, routingKey, payload, options });
      return Promise.resolve();
    },
    sendToQueue(queue: string, payload: unknown, options: PublishOptions) {
      fake.messages.push({ kind: 'queue', target: queue, routingKey: queue, payload, options });
      return Promise.resolve();
    },
    isConnected: () => fake.connected,
  };
  return fake;
}

/** Hands out the given snapshot, or fails like the real client would. */
export function createFakeAssessment(): AssessmentClient & {
  snapshots: Map<string, PaperSnapshot>;
  tokens: string[];
} {
  const snapshots = new Map([[defaultSnapshot.paperId, defaultSnapshot]]);
  const tokens: string[] = [];
  return {
    snapshots,
    tokens,
    getSnapshot(paperId, token) {
      tokens.push(token);
      const found = snapshots.get(paperId);
      return found
        ? Promise.resolve(found)
        : Promise.reject(new AppError(409, ErrorCode.PAPER_NOT_APPROVED, 'not approved'));
    },
  };
}

export function buildTestContext(pool: pg.Pool) {
  const publisher = createFakePublisher();
  const store = createMemoryObjectStore();
  const assessment = createFakeAssessment();
  const relay = createOutboxRelay({ pool, publisher, logger: testLogger });
  const metrics = createEvaluationMetrics('evaluation-service');
  const { app, evaluation } = createApp({
    config: testConfig,
    logger: testLogger,
    pool,
    store,
    relay,
    metrics,
    assessment,
    accessTokenVerifier: testVerifier,
    brokerPing: () => (publisher.connected ? Promise.resolve() : Promise.reject(new Error('down'))),
  });
  return { app, evaluation, publisher, store, assessment, relay, metrics };
}
