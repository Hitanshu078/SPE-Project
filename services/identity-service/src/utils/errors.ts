import type { ErrorCode } from '@yoursarthi/contracts';

/**
 * An expected, client-safe error. Its `status`, `code` and `message` are sent to the client
 * as-is, so the message must never contain internal details. Anything that is not an AppError is
 * treated as unexpected and reported to the client as a generic 500.
 */
export class AppError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  readonly details: unknown;

  constructor(
    status: number,
    code: ErrorCode,
    message: string,
    options: { details?: unknown; cause?: unknown } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = options.details;
  }
}
