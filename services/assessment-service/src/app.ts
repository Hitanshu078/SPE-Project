import {
  createAccessTokenVerifier,
  createErrorHandler,
  createHealthRouter,
  createRequestLogger,
  createServiceMetrics,
  notFoundHandler,
  pingDatabase,
  REQUEST_ID_HEADER,
  type AccessTokenVerifier,
  type Logger,
  type Pool,
} from '@yoursarthi/common';
import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import type { AppConfig } from './config/env.js';
import { createAssessmentRouter } from './routes/assessment.routes.js';
import { createPapersService } from './services/papers.service.js';
import { createQuestionsService } from './services/questions.service.js';

const READINESS_DB_TIMEOUT_MS = 2_000;

export interface AppDependencies {
  config: AppConfig;
  logger: Logger;
  pool: Pool;
  /** Defaults to one that fetches the Identity Service's JWKS; tests pass a local one. */
  accessTokenVerifier?: AccessTokenVerifier;
  /** Set by server.ts during graceful shutdown. */
  isShuttingDown?: () => boolean;
}

/** Builds the Express application without binding a port, so tests can drive it with Supertest. */
export function createApp(deps: AppDependencies): Express {
  const { config, logger, pool } = deps;
  const accessTokenVerifier =
    deps.accessTokenVerifier ??
    createAccessTokenVerifier({
      issuer: config.auth.issuer,
      audience: config.auth.audience,
      keys: { jwksUrl: config.auth.jwksUrl },
    });
  const metrics = createServiceMetrics('assessment-service');

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);

  app.use(createRequestLogger(logger));
  app.use(metrics.httpMetrics);
  app.use(helmet());
  app.use(
    cors({
      origin: config.corsOrigins,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
      allowedHeaders: ['Content-Type', 'Authorization', REQUEST_ID_HEADER],
      exposedHeaders: [REQUEST_ID_HEADER],
      maxAge: 600,
    }),
  );
  app.use(express.json({ limit: '256kb' }));

  app.use(
    '/health',
    createHealthRouter({
      checks: {
        database: { check: () => pingDatabase(pool, READINESS_DB_TIMEOUT_MS), required: true },
      },
      isShuttingDown: deps.isShuttingDown ?? (() => false),
      logger,
    }),
  );
  app.get('/metrics', metrics.metricsHandler);

  app.use(
    '/api/v1/assessment',
    createAssessmentRouter({
      accessTokenVerifier,
      questionsService: createQuestionsService({ pool }),
      papersService: createPapersService({ pool }),
    }),
  );

  app.use(notFoundHandler);
  app.use(createErrorHandler({ exposeInternalErrors: config.nodeEnv === 'development' }));
  return app;
}
