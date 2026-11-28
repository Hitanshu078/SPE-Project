/**
 * AppError lives in @yoursarthi/common because shared middleware (e.g. `authenticate`) must raise
 * errors that every service's error handler recognises. Re-exported here for local imports.
 */
export { AppError } from '@yoursarthi/common';
