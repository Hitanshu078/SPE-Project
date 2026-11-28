import {
  authenticate,
  authorizeRoles,
  requireAuth,
  type AccessTokenVerifier,
} from '@yoursarthi/common';
import { Role } from '@yoursarthi/contracts';
import { Router } from 'express';
import { sendSuccess } from '../utils/http.js';

/**
 * Demonstration route for role-based access control, showing the pattern every future service
 * will copy: authenticate, then authorizeRoles, then the handler. No business logic here.
 */
export function createRbacDemoRouter(deps: { accessTokenVerifier: AccessTokenVerifier }): Router {
  const router = Router();

  router.get(
    '/staff',
    authenticate(deps.accessTokenVerifier),
    authorizeRoles(Role.ADMIN, Role.FACULTY),
    (req, res) => {
      const { sub, role } = requireAuth(req);
      sendSuccess(
        res,
        200,
        { allowedRoles: [Role.ADMIN, Role.FACULTY], caller: { id: sub, role } },
        'Access granted to staff-only resource',
      );
    },
  );

  return router;
}
