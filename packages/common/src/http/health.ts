import { ErrorCode } from '@yoursarthi/contracts';
import { Router } from 'express';
import type { Logger } from 'pino';
import { AppError } from '../app-error.js';
import { sendSuccess } from './respond.js';

export interface HealthCheck {
  /** Resolves when the dependency is reachable; rejects otherwise. */
  check: () => Promise<void>;
  /**
   * Required checks gate readiness. Optional ones are only reported, for dependencies the
   * service can live without for a while (e.g. the message broker, behind an outbox).
   */
  required: boolean;
}

export interface HealthDependencies {
  checks: Record<string, HealthCheck>;
  /** True once graceful shutdown has begun. */
  isShuttingDown: () => boolean;
  logger: Logger;
}

/**
 * Kubernetes probes.
 *
 * - Liveness ("is the process alive?") never depends on other systems. Otherwise one database
 *   outage would make Kubernetes restart every healthy pod.
 * - Readiness ("should this pod get traffic?") fails while a required dependency is unreachable
 *   and during graceful shutdown, so traffic stops before the pod exits.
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

    const results = await Promise.all(
      Object.entries(deps.checks).map(async ([name, { check, required }]) => {
        try {
          await check();
          return { name, up: true, required };
        } catch (error) {
          // Health requests are excluded from request logging, so record the cause here.
          deps.logger.warn({ err: error, dependency: name }, 'health check failed');
          return { name, up: false, required };
        }
      }),
    );
    const checks = Object.fromEntries(results.map((r) => [r.name, r.up ? 'up' : 'down']));

    if (results.some((r) => r.required && !r.up)) {
      throw new AppError(503, ErrorCode.SERVICE_NOT_READY, 'Service is not ready', {
        details: checks,
      });
    }
    sendSuccess(res, 200, { status: 'ready', checks }, 'Service is ready');
  });

  return router;
}
