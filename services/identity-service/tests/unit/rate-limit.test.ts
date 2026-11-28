import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createErrorHandler } from '../../src/middleware/error-handler.js';
import { createRateLimiter } from '../../src/middleware/rate-limit.js';

function appWithLimit(limit: number) {
  const app = express();
  app.post('/login', createRateLimiter({ windowSeconds: 60, limit }), (_req, res) => {
    res.status(200).json({ ok: true });
  });
  app.get('/other', (_req, res) => {
    res.status(200).json({ ok: true });
  });
  app.use(createErrorHandler({ exposeInternalErrors: false }));
  return app;
}

describe('createRateLimiter', () => {
  it('allows requests up to the limit, then answers 429 in the standard envelope', async () => {
    const app = appWithLimit(2);
    await request(app).post('/login').expect(200);
    await request(app).post('/login').expect(200);

    const res = await request(app).post('/login').expect(429);
    expect(res.body).toEqual({
      success: false,
      error: { code: 'RATE_LIMITED', message: 'Too many requests, please try again later' },
    });
  });

  it('sends IETF RateLimit headers and Retry-After, without legacy X-RateLimit headers', async () => {
    const app = appWithLimit(1);
    const ok = await request(app).post('/login').expect(200);
    expect(ok.headers['ratelimit-policy']).toMatch(/q=1; w=60/);
    expect(ok.headers.ratelimit).toMatch(/r=0/);
    expect(ok.headers['x-ratelimit-limit']).toBeUndefined();

    const limited = await request(app).post('/login').expect(429);
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('only limits the routes it is attached to', async () => {
    const app = appWithLimit(1);
    await request(app).post('/login').expect(200);
    await request(app).post('/login').expect(429);
    await request(app).get('/other').expect(200);
  });

  it('keeps separate counters per limiter instance', async () => {
    await request(appWithLimit(1)).post('/login').expect(200);
    await request(appWithLimit(1)).post('/login').expect(200);
  });
});
