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

  // Identity
  EMAIL_ALREADY_REGISTERED: 'EMAIL_ALREADY_REGISTERED',

  // Server and availability problems (5xx)
  INTERNAL_ERROR: 'INTERNAL_ERROR',
  SERVICE_NOT_READY: 'SERVICE_NOT_READY',
  SHUTTING_DOWN: 'SHUTTING_DOWN',
} as const;

export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];
