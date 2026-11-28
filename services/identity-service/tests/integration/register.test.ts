import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { parseConfig } from '../../src/config/env.js';
import { verifyPassword } from '../../src/utils/password.js';
import { buildTestApp } from '../helpers/app.js';
import { createTestPool, resetDatabase } from '../helpers/db.js';
import { validEnv } from '../helpers/env.js';

const pool = createTestPool();
const REGISTER = '/api/v1/auth/register';
const newUser = { name: 'Asha Rao', email: 'asha@example.com', password: 'a-long-passphrase' };

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await resetDatabase(pool);
});

async function storedUser(email: string) {
  const { rows } = await pool.query<{ role: string; password_hash: string; name: string }>(
    'SELECT role, password_hash, name FROM users WHERE email = $1',
    [email],
  );
  return rows[0];
}

describe('POST /api/v1/auth/register', () => {
  it('creates a STUDENT and returns only safe profile fields', async () => {
    const res = await request(buildTestApp(pool)).post(REGISTER).send(newUser).expect(201);

    expect(res.body).toEqual({
      success: true,
      data: {
        user: {
          id: expect.stringMatching(/^[0-9a-f-]{36}$/) as string,
          name: 'Asha Rao',
          email: 'asha@example.com',
          role: 'STUDENT',
          isActive: true,
          createdAt: expect.any(String) as string,
          updatedAt: expect.any(String) as string,
        },
      },
      message: 'Registration successful',
    });
    expect(res.text).not.toMatch(/password|argon2/i);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('stores an Argon2id hash, never the plaintext password', async () => {
    await request(buildTestApp(pool)).post(REGISTER).send(newUser).expect(201);

    const user = await storedUser(newUser.email);
    expect(user?.password_hash).toMatch(/^\$argon2id\$/);
    expect(user?.password_hash).not.toContain(newUser.password);
    await expect(verifyPassword(user?.password_hash ?? '', newUser.password)).resolves.toBe(true);
  });

  it('stores the email normalised', async () => {
    const res = await request(buildTestApp(pool))
      .post(REGISTER)
      .send({ ...newUser, email: '  Asha@Example.COM ' })
      .expect(201);

    expect(res.body).toMatchObject({ data: { user: { email: 'asha@example.com' } } });
    expect(await storedUser('asha@example.com')).toBeDefined();
  });

  it('rejects a duplicate email with 409, regardless of case', async () => {
    const app = buildTestApp(pool);
    await request(app).post(REGISTER).send(newUser).expect(201);

    const res = await request(app)
      .post(REGISTER)
      .send({ ...newUser, name: 'Someone Else', email: 'ASHA@example.com' })
      .expect(409);

    expect(res.body).toEqual({
      success: false,
      error: {
        code: 'EMAIL_ALREADY_REGISTERED',
        message: 'An account with this email already exists',
      },
    });
    expect((await storedUser(newUser.email))?.name).toBe('Asha Rao'); // original untouched
  });

  it('handles concurrent registrations of the same email: exactly one succeeds', async () => {
    const app = buildTestApp(pool);
    const statuses = await Promise.all(
      Array.from({ length: 5 }, () => request(app).post(REGISTER).send(newUser)),
    ).then((responses) => responses.map((r) => r.status).sort());

    expect(statuses).toEqual([201, 409, 409, 409, 409]);
  });

  it.each(['ADMIN', 'FACULTY', 'STUDENT'])(
    'refuses a client-supplied role (%s) and creates nothing',
    async (role) => {
      const res = await request(buildTestApp(pool))
        .post(REGISTER)
        .send({ ...newUser, role })
        .expect(400);

      expect(res.body).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
      expect(await storedUser(newUser.email)).toBeUndefined();
    },
  );

  it('ignores role-like headers', async () => {
    await request(buildTestApp(pool))
      .post(REGISTER)
      .set('X-User-Role', 'ADMIN')
      .set('X-Role', 'ADMIN')
      .send(newUser)
      .expect(201);
    expect((await storedUser(newUser.email))?.role).toBe('STUDENT');
  });

  it('returns 400 with per-field issues for invalid input', async () => {
    const res = await request(buildTestApp(pool))
      .post(REGISTER)
      .send({ name: '', email: 'nope', password: 'short' })
      .expect(400);

    const body = res.body as { error: { code: string; details: { path: string }[] } };
    expect(body.error.code).toBe('VALIDATION_ERROR');
    expect(body.error.details.map((d) => d.path).sort()).toEqual(['email', 'name', 'password']);
  });

  it('rate-limits registration per client IP', async () => {
    const config = parseConfig(validEnv({ RATE_LIMIT_AUTH_MAX: '3' }));
    const app = buildTestApp(pool, { config });

    for (let i = 0; i < 3; i++) {
      await request(app)
        .post(REGISTER)
        .send({ ...newUser, email: `user${i}@example.com` })
        .expect(201);
    }
    const res = await request(app)
      .post(REGISTER)
      .send({ ...newUser, email: 'user4@example.com' })
      .expect(429);

    expect(res.body).toMatchObject({ error: { code: 'RATE_LIMITED' } });
    expect(await storedUser('user4@example.com')).toBeUndefined();
  });
});
