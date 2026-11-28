import { authenticate, type AccessTokenVerifier } from '@yoursarthi/common';
import cookieParser from 'cookie-parser';
import { Router } from 'express';
import type { AppConfig } from '../config/env.js';
import { createAuthController } from '../controllers/auth.controller.js';
import { createRateLimiter } from '../middleware/rate-limit.js';
import { requireJsonContentType } from '../middleware/require-json.js';
import { validateBody } from '../middleware/validate.js';
import type { AuthService } from '../services/auth.service.js';
import { loginSchema, registerSchema } from '../validators/auth.validators.js';

export interface AuthRouterDependencies {
  config: AppConfig;
  authService: AuthService;
  accessTokenVerifier: AccessTokenVerifier;
}

export function createAuthRouter(deps: AuthRouterDependencies): Router {
  const { config } = deps;
  const router = Router();
  const controller = createAuthController(deps.authService, config);
  const { windowSeconds, authMax, loginEmailMax } = config.rateLimit;

  // Cookies are parsed only here: the refresh cookie is scoped to /api/v1/auth anyway.
  router.use(cookieParser());

  // Separate counters per endpoint, so heavy use of one cannot lock out the other. Limiters run
  // before validation, so malformed requests count too.
  const registerLimiter = createRateLimiter({ windowSeconds, limit: authMax });
  const loginIpLimiter = createRateLimiter({ windowSeconds, limit: authMax });
  // Per account, across all IPs: stops credential stuffing against one email from many
  // addresses. Only failures count, so a user who logs in successfully is never throttled.
  // Runs after validation, so the key is the normalised email.
  const loginEmailLimiter = createRateLimiter({
    windowSeconds,
    limit: loginEmailMax,
    countOnlyFailures: true,
    key: (req) => `email:${String((req.body as { email?: unknown }).email)}`,
  });

  router.post('/register', registerLimiter, validateBody(registerSchema), controller.register);
  router.post(
    '/login',
    loginIpLimiter,
    validateBody(loginSchema),
    loginEmailLimiter,
    controller.login,
  );
  // Not rate-limited: refresh tokens are 256-bit random values (unguessable), and legitimate
  // clients refresh often; on a shared campus IP a per-IP limit would log out whole classes.
  router.post('/refresh', requireJsonContentType, controller.refresh);
  router.post('/logout', requireJsonContentType, controller.logout);
  router.post('/logout-all', authenticate(deps.accessTokenVerifier), controller.logoutAll);

  return router;
}
