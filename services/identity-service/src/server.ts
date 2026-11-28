import { createApp } from './app.js';
import {
  ConfigError,
  parseConfig,
  productionConfigWarnings,
  type AppConfig,
} from './config/env.js';
import { createPool, pingDatabase } from './db/pool.js';
import { KeyStoreError, loadKeyStore, type KeyStore } from './keys/key-store.js';
import { createLogger } from './utils/logger.js';

const SHUTDOWN_TIMEOUT_MS = 10_000;

function loadConfigOrExit(): AppConfig {
  try {
    return parseConfig(process.env);
  } catch (error) {
    if (error instanceof ConfigError) {
      // The logger depends on config, so report configuration errors directly and fail fast.
      process.stderr.write(`${error.message}\n`);
      process.exit(1);
    }
    throw error;
  }
}

/** Missing or invalid signing keys are fatal: the service cannot issue or verify tokens. */
async function loadKeyStoreOrExit(jwt: AppConfig['jwt']): Promise<KeyStore> {
  try {
    return await loadKeyStore(jwt);
  } catch (error) {
    if (error instanceof KeyStoreError) {
      process.stderr.write(`Invalid JWT key configuration: ${error.message}\n`);
      process.exit(1);
    }
    throw error;
  }
}

const config = loadConfigOrExit();
const keyStore = await loadKeyStoreOrExit(config.jwt);
const logger = createLogger(config);
for (const warning of productionConfigWarnings(config)) {
  logger.warn(`insecure configuration: ${warning}`);
}
const pool = createPool(config.database, logger);

let shuttingDown = false;
const app = createApp({ config, logger, pool, keyStore, isShuttingDown: () => shuttingDown });

const server = app.listen(config.port, () => {
  logger.info(
    {
      port: config.port,
      env: config.nodeEnv,
      signingKeyId: keyStore.signingKey.kid,
      publishedKeyIds: keyStore.jwks.keys.map((k) => k.kid),
    },
    'identity-service listening',
  );

  // Informational only: the process keeps running without the database and reports "not ready"
  // through /health/ready until PostgreSQL becomes reachable.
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

  // 1. Stop accepting connections and let in-flight requests finish.
  // 2. Only then close the database pool, since those requests may still need it.
  server.close((closeError) => {
    pool.end().then(
      () => {
        if (closeError) {
          logger.error({ err: closeError }, 'error while closing HTTP server');
          process.exit(1);
        }
        logger.info('shutdown complete');
        process.exit(0);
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
