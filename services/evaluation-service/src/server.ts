/**
 * Evaluation API: batches, uploads, faculty review, the outbox relay and Socket.io progress.
 * The grading itself happens in the worker (src/worker.ts), scaled separately by KEDA.
 */
import { createServer } from 'node:http';
import {
  createAccessTokenVerifier,
  createLogger,
  createPool,
  loadConfigOrExit,
  pingDatabase,
} from '@yoursarthi/common';
import { createApp } from './app.js';
import { parseConfig } from './config/env.js';
import { createEvaluationMetrics } from './metrics.js';
import { createBroker } from './queue/broker.js';
import { createOutboxRelay } from './queue/outbox.js';
import { createProgressHub } from './realtime/progress.js';
import type { EvaluationService } from './services/evaluation.service.js';
import { createS3ObjectStore } from './storage/object-store.js';

const SHUTDOWN_TIMEOUT_MS = 15_000;

const config = loadConfigOrExit(() => parseConfig(process.env, 'api'));
const logger = createLogger({
  name: 'evaluation-service',
  level: config.logLevel,
  pretty: config.nodeEnv === 'development',
});
const pool = createPool(
  { url: config.database.url, max: config.database.poolMax, applicationName: 'evaluation-service' },
  logger,
);
const metrics = createEvaluationMetrics('evaluation-service');
const store = createS3ObjectStore(config.s3);
const accessTokenVerifier = createAccessTokenVerifier({
  issuer: config.auth.issuer,
  audience: config.auth.audience,
  keys: { jwksUrl: config.auth.jwksUrl },
});

// Construction order: hub → broker (its setup starts the hub's progress consumer) → relay → app.
// The hub's access check needs the service, which only exists once the app is built.
const services: { evaluation?: EvaluationService } = {};
const hub = createProgressHub({
  verifier: accessTokenVerifier,
  canAccessBatch: (user, batchId) =>
    services.evaluation
      ? services.evaluation.canAccessBatch(user, batchId)
      : Promise.resolve(false),
  corsOrigins: config.corsOrigins,
  logger,
});
const broker = createBroker({
  url: config.amqp.url,
  connectionName: `evaluation-service@${process.env.HOSTNAME ?? String(process.pid)}`,
  retryDelayMs: config.amqp.retryDelayMs,
  logger,
  setup: (channel) => hub.setupConsumer(channel),
});
const relay = createOutboxRelay({ pool, publisher: broker, logger });

let shuttingDown = false;
const built = createApp({
  config,
  logger,
  pool,
  store,
  relay,
  metrics,
  accessTokenVerifier,
  brokerPing: () => broker.ping(),
  isShuttingDown: () => shuttingDown,
});
services.evaluation = built.evaluation;

const server = createServer(built.app);
hub.attach(server);

server.listen(config.port, () => {
  logger.info({ port: config.port, env: config.nodeEnv }, 'evaluation-service listening');
  relay.start();
  pingDatabase(pool, 5_000).catch((error: unknown) => {
    logger.warn({ err: error }, 'PostgreSQL is not reachable yet; /health/ready will report 503');
  });
  // Local convenience: create the bucket on first start (no-op if it exists).
  store.ensureBucket().then(
    () => {
      logger.info({ bucket: config.s3.bucket }, 'object storage bucket ready');
    },
    (error: unknown) => {
      logger.warn(
        { err: error },
        'object storage is not reachable yet; uploads will fail until it is',
      );
    },
  );
});

server.on('error', (error) => {
  logger.fatal({ err: error }, 'HTTP server failed to start');
  process.exit(1);
});

function shutdown(signal: NodeJS.Signals): void {
  if (shuttingDown) return;
  shuttingDown = true; // readiness now returns 503
  logger.info({ signal }, 'shutting down gracefully');
  const forceExit = setTimeout(() => {
    logger.error('graceful shutdown timed out; forcing exit');
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  forceExit.unref();

  void (async () => {
    await hub.close(); // also closes the HTTP server
    await relay.stop();
    await broker.close().catch(() => undefined);
    await pool.end().catch(() => undefined);
    logger.info('shutdown complete');
    process.exit(0);
  })();
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
