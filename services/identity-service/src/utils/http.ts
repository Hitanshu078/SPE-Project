import type { ApiSuccess } from '@yoursarthi/contracts';
import type { Response } from 'express';

/** Sends a JSON response in the standard success envelope. */
export function sendSuccess(res: Response, status: number, data: unknown, message?: string): void {
  const body: ApiSuccess<unknown> = {
    success: true,
    data,
    ...(message !== undefined && { message }),
  };
  res.status(status).json(body);
}
