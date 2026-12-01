/**
 * Machine-readable error codes shared by every YourSarthi service. Clients branch on `code`,
 * never on the human-readable `message`. Add a code here only when a service actually returns it.
 */
export const ErrorCode = {
  // Request problems (4xx)
  BAD_REQUEST: 'BAD_REQUEST',
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  MALFORMED_JSON: 'MALFORMED_JSON',
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  UNSUPPORTED_MEDIA_TYPE: 'UNSUPPORTED_MEDIA_TYPE',
  NOT_FOUND: 'NOT_FOUND',
  RATE_LIMITED: 'RATE_LIMITED',

  // Authentication (401) and account state
  /** No access token was presented. */
  UNAUTHENTICATED: 'UNAUTHENTICATED',
  /** The access token is malformed, forged, for another audience, etc. */
  INVALID_TOKEN: 'INVALID_TOKEN',
  /** The access token was valid but has expired: the client should call /auth/refresh. */
  TOKEN_EXPIRED: 'TOKEN_EXPIRED',
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  /** Missing, unknown, expired or revoked refresh token: the client must log in again. */
  INVALID_REFRESH_TOKEN: 'INVALID_REFRESH_TOKEN',
  /** An already-used refresh token was presented again; the whole session was revoked. */
  REFRESH_TOKEN_REUSED: 'REFRESH_TOKEN_REUSED',
  ACCOUNT_DISABLED: 'ACCOUNT_DISABLED',

  // Authorization (403)
  /** Authenticated, but the caller's role does not allow this action. */
  FORBIDDEN: 'FORBIDDEN',

  // Identity
  EMAIL_ALREADY_REGISTERED: 'EMAIL_ALREADY_REGISTERED',

  // Domain state (409)
  /** The action is not allowed in the resource's current state (e.g. approving a draft paper). */
  INVALID_STATE_TRANSITION: 'INVALID_STATE_TRANSITION',
  /** The resource is referenced elsewhere and cannot be changed or deleted right now. */
  RESOURCE_IN_USE: 'RESOURCE_IN_USE',
  /** A resource with the same natural key already exists (e.g. a second sheet for a roll number). */
  ALREADY_EXISTS: 'ALREADY_EXISTS',
  /** Evaluation needs a question paper that has passed moderation. */
  PAPER_NOT_APPROVED: 'PAPER_NOT_APPROVED',
  /** Sheets cannot be graded until the batch's rubric has been generated (or written). */
  RUBRIC_NOT_READY: 'RUBRIC_NOT_READY',
  /** The rubric cannot change once grading has started (every sheet must use the same one). */
  RUBRIC_LOCKED: 'RUBRIC_LOCKED',

  // Server and availability problems (5xx)
  INTERNAL_ERROR: 'INTERNAL_ERROR',
  SERVICE_NOT_READY: 'SERVICE_NOT_READY',
  SHUTTING_DOWN: 'SHUTTING_DOWN',
  /** Access tokens cannot be verified right now (signing keys unreachable). Retry later. */
  AUTH_UNAVAILABLE: 'AUTH_UNAVAILABLE',
  /** Another service or infrastructure component this request needs is unreachable. Retry later. */
  DEPENDENCY_UNAVAILABLE: 'DEPENDENCY_UNAVAILABLE',
} as const;

export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];
