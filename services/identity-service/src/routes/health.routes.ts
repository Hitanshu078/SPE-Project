import { ErrorCode } from '@yoursarthi/contracts';
import { Router } from 'express';
import { AppError } from '../utils/errors.js';
import { sendSuccess } from '../utils/http.js';
import type { Logger } from '../utils/logger.js';

export interface HealthDependencies {
  /** Resolves when PostgreSQL is reachable; rejects otherwise. */
  checkDatabase: () => Promise<void>;
  /** True once graceful shutdown has begun. */
  isShuttingDown: () => boolean;
  logger: Logger;
}

/**
 * Health probes (used later by Kubernetes).
 *
 * - Liveness asks "is the process alive?" and must NOT depend on PostgreSQL. Otherwise a database
 *   outage would make Kubernetes restart every healthy pod, turning one failure into many.
 * - Readiness asks "should this pod receive traffic?". It fails while PostgreSQL is unreachable
 *   and during graceful shutdown, so the load balancer stops routing here before the pod exits.
 */
export function createHealthRouter(deps: HealthDependencies): Router {
  const router = Router();

  router.get('/live', (_req, res) => {
    sendSuccess(
      res,
      200,
      { status: 'ok', uptimeSeconds: Math.floor(process.uptime()) },
      'Service is alive',
    );
  });

  router.get('/ready', async (_req, res) => {
    if (deps.isShuttingDown()) {
      throw new AppError(503, ErrorCode.SHUTTING_DOWN, 'Service is shutting down');
    }

    try {
      await deps.checkDatabase();
    } catch (error) {
      // Health requests are excluded from request logging, so record the cause here.
      deps.logger.warn({ err: error }, 'readiness check failed: database unavailable');
      throw new AppError(503, ErrorCode.SERVICE_NOT_READY, 'Service is not ready', {
        details: { database: 'down' },
        cause: error,
      });
    }

    sendSuccess(res, 200, { status: 'ready', checks: { database: 'up' } }, 'Service is ready');
  });

  return router;
}
