import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createKeyStore } from '../../src/keys/key-store.js';
import { createTokenService } from '../../src/services/token.service.js';
import { buildTestApp, testConfig } from '../helpers/app.js';
import { createTestPool, resetDatabase } from '../helpers/db.js';
import { generateRsaKeyPair, TEST_KEY_ID } from '../helpers/keys.js';
import { accessTokenFor, expiredAccessTokenFor, userWithToken } from '../helpers/tokens.js';

const pool = createTestPool();
const app = buildTestApp(pool);
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const errorCode = (res: request.Response) =>
  (res.body as { error?: { code?: string } }).error?.code;

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await resetDatabase(pool);
});

describe('GET /api/v1/users/me', () => {
  it('returns the caller’s safe profile', async () => {
    const { user, token } = await userWithToken(pool, 'FACULTY', { name: 'Dr. Meera Iyer' });

    const res = await request(app).get('/api/v1/users/me').set(bearer(token)).expect(200);
    expect(res.body).toEqual({
      success: true,
      data: {
        user: {
          id: user.id,
          name: 'Dr. Meera Iyer',
          email: user.email,
          role: 'FACULTY',
          isActive: true,
          createdAt: user.createdAt.toISOString(),
          updatedAt: user.updatedAt.toISOString(),
        },
      },
    });
    expect(res.text).not.toMatch(/password|argon2/i);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('requires authentication', async () => {
    const res = await request(app).get('/api/v1/users/me').expect(401);
    expect(errorCode(res)).toBe('UNAUTHENTICATED');
  });

  it('answers TOKEN_EXPIRED for an expired token', async () => {
    const { user } = await userWithToken(pool, 'STUDENT');
    const token = await expiredAccessTokenFor({ id: user.id, role: 'STUDENT' });
    const res = await request(app).get('/api/v1/users/me').set(bearer(token)).expect(401);
    expect(errorCode(res)).toBe('TOKEN_EXPIRED');
  });

  it('reports the current role from the database, not the (older) token', async () => {
    const { user, token } = await userWithToken(pool, 'STUDENT');
    await pool.query(`UPDATE users SET role = 'FACULTY' WHERE id = $1`, [user.id]);

    const res = await request(app).get('/api/v1/users/me').set(bearer(token)).expect(200);
    expect(res.body).toMatchObject({ data: { user: { role: 'FACULTY' } } });
  });

  it('answers 403 ACCOUNT_DISABLED if the account was disabled after the token was issued', async () => {
    const { user, token } = await userWithToken(pool, 'STUDENT');
    await pool.query('UPDATE users SET is_active = false WHERE id = $1', [user.id]);
    const res = await request(app).get('/api/v1/users/me').set(bearer(token)).expect(403);
    expect(errorCode(res)).toBe('ACCOUNT_DISABLED');
  });

  it('answers 404 if the account no longer exists', async () => {
    const token = await accessTokenFor({ id: randomUUID(), role: 'STUDENT' });
    const res = await request(app).get('/api/v1/users/me').set(bearer(token)).expect(404);
    expect(errorCode(res)).toBe('NOT_FOUND');
  });

  it('cannot be redirected to another user via headers or query', async () => {
    const { user: me, token } = await userWithToken(pool, 'STUDENT');
    const { user: other } = await userWithToken(pool, 'ADMIN');

    const res = await request(app)
      .get(`/api/v1/users/me?id=${other.id}&userId=${other.id}`)
      .set(bearer(token))
      .set('X-User-Id', other.id)
      .expect(200);
    expect(res.body).toMatchObject({ data: { user: { id: me.id } } });
  });
});

describe('GET /api/v1/users (ADMIN only)', () => {
  it('answers 401 without a token', async () => {
    expect(errorCode(await request(app).get('/api/v1/users').expect(401))).toBe('UNAUTHENTICATED');
  });

  it.each(['STUDENT', 'FACULTY'] as const)('answers 403 FORBIDDEN for %s', async (role) => {
    const { token } = await userWithToken(pool, role);
    const res = await request(app).get('/api/v1/users').set(bearer(token)).expect(403);
    expect(res.body).toEqual({
      success: false,
      error: { code: 'FORBIDDEN', message: 'You do not have permission to perform this action' },
    });
  });

  it('cannot be unlocked with a role header', async () => {
    const { token } = await userWithToken(pool, 'STUDENT');
    await request(app)
      .get('/api/v1/users')
      .set(bearer(token))
      .set('X-User-Role', 'ADMIN')
      .set('X-Role', 'ADMIN')
      .expect(403);
  });

  it('cannot be unlocked with a forged ADMIN token signed by another key', async () => {
    const rogue = await createKeyStore({ kid: TEST_KEY_ID, ...generateRsaKeyPair() });
    const forger = createTokenService({ keyStore: rogue, jwt: testConfig.jwt });
    const { token } = await forger.issueAccessToken({ id: randomUUID(), role: 'ADMIN' });
    const res = await request(app).get('/api/v1/users').set(bearer(token)).expect(401);
    expect(errorCode(res)).toBe('INVALID_TOKEN');
  });

  it('lists users with pagination metadata and no credentials', async () => {
    const { token } = await userWithToken(pool, 'ADMIN');
    await userWithToken(pool, 'FACULTY');
    await userWithToken(pool, 'STUDENT');

    const res = await request(app).get('/api/v1/users').set(bearer(token)).expect(200);
    const body = res.body as { data: { users: { role: string }[]; pagination: unknown } };
    expect(body.data.users).toHaveLength(3);
    expect(body.data.pagination).toEqual({ page: 1, pageSize: 20, total: 3, totalPages: 1 });
    expect(res.text).not.toMatch(/password|argon2/i);
  });

  it('pages through results in a stable, newest-first order', async () => {
    const { token } = await userWithToken(pool, 'ADMIN');
    for (let i = 0; i < 24; i++) await userWithToken(pool, 'STUDENT');

    const seen: string[] = [];
    for (const page of [1, 2, 3]) {
      const res = await request(app)
        .get(`/api/v1/users?page=${page}&pageSize=10`)
        .set(bearer(token))
        .expect(200);
      const body = res.body as {
        data: { users: { id: string; createdAt: string }[]; pagination: { total: number } };
      };
      expect(body.data.pagination).toMatchObject({ page, pageSize: 10, total: 25, totalPages: 3 });
      expect(body.data.users).toHaveLength(page === 3 ? 5 : 10);
      seen.push(...body.data.users.map((u) => u.id));
    }
    expect(new Set(seen).size).toBe(25); // no duplicates or gaps across pages

    const past = await request(app).get('/api/v1/users?page=9&pageSize=10').set(bearer(token));
    expect(past.body).toMatchObject({
      data: { users: [], pagination: { page: 9, total: 25, totalPages: 3 } },
    });
  });

  it('filters by role', async () => {
    const { token } = await userWithToken(pool, 'ADMIN');
    await userWithToken(pool, 'FACULTY');
    await userWithToken(pool, 'FACULTY');
    await userWithToken(pool, 'STUDENT');

    const res = await request(app).get('/api/v1/users?role=FACULTY').set(bearer(token)).expect(200);
    const body = res.body as { data: { users: { role: string }[]; pagination: { total: number } } };
    expect(body.data.users.map((u) => u.role)).toEqual(['FACULTY', 'FACULTY']);
    expect(body.data.pagination.total).toBe(2);
  });

  it.each([
    ['page=0', 'page'],
    ['page=abc', 'page'],
    ['pageSize=101', 'pageSize'],
    ['pageSize=0', 'pageSize'],
    ['role=SUPERUSER', 'role'],
    ['sort=email', 'sort'],
    ['page=1&page=2', 'page'],
  ])('rejects the invalid query %s with 400', async (query, field) => {
    const { token } = await userWithToken(pool, 'ADMIN');
    const res = await request(app).get(`/api/v1/users?${query}`).set(bearer(token)).expect(400);
    const body = res.body as { error: { code: string; details: { path: string }[] } };
    expect(body.error.code).toBe('VALIDATION_ERROR');
    expect(body.error.details.map((d) => d.path)).toContain(field);
  });

  it('checks the role before validating the query (no information leak to non-admins)', async () => {
    const { token } = await userWithToken(pool, 'STUDENT');
    await request(app).get('/api/v1/users?pageSize=9999').set(bearer(token)).expect(403);
  });
});

describe('GET /api/v1/rbac-demo/staff (ADMIN or FACULTY)', () => {
  it.each(['ADMIN', 'FACULTY'] as const)('grants access to %s', async (role) => {
    const { user, token } = await userWithToken(pool, role);
    const res = await request(app).get('/api/v1/rbac-demo/staff').set(bearer(token)).expect(200);
    expect(res.body).toEqual({
      success: true,
      data: { allowedRoles: ['ADMIN', 'FACULTY'], caller: { id: user.id, role } },
      message: 'Access granted to staff-only resource',
    });
  });

  it('answers 403 for STUDENT and 401 without a token', async () => {
    const { token } = await userWithToken(pool, 'STUDENT');
    await request(app).get('/api/v1/rbac-demo/staff').set(bearer(token)).expect(403);
    await request(app).get('/api/v1/rbac-demo/staff').expect(401);
  });
});
