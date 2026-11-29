import { ErrorCode, type ValidationIssue } from '@yoursarthi/contracts';
import type { RequestHandler, Response } from 'express';
import type { z } from 'zod';
import { AppError } from '../app-error.js';

export function toValidationIssues(error: z.ZodError): ValidationIssue[] {
  return error.issues.flatMap((issue) => {
    const base = issue.path.map(String);
    // Zod reports unknown fields as one issue on the parent object. Report one issue per field
    // instead, so clients can see exactly which field is not allowed.
    if (issue.code === 'unrecognized_keys') {
      return issue.keys.map((key) => ({
        path: [...base, key].join('.'),
        message: 'is not allowed',
      }));
    }
    return [{ path: base.join('.'), message: issue.message }];
  });
}

/** A 400 VALIDATION_ERROR carrying per-field issues. */
export function validationError(message: string, issues: ValidationIssue[]): AppError {
  return new AppError(400, ErrorCode.VALIDATION_ERROR, message, { details: issues });
}

/**
 * Validates `req.query`. Express 5 makes `req.query` read-only, so the parsed (coerced, defaulted)
 * value is stored in `res.locals.query`; read it with `validatedQuery(res, schema)`.
 */
export function validateQuery(schema: z.ZodType): RequestHandler {
  return (req, res, next) => {
    const result = schema.safeParse(req.query);
    if (!result.success) {
      next(validationError('Invalid query parameters', toValidationIssues(result.error)));
      return;
    }
    res.locals.query = result.data;
    next();
  };
}

/**
 * The query parsed by `validateQuery`. Pass the same schema: its inferred type is the return
 * type, so the handler's view of the query cannot drift from what was validated.
 */
export function validatedQuery<S extends z.ZodType>(res: Response, _schema: S): z.infer<S> {
  return res.locals.query as z.infer<S>;
}

/**
 * Validates `req.body` against a Zod schema and replaces it with the parsed (typed, trimmed,
 * stripped) value. Use strict object schemas so unexpected fields are rejected, not ignored.
 */
export function validateBody(schema: z.ZodType): RequestHandler {
  return (req, _res, next) => {
    // express.json leaves req.body undefined for requests without a JSON body.
    const result = schema.safeParse(req.body ?? {});
    if (!result.success) {
      next(validationError('Request validation failed', toValidationIssues(result.error)));
      return;
    }
    req.body = result.data;
    next();
  };
}

/** The body parsed by `validateBody`, typed by the same schema. */
export function validatedBody<S extends z.ZodType>(body: unknown, _schema: S): z.infer<S> {
  return body as z.infer<S>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Reads a UUID route parameter. A malformed id cannot exist, so it is answered with 404 (not
 * 400, and never a PostgreSQL "invalid input syntax for type uuid" 500).
 */
export function uuidParam(value: unknown, what = 'Resource'): string {
  if (typeof value !== 'string' || !UUID.test(value)) {
    throw new AppError(404, ErrorCode.NOT_FOUND, `${what} not found`);
  }
  return value.toLowerCase();
}
