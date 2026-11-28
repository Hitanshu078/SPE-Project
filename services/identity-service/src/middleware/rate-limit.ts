import { ErrorCode } from '@yoursarthi/contracts';
import { rateLimit } from 'express-rate-limit';
import type { Request, RequestHandler } from 'express';
import { AppError } from '../utils/errors.js';

export interface RateLimiterOptions {
  windowSeconds: number;
  /** Max counted requests per key per window. */
  limit: number;
  /** What to count by. Default: the client IP (respecting the "trust proxy" setting). */
  key?: (req: Request) => string;
  /** Count only failed (4xx/5xx) responses, e.g. failed logins. Default false. */
  countOnlyFailures?: boolean;
}

/**
 * Fixed-window rate limiter that answers with the standard error envelope (429) and the IETF
 * RateLimit / RateLimit-Policy headers.
 *
 * The counters live in process memory, so each replica limits independently: with N replicas the
 * effective limit is up to N times higher. Acceptable for this phase; a shared store can be
 * plugged in later without changing callers.
 */
export function createRateLimiter(options: RateLimiterOptions): RequestHandler {
  return rateLimit({
    windowMs: options.windowSeconds * 1000,
    limit: options.limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skipSuccessfulRequests: options.countOnlyFailures ?? false,
    ...(options.key && { keyGenerator: options.key }),
    handler: (_req, _res, next) => {
      next(new AppError(429, ErrorCode.RATE_LIMITED, 'Too many requests, please try again later'));
    },
  });
}
