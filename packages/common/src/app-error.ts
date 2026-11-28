import type { ErrorCode } from '@yoursarthi/contracts';

/**
 * An expected, client-safe error. Its `status`, `code` and `message` are sent to the client
 * as-is, so the message must never contain internal details. A service's error handler treats
 * anything that is not an AppError as unexpected and answers with a generic 500.
 */
export class AppError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  readonly details: unknown;
  /** Extra response headers, e.g. WWW-Authenticate on a 401. */
  readonly headers: Readonly<Record<string, string>>;

  constructor(
    status: number,
    code: ErrorCode,
    message: string,
    options: { details?: unknown; cause?: unknown; headers?: Record<string, string> } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = options.details;
    this.headers = Object.freeze({ ...options.headers });
  }
}
