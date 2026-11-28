import { Router } from 'express';
import type { AppConfig } from '../config/env.js';
import { createAuthController } from '../controllers/auth.controller.js';
import { createRateLimiter } from '../middleware/rate-limit.js';
import { validateBody } from '../middleware/validate.js';
import type { AuthService } from '../services/auth.service.js';
import { registerSchema } from '../validators/auth.validators.js';

export function createAuthRouter(deps: { config: AppConfig; authService: AuthService }): Router {
  const router = Router();
  const controller = createAuthController(deps.authService);

  // Each credential endpoint gets its own counter, so heavy use of one cannot lock out the other.
  const registerLimiter = createRateLimiter({
    windowSeconds: deps.config.rateLimit.windowSeconds,
    limit: deps.config.rateLimit.authMax,
  });

  // The limiter runs before validation, so malformed requests count towards the limit too.
  router.post('/register', registerLimiter, validateBody(registerSchema), controller.register);

  return router;
}
