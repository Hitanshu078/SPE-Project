import { ErrorCode } from '@yoursarthi/contracts';
import express, { type RequestHandler } from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import {
  createErrorHandler,
  notFoundHandler,
  toAppError,
} from '../../src/middleware/error-handler.js';
import { AppError } from '../../src/utils/errors.js';

function appThatThrows(handler: RequestHandler, exposeInternalErrors = false) {
  const app = express();
  app.use(express.json({ limit: '1kb' }));
  app.post('/boom', handler);
  app.get('/boom', handler);
  app.use(notFoundHandler);
  app.use(createErrorHandler({ exposeInternalErrors }));
  return app;
}

describe('createErrorHandler', () => {
  it('sends an AppError with its status, code, message and details', async () => {
    const app = appThatThrows(() => {
      throw new AppError(409, ErrorCode.VALIDATION_ERROR, 'Conflict-ish', {
        details: { field: 'email' },
      });
    });

    const res = await request(app).get('/boom').expect(409);
    expect(res.body).toEqual({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'Conflict-ish', details: { field: 'email' } },
    });
  });

  it('turns an unexpected error into a generic 500 without leaking internals', async () => {
    const app = appThatThrows(() => {
      throw new Error('connection to db-host-17 failed: password authentication failed');
    });

    const res = await request(app).get('/boom').expect(500);
    expect(res.body).toEqual({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred' },
    });
    expect(res.text).not.toMatch(/db-host-17|password|stack|at /);
  });

  it('handles rejected promises from async handlers (Express 5)', async () => {
    const app = appThatThrows(async () => {
      await Promise.resolve();
      throw new Error('async failure');
    });
    const res = await request(app).get('/boom').expect(500);
    expect(res.body).toMatchObject({ error: { code: 'INTERNAL_ERROR' } });
  });

  it('handles non-Error throwables', async () => {
    const app = appThatThrows(() => {
      // eslint-disable-next-line @typescript-eslint/only-throw-error -- deliberately testing a non-Error throw
      throw 'a bare string';
    });
    await request(app).get('/boom').expect(500);
  });

  it('includes the stack trace for 5xx only when exposeInternalErrors is enabled (development)', async () => {
    const app = appThatThrows(() => {
      throw new TypeError('dev-only detail');
    }, true);

    const res = await request(app).get('/boom').expect(500);
    expect(res.body).toMatchObject({
      success: false,
      error: {
        code: 'INTERNAL_ERROR',
        details: {
          name: 'TypeError',
          message: 'dev-only detail',
          stack: expect.any(String) as string,
        },
      },
    });
  });

  it('never exposes internals for 4xx errors, even in development', async () => {
    const app = appThatThrows(() => {
      throw new AppError(400, ErrorCode.BAD_REQUEST, 'Bad request', { cause: new Error('secret') });
    }, true);

    const res = await request(app).get('/boom').expect(400);
    expect(res.text).not.toMatch(/secret/);
  });

  it('maps malformed JSON to 400 MALFORMED_JSON', async () => {
    const res = await request(appThatThrows(() => undefined))
      .post('/boom')
      .set('Content-Type', 'application/json')
      .send('{"email": ')
      .expect(400);
    expect(res.body).toEqual({
      success: false,
      error: { code: 'MALFORMED_JSON', message: 'Request body is not valid JSON' },
    });
  });

  it('maps an oversized body to 413 PAYLOAD_TOO_LARGE', async () => {
    const res = await request(appThatThrows(() => undefined))
      .post('/boom')
      .send({ blob: 'x'.repeat(2048) })
      .expect(413);
    expect(res.body).toMatchObject({ error: { code: 'PAYLOAD_TOO_LARGE' } });
  });

  it('answers unknown routes with 404 NOT_FOUND', async () => {
    const res = await request(appThatThrows(() => undefined))
      .get('/nope')
      .expect(404);
    expect(res.body).toEqual({
      success: false,
      error: { code: 'NOT_FOUND', message: 'Route GET /nope not found' },
    });
  });
});

describe('toAppError', () => {
  it('keeps the status of exposable 4xx http-errors but uses a generic message', () => {
    const err = Object.assign(new Error('raw library message'), { status: 405, expose: true });
    expect(toAppError(err)).toMatchObject({
      status: 405,
      code: 'BAD_REQUEST',
      message: 'Bad request',
    });
  });

  it('treats non-exposable or 5xx http-errors as internal errors', () => {
    expect(toAppError(Object.assign(new Error('x'), { status: 400 }))).toMatchObject({
      status: 500,
    });
    expect(toAppError(Object.assign(new Error('x'), { status: 502, expose: true }))).toMatchObject({
      status: 500,
    });
  });

  it('keeps the original error as the cause for logging', () => {
    const original = new Error('root cause');
    expect(toAppError(original).cause).toBe(original);
  });
});
