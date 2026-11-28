import { ErrorCode } from '@yoursarthi/contracts';
import type { RequestHandler } from 'express';
import { AppError } from '../utils/errors.js';

const JSON_CONTENT_TYPE = /^application\/json\s*(;|$)/i;

/**
 * Requires `Content-Type: application/json`, even when there is no body.
 *
 * CSRF defence in depth for the cookie-authenticated endpoints (refresh, logout). SameSite=Strict
 * already stops browsers sending the cookie cross-site; on top of that, an HTML form cannot send
 * this content type, and a cross-origin fetch that sets it must pass a CORS preflight, which only
 * allowed origins pass.
 */
export const requireJsonContentType: RequestHandler = (req, _res, next) => {
  const contentType = req.headers['content-type'];
  if (typeof contentType === 'string' && JSON_CONTENT_TYPE.test(contentType)) {
    next();
    return;
  }
  next(
    new AppError(415, ErrorCode.UNSUPPORTED_MEDIA_TYPE, 'Content-Type must be application/json'),
  );
};
