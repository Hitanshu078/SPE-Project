import {
  createAccessTokenVerifier,
  createErrorHandler,
  createHealthRouter,
  createRequestLogger,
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
import { createAssessmentClient, type AssessmentClient } from './clients/assessment-client.js';
import { permissiveRoster, type RosterProvider } from './clients/roster.js';
import type { AppConfig } from './config/env.js';
import type { EvaluationMetrics } from './metrics.js';
import type { OutboxRelay } from './queue/outbox.js';
import { createEvaluationRouter } from './routes/evaluation.routes.js';
import { createEvaluationService, type EvaluationService } from './services/evaluation.service.js';
import type { ObjectStore } from './storage/object-store.js';

export interface AppDependencies {
  config: AppConfig;
  logger: Logger;
  pool: Pool;
  store: ObjectStore;
  relay: OutboxRelay;
  metrics: EvaluationMetrics;
  /** Broker health for /health/ready (reported, not required: the outbox covers outages). */
  brokerPing: () => Promise<void>;
  accessTokenVerifier?: AccessTokenVerifier;
  assessment?: AssessmentClient;
  roster?: RosterProvider;
  isShuttingDown?: () => boolean;
}

export interface EvaluationApp {
  app: Express;
  evaluation: EvaluationService;
  accessTokenVerifier: AccessTokenVerifier;
}

/** Builds the Express application without binding a port, so tests can drive it with Supertest. */
export function createApp(deps: AppDependencies): EvaluationApp {
  const { config, logger, pool } = deps;
  const accessTokenVerifier =
    deps.accessTokenVerifier ??
    createAccessTokenVerifier({
      issuer: config.auth.issuer,
      audience: config.auth.audience,
      keys: { jwksUrl: config.auth.jwksUrl },
    });
  const evaluation = createEvaluationService({
    pool,
    store: deps.store,
    assessment:
      deps.assessment ??
      createAssessmentClient({
        baseUrl: config.assessment.baseUrl,
        timeoutMs: config.assessment.timeoutMs,
      }),
    roster: deps.roster ?? permissiveRoster,
    relay: deps.relay,
    logger,
  });

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);

  app.use(createRequestLogger(logger));
  app.use(deps.metrics.httpMetrics);
  app.use(helmet());
  app.use(
    cors({
      origin: config.corsOrigins,
      methods: ['GET', 'POST', 'PATCH', 'DELETE'],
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
        database: { check: () => pingDatabase(pool, 2_000), required: true },
        // Uploads need storage, so it gates readiness.
        objectStorage: { check: () => deps.store.ping(), required: true },
        // A broker outage only delays jobs (they wait in the outbox), so it does not.
        broker: { check: deps.brokerPing, required: false },
      },
      isShuttingDown: deps.isShuttingDown ?? (() => false),
      logger,
    }),
  );
  app.get('/metrics', deps.metrics.metricsHandler);

  app.use(
    '/api/v1/evaluations',
    createEvaluationRouter({ accessTokenVerifier, evaluation, uploads: config.uploads }),
  );

  app.use(notFoundHandler);
  app.use(createErrorHandler({ exposeInternalErrors: config.nodeEnv === 'development' }));
  return { app, evaluation, accessTokenVerifier };
}
