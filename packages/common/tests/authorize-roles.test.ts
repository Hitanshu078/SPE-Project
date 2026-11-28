import { randomUUID } from 'node:crypto';
import type { AccessTokenClaims, Role } from '@yoursarthi/contracts';
import express, { type ErrorRequestHandler } from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { AppError, authenticate, authorizeRoles, type AccessTokenVerifier } from '../src/index.js';

const errorHandler: ErrorRequestHandler = (error: unknown, _req, res, _next) => {
  if (error instanceof AppError) {
    res.status(error.status).json({ code: error.code });
    return;
  }
  res.status(500).json({ code: 'INTERNAL_ERROR' });
};

/** A verifier that accepts the token "role.<ROLE>" and grants exactly that role. */
const fakeVerifier: AccessTokenVerifier = {
  verify(token) {
    const role = token.slice('role.'.length) as Role;
    const claims: AccessTokenClaims = {
      sub: randomUUID(),
      role,
      iss: 'i',
      aud: 'a',
      iat: 0,
      exp: 0,
      jti: 'j',
    };
    return Promise.resolve(claims);
  },
};

function appAllowing(...roles: Role[]) {
  const app = express();
  app.get('/staff', authenticate(fakeVerifier), authorizeRoles(...roles), (_req, res) => {
    res.json({ ok: true });
  });
  // Misconfigured on purpose: authorizeRoles without authenticate.
  app.get('/misconfigured', authorizeRoles('ADMIN'), (_req, res) => {
    res.json({ ok: true });
  });
  app.use(errorHandler);
  return app;
}

const as = (role: string) => ({ Authorization: `Bearer role.${role}` });

describe('authorizeRoles', () => {
  it.each(['ADMIN', 'FACULTY'] as const)('allows an allowed role (%s)', async (role) => {
    await request(appAllowing('ADMIN', 'FACULTY')).get('/staff').set(as(role)).expect(200);
  });

  it('answers 403 FORBIDDEN for an authenticated caller without an allowed role', async () => {
    const res = await request(appAllowing('ADMIN', 'FACULTY'))
      .get('/staff')
      .set(as('STUDENT'))
      .expect(403);
    expect(res.body).toEqual({ code: 'FORBIDDEN' });
  });

  it('answers 401 (not 403) when the caller is not authenticated at all', async () => {
    const res = await request(appAllowing('ADMIN')).get('/staff').expect(401);
    expect(res.body).toEqual({ code: 'UNAUTHENTICATED' });
  });

  it('ignores role claims in headers', async () => {
    await request(appAllowing('ADMIN'))
      .get('/staff')
      .set(as('STUDENT'))
      .set('X-User-Role', 'ADMIN')
      .set('X-Role', 'ADMIN')
      .expect(403);
  });

  it('fails closed (500) when used without authenticate', async () => {
    const res = await request(appAllowing('ADMIN'))
      .get('/misconfigured')
      .set(as('ADMIN'))
      .expect(500);
    expect(res.body).toEqual({ code: 'INTERNAL_ERROR' });
  });

  it('refuses to be created without roles', () => {
    expect(() => authorizeRoles()).toThrow(/at least one role/);
  });

  it('refuses unknown role names at definition time (catches typos at startup)', () => {
    expect(() => authorizeRoles('ADMN' as Role)).toThrow(/unknown role "ADMN"/);
    expect(() => authorizeRoles('admin' as Role)).toThrow(/unknown role/);
  });
});
