import type { ApiSuccess } from '@yoursarthi/contracts';
import type { RequestHandler, Response } from 'express';

/** Sends a JSON response in the standard success envelope. */
export function sendSuccess(res: Response, status: number, data: unknown, message?: string): void {
  const body: ApiSuccess<unknown> = {
    success: true,
    data,
    ...(message !== undefined && { message }),
  };
  res.status(status).json(body);
}

/** Express middleware: API responses carry personal data, so browsers and proxies must not cache them. */
export const noStore: RequestHandler = (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
};
