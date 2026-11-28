import express, { type Express } from 'express';
import type { AppConfig } from './config/env.js';
import { pingDatabase, type Pool } from './db/pool.js';
import { createHealthRouter } from './routes/health.routes.js';
import type { Logger } from './utils/logger.js';

const READINESS_DB_TIMEOUT_MS = 2_000;

export interface AppDependencies {
  config: AppConfig;
  logger: Logger;
  pool: Pool;
  /** Set by server.ts during graceful shutdown; defaults to "never" (e.g. in tests). */
  isShuttingDown?: () => boolean;
}

/**
 * Builds the Express application without binding a port, so tests can drive it with Supertest.
 * Security middleware, error handling and API routes are added in later milestones.
 */
export function createApp(deps: AppDependencies): Express {
  const app = express();

  app.disable('x-powered-by');
  app.use(express.json({ limit: '100kb' }));

  app.use(
    '/health',
    createHealthRouter({
      checkDatabase: () => pingDatabase(deps.pool, READINESS_DB_TIMEOUT_MS),
      isShuttingDown: deps.isShuttingDown ?? (() => false),
      logger: deps.logger,
    }),
  );

  return app;
}
