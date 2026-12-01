import { ErrorCode, type ValidationIssue } from '@yoursarthi/contracts';

/** Codes the client itself produces when there is no usable API response. */
export const ClientErrorCode = {
  /** The request never got an HTTP response (offline, DNS, server down, CORS). */
  NETWORK_ERROR: 'NETWORK_ERROR',
  /** A response arrived, but not in the API envelope (e.g. a proxy's HTML error page). */
  UNEXPECTED_RESPONSE: 'UNEXPECTED_RESPONSE',
} as const;

export type ClientErrorCode = (typeof ClientErrorCode)[keyof typeof ClientErrorCode];
export type ApiErrorCode = ErrorCode | ClientErrorCode;

/** Every failed API call rejects with an ApiError; branch on `code`, never on `message`. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;
  readonly details: unknown;

  constructor(
    status: number,
    code: ApiErrorCode,
    message: string,
    options: { details?: unknown; cause?: unknown } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = options.details;
  }

  /** Per-field validation messages, keyed by field path (e.g. { email: 'must be ...' }). */
  fieldErrors(): Record<string, string> {
    if (this.code !== ErrorCode.VALIDATION_ERROR || !Array.isArray(this.details)) return {};
    const errors: Record<string, string> = {};
    for (const issue of this.details as ValidationIssue[]) {
      // Keep the first message per field, like the forms display them.
      errors[issue.path] ??= issue.message;
    }
    return errors;
  }
}

/**
 * Friendly text for each code. A Record over the full union, so adding a code to
 * @yoursarthi/contracts fails the build until the frontend has a message for it.
 */
const MESSAGES: Record<ApiErrorCode, string> = {
  BAD_REQUEST: 'The request could not be processed.',
  VALIDATION_ERROR: 'Please check the highlighted fields.',
  MALFORMED_JSON: 'The request could not be processed.',
  PAYLOAD_TOO_LARGE: 'That request is too large.',
  UNSUPPORTED_MEDIA_TYPE: 'The request could not be processed.',
  NOT_FOUND: 'We could not find what you were looking for.',
  RATE_LIMITED: 'Too many attempts. Please wait a few minutes and try again.',
  UNAUTHENTICATED: 'Please sign in to continue.',
  INVALID_TOKEN: 'Your session is no longer valid. Please sign in again.',
  TOKEN_EXPIRED: 'Your session has expired. Please sign in again.',
  INVALID_CREDENTIALS: 'Incorrect email or password.',
  INVALID_REFRESH_TOKEN: 'Your session has ended. Please sign in again.',
  REFRESH_TOKEN_REUSED:
    'For your security, your session was ended because it was used from somewhere else. Please sign in again.',
  ACCOUNT_DISABLED: 'This account has been disabled. Please contact an administrator.',
  FORBIDDEN: 'You do not have permission to do that.',
  EMAIL_ALREADY_REGISTERED: 'An account with this email already exists. Try signing in instead.',
  INVALID_STATE_TRANSITION:
    'That action is not possible in the current state. Reload and try again.',
  RESOURCE_IN_USE: 'This item is in use and cannot be changed right now.',
  ALREADY_EXISTS: 'That already exists.',
  PAPER_NOT_APPROVED: 'Only approved question papers can be used for evaluation.',
  RUBRIC_NOT_READY:
    'The rubric is not ready yet. Wait for it to be generated, or write it, before starting.',
  RUBRIC_LOCKED: 'Grading has started, so the rubric can no longer change.',
  DEPENDENCY_UNAVAILABLE:
    'A required service is temporarily unavailable. Please try again shortly.',
  INTERNAL_ERROR: 'Something went wrong on our side. Please try again.',
  SERVICE_NOT_READY: 'The service is starting up. Please try again in a moment.',
  SHUTTING_DOWN: 'The service is restarting. Please try again in a moment.',
  AUTH_UNAVAILABLE: 'Sign-in is temporarily unavailable. Please try again in a moment.',
  NETWORK_ERROR: 'Cannot reach the server. Check your connection and try again.',
  UNEXPECTED_RESPONSE: 'The server sent an unexpected response. Please try again.',
};

/** A message safe and helpful to show to users, for any thrown value. */
export function describeError(error: unknown): string {
  if (error instanceof ApiError) return MESSAGES[error.code];
  return MESSAGES.INTERNAL_ERROR;
}
