import { Router } from 'express';

/**
 * Health probes (used later by Kubernetes).
 * Liveness answers "is the process alive?" and must NOT depend on PostgreSQL, otherwise a
 * database outage would make Kubernetes restart every healthy pod. Readiness (M1) checks the DB.
 */
export function createHealthRouter(): Router {
  const router = Router();

  router.get('/live', (_req, res) => {
    res.status(200).json({
      success: true,
      data: { status: 'ok', uptimeSeconds: Math.floor(process.uptime()) },
      message: 'Service is alive',
    });
  });

  return router;
}
