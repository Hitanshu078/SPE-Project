import { createAccessTokenVerifier, createServiceMetrics } from '@yoursarthi/common';
import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import type { AppConfig } from './config/env.js';
import { pingDatabase, type Pool } from './db/pool.js';
import { createErrorHandler, notFoundHandler } from './middleware/error-handler.js';
import { createRequestLogger, REQUEST_ID_HEADER } from './middleware/request-logger.js';
import type { KeyStore } from './keys/key-store.js';
import { createHealthRouter } from './routes/health.routes.js';
import { createApiRouter } from './routes/index.js';
import { createJwksRouter } from './routes/jwks.routes.js';
import { createAuthService } from './services/auth.service.js';
import { createTokenService } from './services/token.service.js';
import { createUsersService } from './services/users.service.js';
import type { Logger } from './utils/logger.js';

const READINESS_DB_TIMEOUT_MS = 2_000;

export interface AppDependencies {
  config: AppConfig;
  logger: Logger;
  pool: Pool;
  keyStore: KeyStore;
  /** Set by server.ts during graceful shutdown; defaults to "never" (e.g. in tests). */
  isShuttingDown?: () => boolean;
}

/**
 * Builds the Express application without binding a port, so tests can drive it with Supertest.
 * Middleware order matters: request id/logging first, then security headers and CORS, then body
 * parsing, routes, and finally the 404 and error handlers.
 */
export function createApp(deps: AppDependencies): Express {
  const { config, logger } = deps;

  const tokenService = createTokenService({ keyStore: deps.keyStore, jwt: config.jwt });
  const authService = createAuthService({
    pool: deps.pool,
    tokenService,
    refreshTokenTtlSeconds: config.jwt.refreshTokenTtlSeconds,
    logger,
  });
  // The Identity Service verifies its own access tokens with the same shared verifier as every
  // other service, reading its in-memory JWKS instead of fetching it over HTTP.
  const accessTokenVerifier = createAccessTokenVerifier({
    issuer: config.jwt.issuer,
    audience: config.jwt.audience,
    keys: { jwks: deps.keyStore.jwks },
  });

  const metrics = createServiceMetrics('identity-service');

  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);

  app.use(createRequestLogger(logger));
  app.use(metrics.httpMetrics);
  app.use(helmet());
  app.use(
    cors({
      origin: config.corsOrigins,
      // Needed for the HttpOnly refresh-token cookie (M5).
      credentials: true,
      methods: ['GET', 'POST', 'PATCH', 'DELETE'],
      allowedHeaders: ['Content-Type', 'Authorization', REQUEST_ID_HEADER],
      exposedHeaders: [REQUEST_ID_HEADER, 'RateLimit', 'RateLimit-Policy', 'Retry-After'],
      maxAge: 600,
    }),
  );
  app.use(express.json({ limit: '100kb' }));

  app.use(
    '/health',
    createHealthRouter({
      checkDatabase: () => pingDatabase(deps.pool, READINESS_DB_TIMEOUT_MS),
      isShuttingDown: deps.isShuttingDown ?? (() => false),
      logger,
    }),
  );
  // Scraped by Prometheus inside the cluster; the ingress only routes /api here.
  app.get('/metrics', metrics.metricsHandler);
  app.use(createJwksRouter(deps.keyStore));
  app.use(
    '/api/v1',
    createApiRouter({
      config,
      authService,
      usersService: createUsersService({ pool: deps.pool }),
      accessTokenVerifier,
    }),
  );

  app.use(notFoundHandler);
  app.use(createErrorHandler({ exposeInternalErrors: config.nodeEnv === 'development' }));

  return app;
}
