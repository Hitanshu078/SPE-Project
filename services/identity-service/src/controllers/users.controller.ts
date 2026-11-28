import { requireAuth } from '@yoursarthi/common';
import type { RequestHandler } from 'express';
import { validatedQuery } from '../middleware/validate.js';
import type { UsersService } from '../services/users.service.js';
import { sendSuccess } from '../utils/http.js';
import { listUsersQuerySchema } from '../validators/users.validators.js';

export function createUsersController(usersService: UsersService) {
  const me: RequestHandler = async (req, res) => {
    // The id comes from the verified token only; there is no way to ask for someone else here.
    const user = await usersService.getProfile(requireAuth(req).sub);
    sendSuccess(res, 200, { user });
  };

  const list: RequestHandler = async (_req, res) => {
    const result = await usersService.list(validatedQuery(res, listUsersQuerySchema));
    sendSuccess(res, 200, result);
  };

  return { me, list };
}
