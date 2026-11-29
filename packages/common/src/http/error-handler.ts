import { ErrorCode, type ApiFailure } from '@yoursarthi/contracts';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { AppError } from '../app-error.js';

/** Fields set by body-parser (express.json), multer and other http-errors based middleware. */
interface HttpLikeError {
  type?: unknown;
  status?: unknown;
  statusCode?: unknown;
  expose?: unknown;
}

/** Maps any thrown value to a client-safe AppError. */
export function toAppError(error: unknown): AppError {
  if (error instanceof AppError) return error;

  const httpError = (typeof error === 'object' && error !== null ? error : {}) as HttpLikeError;

  switch (httpError.type) {
    case 'entity.parse.failed':
      return new AppError(400, ErrorCode.MALFORMED_JSON, 'Request body is not valid JSON', {
        cause: error,
      });
    case 'entity.too.large':
      return new AppError(413, ErrorCode.PAYLOAD_TOO_LARGE, 'Request body is too large', {
        cause: error,
      });
    case 'encoding.unsupported':
    case 'charset.unsupported':
      return new AppError(415, ErrorCode.UNSUPPORTED_MEDIA_TYPE, 'Unsupported request encoding', {
        cause: error,
      });
  }

  // Other client errors raised by middleware (http-errors with expose=true) keep their status,
  // but we still use our own generic message rather than the library's.
  const status = httpError.status ?? httpError.statusCode;
  if (typeof status === 'number' && status >= 400 && status < 500 && httpError.expose === true) {
    return new AppError(status, ErrorCode.BAD_REQUEST, 'Bad request', { cause: error });
  }

  return new AppError(500, ErrorCode.INTERNAL_ERROR, 'An unexpected error occurred', {
    cause: error,
  });
}

/** Catch-all for unmatched routes. Must be registered after every router. */
export const notFoundHandler: RequestHandler = (req, _res, next) => {
  next(new AppError(404, ErrorCode.NOT_FOUND, `Route ${req.method} ${req.path} not found`));
};

export interface ErrorHandlerOptions {
  /**
   * Include the original error's name, message and stack for 5xx responses. Enable only in
   * development: in test and production, clients always get the generic message.
   */
  exposeInternalErrors: boolean;
  /** Maps library-specific errors (e.g. multer's) to an AppError before the generic mapping. */
  mapError?: (error: unknown) => AppError | undefined;
}

/**
 * Centralised error handler: every error leaves the service in the standard envelope.
 * Logging is done by pino-http when the response finishes; 5xx causes are attached to `res.err`
 * so they are logged once, with the stack trace and the request id.
 */
export function createErrorHandler(options: ErrorHandlerOptions): ErrorRequestHandler {
  return (error: unknown, _req, res, next) => {
    // Too late to send a clean response; let Express close the connection.
    if (res.headersSent) {
      next(error);
      return;
    }

    const appError = options.mapError?.(error) ?? toAppError(error);
    const isServerError = appError.status >= 500;

    if (isServerError) {
      res.err = error instanceof Error ? error : new Error(String(error));
    }

    const body: ApiFailure = {
      success: false,
      error: {
        code: appError.code,
        message: appError.message,
        ...(appError.details !== undefined && { details: appError.details }),
      },
    };

    if (
      isServerError &&
      options.exposeInternalErrors &&
      error instanceof Error &&
      error !== appError
    ) {
      body.error.details = { name: error.name, message: error.message, stack: error.stack };
    }

    res.status(appError.status).set(appError.headers).json(body);
  };
}
