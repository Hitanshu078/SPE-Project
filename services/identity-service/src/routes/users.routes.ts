import { authenticate, authorizeRoles, type AccessTokenVerifier } from '@yoursarthi/common';
import { Role } from '@yoursarthi/contracts';
import { Router } from 'express';
import { createUsersController } from '../controllers/users.controller.js';
import { validateQuery } from '../middleware/validate.js';
import type { UsersService } from '../services/users.service.js';
import { listUsersQuerySchema } from '../validators/users.validators.js';

export function createUsersRouter(deps: {
  usersService: UsersService;
  accessTokenVerifier: AccessTokenVerifier;
}): Router {
  const router = Router();
  const controller = createUsersController(deps.usersService);

  // Every route in this router requires a valid access token.
  router.use(authenticate(deps.accessTokenVerifier));

  router.get('/me', controller.me);
  router.get('/', authorizeRoles(Role.ADMIN), validateQuery(listUsersQuerySchema), controller.list);

  return router;
}
