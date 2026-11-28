import { Router } from 'express';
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
    res.status(200).json({
      success: true,
      data: { status: 'ok', uptimeSeconds: Math.floor(process.uptime()) },
      message: 'Service is alive',
    });
  });

  router.get('/ready', async (_req, res) => {
    if (deps.isShuttingDown()) {
      res.status(503).json({
        success: false,
        error: { code: 'SHUTTING_DOWN', message: 'Service is shutting down' },
      });
      return;
    }

    try {
      await deps.checkDatabase();
    } catch (error) {
      // Log the cause for operators; never send internal error details to clients.
      deps.logger.warn({ err: error }, 'readiness check failed: database unavailable');
      res.status(503).json({
        success: false,
        error: {
          code: 'SERVICE_NOT_READY',
          message: 'Service is not ready',
          details: { database: 'down' },
        },
      });
      return;
    }

    res.status(200).json({
      success: true,
      data: { status: 'ready', checks: { database: 'up' } },
      message: 'Service is ready',
    });
  });

  return router;
}
