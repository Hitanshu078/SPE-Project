import { Router } from 'express';
import type { UsersService } from '../services/users.service.js';
import { createAuthRouter, type AuthRouterDependencies } from './auth.routes.js';
import { createRbacDemoRouter } from './rbac-demo.routes.js';
import { createUsersRouter } from './users.routes.js';

export interface ApiRouterDependencies extends AuthRouterDependencies {
  usersService: UsersService;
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
  router.use('/users', createUsersRouter(deps));
  router.use('/rbac-demo', createRbacDemoRouter(deps));

  return router;
}
