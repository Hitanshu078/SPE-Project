import { randomUUID } from 'node:crypto';
import type { AccessTokenClaims } from '@yoursarthi/contracts';
import express, { type ErrorRequestHandler } from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import {
  AccessTokenError,
  AppError,
  authenticate,
  requireAuth,
  type AccessTokenVerifier,
} from '../src/index.js';

const claims: AccessTokenClaims = {
  sub: randomUUID(),
  role: 'STUDENT',
  iss: 'http://identity.test',
  aud: 'yoursarthi-api',
  iat: 1,
  exp: 2,
  jti: randomUUID(),
};

/** Minimal stand-in for a service's error handler: serialises AppError like the real one. */
const errorHandler: ErrorRequestHandler = (error: unknown, _req, res, _next) => {
  if (error instanceof AppError) {
    res.status(error.status).set(error.headers).json({ code: error.code });
    return;
  }
  res.status(500).json({ code: 'INTERNAL_ERROR' });
};

function appWith(verifier: AccessTokenVerifier) {
  const app = express();
  app.get('/me', authenticate(verifier), (req, res) => {
    res.json({ auth: requireAuth(req) });
  });
  app.get('/unprotected', (req, res) => {
    res.json({ auth: requireAuth(req) });
  });
  app.use(errorHandler);
  return app;
}

const verifierReturning = (result: AccessTokenClaims | AccessTokenError) => ({
  verify: vi.fn(async (_token: string) => {
    await Promise.resolve();
    if (result instanceof AccessTokenError) throw result;
    return result;
  }),
});

describe('authenticate', () => {
  it('attaches the verified claims to req.auth', async () => {
    const verifier = verifierReturning(claims);
    const res = await request(appWith(verifier))
      .get('/me')
      .set('Authorization', 'Bearer abc.def.ghi')
      .expect(200);

    expect(res.body).toEqual({ auth: claims });
    expect(verifier.verify).toHaveBeenCalledWith('abc.def.ghi');
  });

  it('accepts the scheme case-insensitively (RFC 7235)', async () => {
    await request(appWith(verifierReturning(claims)))
      .get('/me')
      .set('Authorization', 'bearer abc.def.ghi')
      .expect(200);
  });

  it.each([
    ['no Authorization header', undefined],
    ['an empty header', ''],
    ['a Basic credential', 'Basic dXNlcjpwYXNz'],
    ['the scheme without a token', 'Bearer'],
    ['the scheme and blanks', 'Bearer    '],
    ['a token containing spaces', 'Bearer abc def'],
  ])('answers 401 UNAUTHENTICATED with a Bearer challenge for %s', async (_label, header) => {
    const verifier = verifierReturning(claims);
    const req = request(appWith(verifier)).get('/me');
    if (header !== undefined) void req.set('Authorization', header);
    const res = await req.expect(401);

    expect(res.body).toEqual({ code: 'UNAUTHENTICATED' });
    expect(res.headers['www-authenticate']).toBe('Bearer');
    expect(verifier.verify).not.toHaveBeenCalled();
  });

  it('answers 401 INVALID_TOKEN for a rejected token', async () => {
    const res = await request(appWith(verifierReturning(new AccessTokenError('invalid', 'bad'))))
      .get('/me')
      .set('Authorization', 'Bearer abc.def.ghi')
      .expect(401);
    expect(res.body).toEqual({ code: 'INVALID_TOKEN' });
    expect(res.headers['www-authenticate']).toBe('Bearer error="invalid_token"');
  });

  it('answers 401 TOKEN_EXPIRED so the client knows to refresh', async () => {
    const res = await request(appWith(verifierReturning(new AccessTokenError('expired', 'old'))))
      .get('/me')
      .set('Authorization', 'Bearer abc.def.ghi')
      .expect(401);
    expect(res.body).toEqual({ code: 'TOKEN_EXPIRED' });
    expect(res.headers['www-authenticate']).toMatch(/error="invalid_token".*expired/);
  });

  it('answers 503 AUTH_UNAVAILABLE when keys cannot be fetched (not the caller’s fault)', async () => {
    const res = await request(
      appWith(verifierReturning(new AccessTokenError('keys_unavailable', 'down'))),
    )
      .get('/me')
      .set('Authorization', 'Bearer abc.def.ghi')
      .expect(503);
    expect(res.body).toEqual({ code: 'AUTH_UNAVAILABLE' });
    expect(res.headers['retry-after']).toBe('5');
  });

  it('treats unexpected verifier failures as an invalid token (fails closed)', async () => {
    const verifier = {
      verify: () => Promise.reject(new Error('boom')),
    };
    const res = await request(appWith(verifier))
      .get('/me')
      .set('Authorization', 'Bearer abc.def.ghi')
      .expect(401);
    expect(res.body).toEqual({ code: 'INVALID_TOKEN' });
  });

  it('never accepts identity from headers', async () => {
    const res = await request(appWith(verifierReturning(new AccessTokenError('invalid', 'bad'))))
      .get('/me')
      .set('X-User-Id', randomUUID())
      .set('X-User-Role', 'ADMIN')
      .expect(401);
    expect(res.body).toEqual({ code: 'UNAUTHENTICATED' });
  });
});

describe('requireAuth', () => {
  it('fails closed (500) on a route that forgot authenticate', async () => {
    const res = await request(appWith(verifierReturning(claims)))
      .get('/unprotected')
      .set('Authorization', 'Bearer abc.def.ghi')
      .expect(500);
    expect(res.body).toEqual({ code: 'INTERNAL_ERROR' });
  });
});
