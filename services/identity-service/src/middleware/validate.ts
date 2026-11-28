import { ErrorCode, type ValidationIssue } from '@yoursarthi/contracts';
import type { RequestHandler } from 'express';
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
