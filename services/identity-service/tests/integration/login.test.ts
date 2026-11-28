import { createAccessTokenVerifier } from '@yoursarthi/common';
import { argon2id, hash } from 'argon2';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { parseConfig } from '../../src/config/env.js';
import { hashRefreshToken } from '../../src/utils/refresh-token.js';
import { PASSWORD_HASH_PARAMS } from '../../src/utils/password.js';
import { buildTestApp, testConfig } from '../helpers/app.js';
import {
  AUTH,
  defaultCredentials,
  defaultUser,
  login,
  refreshSetCookie,
  registerUser,
} from '../helpers/auth.js';
import { createTestPool, resetDatabase } from '../helpers/db.js';
import { validEnv } from '../helpers/env.js';
import { testKeyStore } from '../helpers/keys.js';

const pool = createTestPool();
const verifier = createAccessTokenVerifier({
  issuer: testConfig.jwt.issuer,
  audience: testConfig.jwt.audience,
  keys: { jwks: testKeyStore.jwks },
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await resetDatabase(pool);
});

describe('POST /api/v1/auth/login', () => {
  it('returns a verifiable access token and the user, but no refresh token in the body', async () => {
    const app = buildTestApp(pool);
    const user = await registerUser(app);
    const { res, refreshToken } = await login(app);

    expect(res.body).toEqual({
      success: true,
      data: {
        accessToken: expect.any(String) as string,
        tokenType: 'Bearer',
        expiresIn: 900,
        user: expect.objectContaining({
          id: user.id,
          email: defaultUser.email,
          role: 'STUDENT',
        }) as object,
      },
      message: 'Login successful',
    });
    expect(res.text).not.toContain(refreshToken);

    const claims = await verifier.verify(
      (res.body as { data: { accessToken: string } }).data.accessToken,
    );
    expect(claims).toMatchObject({ sub: user.id, role: 'STUDENT' });
  });

  it('sets the refresh token as an HttpOnly, Secure, SameSite=Strict cookie scoped to /api/v1/auth', async () => {
    const app = buildTestApp(pool);
    await registerUser(app);
    const { res, refreshToken } = await login(app);

    expect(refreshToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const cookie = refreshSetCookie(res) ?? '';
    expect(cookie).toMatch(/;\s*HttpOnly/i);
    expect(cookie).toMatch(/;\s*Secure/i);
    expect(cookie).toMatch(/;\s*SameSite=Strict/i);
    expect(cookie).toMatch(/;\s*Path=\/api\/v1\/auth(;|$)/);
    expect(cookie).toMatch(/;\s*Max-Age=604800/);
    expect(cookie).not.toMatch(/Domain=/i);
  });

  it('omits Secure only when REFRESH_COOKIE_SECURE=false (local HTTP development)', async () => {
    const config = parseConfig(validEnv({ REFRESH_COOKIE_SECURE: 'false' }));
    const app = buildTestApp(pool, { config });
    await registerUser(app);
    const { res } = await login(app);
    expect(refreshSetCookie(res)).not.toMatch(/Secure/i);
  });

  it('stores only the SHA-256 hash of the refresh token', async () => {
    const app = buildTestApp(pool);
    await registerUser(app);
    const { refreshToken } = await login(app);

    const { rows } = await pool.query<{ token_hash: Buffer; revoked_at: Date | null }>(
      'SELECT token_hash, revoked_at FROM refresh_tokens',
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.token_hash.equals(hashRefreshToken(refreshToken))).toBe(true);
    expect(rows[0]?.token_hash.toString('utf8')).not.toContain(refreshToken);
    expect(rows[0]?.revoked_at).toBeNull();
  });

  it('starts a separate session (token family) for every login', async () => {
    const app = buildTestApp(pool);
    await registerUser(app);
    await login(app);
    await login(app);

    const { rows } = await pool.query<{ n: number }>(
      'SELECT count(DISTINCT family_id)::int AS n FROM refresh_tokens',
    );
    expect(rows[0]?.n).toBe(2);
  });

  it('accepts the email case-insensitively', async () => {
    const app = buildTestApp(pool);
    await registerUser(app);
    await login(app, { email: '  ASHA@Example.com ', password: defaultUser.password });
  });

  it('answers wrong password and unknown email identically (no user enumeration)', async () => {
    const app = buildTestApp(pool);
    await registerUser(app);

    const wrongPassword = await request(app)
      .post(`${AUTH}/login`)
      .send({ email: defaultUser.email, password: 'not-the-password' })
      .expect(401);
    const unknownEmail = await request(app)
      .post(`${AUTH}/login`)
      .send({ email: 'nobody@example.com', password: 'not-the-password' })
      .expect(401);

    const expected = {
      success: false,
      error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password' },
    };
    expect(wrongPassword.body).toEqual(expected);
    expect(unknownEmail.body).toEqual(expected);
    expect(refreshSetCookie(wrongPassword)).toBeUndefined();
    expect(refreshSetCookie(unknownEmail)).toBeUndefined();
  });

  it('takes comparable time for unknown emails and wrong passwords (dummy hash)', async () => {
    const app = buildTestApp(pool);
    await registerUser(app);
    const timeLogin = async (email: string) => {
      const start = performance.now();
      await request(app).post(`${AUTH}/login`).send({ email, password: 'wrong-password' });
      return performance.now() - start;
    };
    const median = (xs: number[]) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;

    await timeLogin('warmup@example.com'); // first call also computes the dummy hash
    const unknown: number[] = [];
    const known: number[] = [];
    for (let i = 0; i < 5; i++) {
      unknown.push(await timeLogin(`nobody${i}@example.com`));
      known.push(await timeLogin(defaultUser.email));
    }
    // Without the dummy verification an unknown email would answer ~10x faster.
    expect(median(unknown)).toBeGreaterThan(median(known) * 0.5);
  });

  it('refuses a disabled account with 403, but only after the password is proven', async () => {
    const app = buildTestApp(pool);
    await registerUser(app);
    await pool.query('UPDATE users SET is_active = false');

    const right = await request(app).post(`${AUTH}/login`).send(defaultCredentials).expect(403);
    expect(right.body).toMatchObject({ error: { code: 'ACCOUNT_DISABLED' } });
    expect(refreshSetCookie(right)).toBeUndefined();

    const wrong = await request(app)
      .post(`${AUTH}/login`)
      .send({ ...defaultCredentials, password: 'not-the-password' })
      .expect(401);
    expect(wrong.body).toMatchObject({ error: { code: 'INVALID_CREDENTIALS' } });
  });

  it('upgrades a password hash made with weaker Argon2 parameters on login', async () => {
    const app = buildTestApp(pool);
    await registerUser(app);
    const weak = await hash(defaultUser.password, {
      type: argon2id,
      memoryCost: 4096,
      timeCost: 1,
      parallelism: 1,
    });
    await pool.query('UPDATE users SET password_hash = $1', [weak]);

    await login(app);

    const { rows } = await pool.query<{ password_hash: string }>('SELECT password_hash FROM users');
    expect(rows[0]?.password_hash).toContain(`m=${PASSWORD_HASH_PARAMS.memoryCost},t=2,p=1`);
    await login(app); // and the upgraded hash still works
  });

  it.each([
    ['missing password', { email: defaultUser.email }],
    ['empty password', { email: defaultUser.email, password: '' }],
    ['invalid email', { email: 'nope', password: 'x' }],
    ['unexpected field', { ...defaultCredentials, role: 'ADMIN' }],
  ])('rejects %s with 400', async (_label, body) => {
    const res = await request(buildTestApp(pool)).post(`${AUTH}/login`).send(body).expect(400);
    expect(res.body).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
  });

  it('limits failed logins per email across IPs, without counting successful ones', async () => {
    const config = parseConfig(
      validEnv({ RATE_LIMIT_LOGIN_EMAIL_MAX: '3', RATE_LIMIT_AUTH_MAX: '100' }),
    );
    const app = buildTestApp(pool, { config });
    await registerUser(app);
    await registerUser(app, { email: 'other@example.com' });

    // Successful logins never count towards the per-email limit.
    for (let i = 0; i < 5; i++) await login(app);

    for (let i = 0; i < 3; i++) {
      await request(app)
        .post(`${AUTH}/login`)
        .send({ ...defaultCredentials, password: 'wrong-password' })
        .expect(401);
    }
    // Locked for this email, even with the right password...
    const locked = await request(app).post(`${AUTH}/login`).send(defaultCredentials).expect(429);
    expect(locked.body).toMatchObject({ error: { code: 'RATE_LIMITED' } });
    // ...also with different capitalisation (the key is the normalised email)...
    await request(app)
      .post(`${AUTH}/login`)
      .send({ ...defaultCredentials, email: 'ASHA@example.com' })
      .expect(429);
    // ...but other accounts are unaffected.
    await login(app, { email: 'other@example.com', password: defaultUser.password });
  });

  it('limits login attempts per IP', async () => {
    const config = parseConfig(validEnv({ RATE_LIMIT_AUTH_MAX: '2' }));
    const app = buildTestApp(pool, { config });
    await request(app).post(`${AUTH}/login`).send({ email: 'a@example.com', password: 'x' });
    await request(app).post(`${AUTH}/login`).send({ email: 'b@example.com', password: 'x' });
    await request(app)
      .post(`${AUTH}/login`)
      .send({ email: 'c@example.com', password: 'x' })
      .expect(429);
  });
});
