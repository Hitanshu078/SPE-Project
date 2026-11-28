import { Router } from 'express';
import { createAuthRouter, type AuthRouterDependencies } from './auth.routes.js';

export type ApiRouterDependencies = AuthRouterDependencies;

/** Versioned API router, mounted at /api/v1. */
export function createApiRouter(deps: ApiRouterDependencies): Router {
  const router = Router();

  // API responses carry tokens and personal data: never let browsers or proxies cache them.
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  router.use('/auth', createAuthRouter(deps));

  return router;
}
