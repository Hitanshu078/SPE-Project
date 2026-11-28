import { Router } from 'express';

/**
 * Versioned API router, mounted at /api/v1. Feature routers (auth, users) are added in later
 * milestones.
 */
export function createApiRouter(): Router {
  const router = Router();

  // API responses carry tokens and personal data: never let browsers or proxies cache them.
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  return router;
}
