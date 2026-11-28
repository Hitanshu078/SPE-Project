import { ErrorCode } from '@yoursarthi/contracts';
import { rateLimit } from 'express-rate-limit';
import type { RequestHandler } from 'express';
import { AppError } from '../utils/errors.js';

export interface RateLimiterOptions {
  windowSeconds: number;
  /** Max requests per client per window. */
  limit: number;
}

/**
 * Per-client-IP fixed-window rate limiter that answers with the standard error envelope (429)
 * and the IETF RateLimit / RateLimit-Policy headers.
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
    handler: (_req, _res, next) => {
      next(new AppError(429, ErrorCode.RATE_LIMITED, 'Too many requests, please try again later'));
    },
  });
}
