import { createLogger, createPool, loadConfigOrExit, pingDatabase } from '@yoursarthi/common';
import { createApp } from './app.js';
import { parseConfig } from './config/env.js';

const SHUTDOWN_TIMEOUT_MS = 10_000;

const config = loadConfigOrExit(() => parseConfig(process.env));
const logger = createLogger({
  name: 'assessment-service',
  level: config.logLevel,
  pretty: config.nodeEnv === 'development',
});
const pool = createPool(
  { url: config.database.url, max: config.database.poolMax, applicationName: 'assessment-service' },
  logger,
);

let shuttingDown = false;
const app = createApp({ config, logger, pool, isShuttingDown: () => shuttingDown });

const server = app.listen(config.port, () => {
  logger.info({ port: config.port, env: config.nodeEnv }, 'assessment-service listening');
  // Informational only: /health/ready reports 503 until PostgreSQL becomes reachable.
  pingDatabase(pool, 5_000).then(
    () => {
      logger.info('PostgreSQL connection verified');
    },
    (error: unknown) => {
      logger.warn({ err: error }, 'PostgreSQL is not reachable yet; /health/ready will report 503');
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

  // Finish in-flight requests first; only then close the pool they may still need.
  server.close((closeError) => {
    pool.end().then(
      () => {
        if (closeError) logger.error({ err: closeError }, 'error while closing HTTP server');
        logger.info('shutdown complete');
        process.exit(closeError ? 1 : 0);
      },
      (poolError: unknown) => {
        logger.error({ err: poolError }, 'error while closing database pool');
        process.exit(1);
      },
    );
  });
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
