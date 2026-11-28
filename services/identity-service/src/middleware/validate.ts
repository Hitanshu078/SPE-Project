import { ErrorCode, type ValidationIssue } from '@yoursarthi/contracts';
import type { RequestHandler, Response } from 'express';
import type { z } from 'zod';
import { AppError } from '../utils/errors.js';

export function toValidationIssues(error: z.ZodError): ValidationIssue[] {
  return error.issues.flatMap((issue) => {
    const base = issue.path.map(String);
    // Zod reports unknown fields as one issue on the parent object. Report one issue per field
    // instead, so clients can see exactly which field (e.g. "role") is not allowed.
    if (issue.code === 'unrecognized_keys') {
      return issue.keys.map((key) => ({
        path: [...base, key].join('.'),
        message: 'is not allowed',
      }));
    }
    return [{ path: base.join('.'), message: issue.message }];
  });
}

/**
 * Validates `req.query`. Express 5 makes `req.query` read-only, so the parsed (coerced, defaulted)
 * value is stored in `res.locals.query`; read it with `validatedQuery(res)`.
 */
export function validateQuery(schema: z.ZodType): RequestHandler {
  return (req, res, next) => {
    const result = schema.safeParse(req.query);
    if (!result.success) {
      next(
        new AppError(400, ErrorCode.VALIDATION_ERROR, 'Invalid query parameters', {
          details: toValidationIssues(result.error),
        }),
      );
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
 * stripped) value. Use strict object schemas so unexpected fields, for example a client-supplied
 * `role`, are rejected instead of silently ignored.
 */
export function validateBody(schema: z.ZodType): RequestHandler {
  return (req, _res, next) => {
    // express.json leaves req.body undefined for requests without a JSON body.
    const result = schema.safeParse(req.body ?? {});
    if (!result.success) {
      next(
        new AppError(400, ErrorCode.VALIDATION_ERROR, 'Request validation failed', {
          details: toValidationIssues(result.error),
        }),
      );
      return;
    }
    req.body = result.data;
    next();
  };
}
