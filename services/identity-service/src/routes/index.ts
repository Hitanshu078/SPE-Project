import { Router } from 'express';
import type { AppConfig } from '../config/env.js';
import type { AuthService } from '../services/auth.service.js';
import { createAuthRouter } from './auth.routes.js';

export interface ApiRouterDependencies {
  config: AppConfig;
  authService: AuthService;
}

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
