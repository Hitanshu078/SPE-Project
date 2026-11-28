import { Role } from '@yoursarthi/contracts';
import { z } from 'zod';

export const MAX_PAGE_SIZE = 100;

/** Query of GET /api/v1/users. Strict: unknown parameters are rejected, not ignored. */
export const listUsersQuerySchema = z.strictObject({
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(20),
  role: z.enum(Object.values(Role) as [Role, ...Role[]]).optional(),
});

export type ListUsersQueryInput = z.infer<typeof listUsersQuerySchema>;
