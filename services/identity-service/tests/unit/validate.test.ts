import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createErrorHandler } from '../../src/middleware/error-handler.js';
import { validateBody } from '../../src/middleware/validate.js';

const schema = z.strictObject({
  // Normalise first, then validate: z.email().trim() would check the format before trimming.
  email: z.string().trim().toLowerCase().pipe(z.email()),
  age: z.number().int().min(18),
  profile: z.strictObject({ nickname: z.string().min(2) }).optional(),
});

function appWith() {
  const app = express();
  app.use(express.json());
  app.post('/things', validateBody(schema), (req, res) => {
    res.status(201).json({ received: req.body as unknown });
  });
  app.use(createErrorHandler({ exposeInternalErrors: false }));
  return app;
}

describe('validateBody', () => {
  it('passes the parsed (normalised) body to the handler', async () => {
    const res = await request(appWith())
      .post('/things')
      .send({ email: '  Alice@Example.COM ', age: 30 })
      .expect(201);
    expect(res.body).toEqual({ received: { email: 'alice@example.com', age: 30 } });
  });

  it('returns 400 VALIDATION_ERROR listing every invalid field by path', async () => {
    const res = await request(appWith())
      .post('/things')
      .send({ email: 'not-an-email', age: 12, profile: { nickname: 'x' } })
      .expect(400);

    expect(res.body).toMatchObject({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'Request validation failed' },
    });
    const body = res.body as { error: { details: { path: string }[] } };
    expect(body.error.details.map((d) => d.path).sort()).toEqual([
      'age',
      'email',
      'profile.nickname',
    ]);
  });

  it('rejects unexpected fields such as a client-supplied role', async () => {
    const res = await request(appWith())
      .post('/things')
      .send({ email: 'a@example.com', age: 30, role: 'ADMIN', profile: { nickname: 'ok', x: 1 } })
      .expect(400);
    expect(res.body).toEqual({
      success: false,
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Request validation failed',
        details: [
          { path: 'profile.x', message: 'is not allowed' },
          { path: 'role', message: 'is not allowed' },
        ],
      },
    });
  });

  it('rejects a missing body (or a non-JSON content type) as a validation error', async () => {
    await request(appWith()).post('/things').expect(400);
    await request(appWith())
      .post('/things')
      .set('Content-Type', 'text/plain')
      .send('email=a@example.com')
      .expect(400);
  });

  it.each([['[]'], ['"a string"'], ['42']])('rejects a non-object JSON body %s', async (raw) => {
    await request(appWith())
      .post('/things')
      .set('Content-Type', 'application/json')
      .send(raw)
      .expect(400);
  });
});
