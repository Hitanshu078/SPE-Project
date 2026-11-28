import express, { type Express } from 'express';
import type { AppConfig } from './config/env.js';
import { createHealthRouter } from './routes/health.routes.js';
import type { Logger } from './utils/logger.js';

export interface AppDependencies {
  config: AppConfig;
  logger: Logger;
}

/**
 * Builds the Express application without binding a port, so tests can drive it with Supertest.
 * Security middleware, error handling and API routes are added in later milestones.
 */
export function createApp(_deps: AppDependencies): Express {
  const app = express();

  app.disable('x-powered-by');
  app.use(express.json({ limit: '100kb' }));

  app.use('/health', createHealthRouter());

  return app;
}
