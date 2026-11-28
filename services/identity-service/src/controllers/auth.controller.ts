import type { RequestHandler } from 'express';
import type { AuthService } from '../services/auth.service.js';
import { sendSuccess } from '../utils/http.js';
import type { RegisterInput } from '../validators/auth.validators.js';

/** Thin HTTP adapters: translate requests into service calls and results into responses. */
export function createAuthController(authService: AuthService) {
  const register: RequestHandler = async (req, res) => {
    // Already validated and normalised by validateBody(registerSchema).
    const user = await authService.register(req.body as RegisterInput);
    sendSuccess(res, 201, { user }, 'Registration successful');
  };

  return { register };
}
