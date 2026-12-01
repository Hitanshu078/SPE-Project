/**
 * Evaluation worker: consumes eval.jobs.q, where each job either writes one batch's rubric or
 * grades one answer sheet. Same image as the API, different command (`node dist/worker.js`), its
 * own Deployment, scaled 0..N by KEDA on the queue depth. Serves /health/* and /metrics on WORKER_HEALTH_PORT (no public Service).
 */
import { createServer } from 'node:http';
import { createLogger, createPool, loadConfigOrExit, pingDatabase } from '@yoursarthi/common';
import { parseConfig } from './config/env.js';
import { createLlmProvider } from './llm/index.js';
import { createEvaluationMetrics } from './metrics.js';
import { createBroker } from './queue/broker.js';
import { createS3ObjectStore } from './storage/object-store.js';
import { startJobConsumer, type JobConsumer } from './worker/consumer.js';
import { processJob, type ProcessJobDependencies } from './worker/process-job.js';
import { processRubricJob } from './worker/process-rubric-job.js';

const config = loadConfigOrExit(() => parseConfig(process.env, 'worker'));
const logger = createLogger({
  name: 'evaluation-worker',
  level: config.logLevel,
  pretty: config.nodeEnv === 'development',
});
const pool = createPool(
  {
    url: config.database.url,
    max: Math.max(2, config.worker.concurrency + 1),
    applicationName: 'evaluation-worker',
  },
  logger,
);
const metrics = createEvaluationMetrics('evaluation-worker');
const store = createS3ObjectStore(config.s3);
const llm = createLlmProvider(config.llm);
const broker = createBroker({
  url: config.amqp.url,
  connectionName: `evaluation-worker@${process.env.HOSTNAME ?? process.pid}`,
  retryDelayMs: config.amqp.retryDelayMs,
  logger,
});

const state: { shuttingDown: boolean; consumer?: JobConsumer } = { shuttingDown: false };

// Minimal HTTP endpoint for probes and Prometheus scraping.
const health = createServer((req, res) => {
  const reply = (status: number, body: string, type = 'application/json') => {
    res.writeHead(status, { 'Content-Type': type }).end(body);
  };
  if (req.url === '/health/live') {
    reply(200, '{"status":"ok"}');
  } else if (req.url === '/health/ready') {
    const ready = !state.shuttingDown && broker.isConnected() && state.consumer !== undefined;
    reply(ready ? 200 : 503, JSON.stringify({ status: ready ? 'ready' : 'not ready' }));
  } else if (req.url === '/metrics') {
    void metrics.registry.metrics().then((text) => {
      reply(200, text, metrics.registry.contentType);
    });
  } else {
    reply(404, '{"status":"not found"}');
  }
});
health.listen(config.worker.healthPort, () => {
  logger.info({ port: config.worker.healthPort }, 'worker health endpoint listening');
});

logger.info(
  {
    provider: llm.name,
    model: llm.model,
    concurrency: config.worker.concurrency,
    maxAttempts: config.amqp.maxAttempts,
  },
  'evaluation worker starting',
);

pingDatabase(pool, 5_000).catch((error: unknown) => {
  logger.warn({ err: error }, 'PostgreSQL is not reachable yet');
});

const jobDeps: ProcessJobDependencies = {
  pool,
  store,
  llm,
  publisher: broker,
  logger,
  metrics,
  maxAttempts: config.amqp.maxAttempts,
  minConfidence: config.llm.minConfidence,
};

// One queue, two kinds of job: a batch's rubric (written once, before grading) and its sheets.
state.consumer = await startJobConsumer({
  broker,
  concurrency: config.worker.concurrency,
  logger,
  handle: (job, context) =>
    job.kind === 'rubric' ? processRubricJob(jobDeps, job) : processJob(jobDeps, job, context),
});

/**
 * SIGTERM (Kubernetes scale-down or rollout): stop consuming, let the current sheet finish and
 * be acked, then exit. terminationGracePeriodSeconds must exceed WORKER_SHUTDOWN_TIMEOUT.
 */
async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (state.shuttingDown) return;
  state.shuttingDown = true;
  logger.info(
    { signal, inFlight: state.consumer?.inFlight() ?? 0 },
    'worker shutting down gracefully',
  );
  await state.consumer?.drain(config.worker.shutdownTimeoutMs);
  await broker.close().catch(() => undefined);
  await pool.end().catch(() => undefined);
  health.close();
  logger.info('worker shutdown complete');
  process.exit(0);
}

process.on('SIGTERM', (s) => void shutdown(s));
process.on('SIGINT', (s) => void shutdown(s));
