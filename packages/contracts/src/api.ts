import type { ErrorCode } from './errors.js';

/** Envelope for every successful JSON response. */
export interface ApiSuccess<T> {
  success: true;
  data: T;
  message?: string;
}

export interface ApiErrorBody {
  code: ErrorCode;
  /** Safe, human-readable summary. Never contains stack traces or internal details. */
  message: string;
  /** Optional structured context, e.g. the list of validation issues. */
  details?: unknown;
}

/** Envelope for every error JSON response. */
export interface ApiFailure {
  success: false;
  error: ApiErrorBody;
}

export type ApiResponse<T> = ApiSuccess<T> | ApiFailure;

/** Pagination metadata for list responses. Pages are 1-based. */
export interface Pagination {
  page: number;
  pageSize: number;
  /** Total number of matching items across all pages. */
  total: number;
  totalPages: number;
}

/** One entry of `details` for a VALIDATION_ERROR response. */
export interface ValidationIssue {
  /** Dotted path to the offending field, e.g. "email" or "items.0.name"; "" for the whole body. */
  path: string;
  message: string;
}
