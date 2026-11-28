import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createTokenService } from '../../src/services/token.service.js';
import { parseConfig } from '../../src/config/env.js';
import { buildTestApp, testConfig } from '../helpers/app.js';
import {
  AUTH,
  login,
  postWithRefreshCookie,
  refreshSetCookie,
  refreshTokenFrom,
  registerUser,
} from '../helpers/auth.js';
import { createTestPool, resetDatabase } from '../helpers/db.js';
import { validEnv } from '../helpers/env.js';
import { testKeyStore } from '../helpers/keys.js';

const pool = createTestPool();
// One app for the whole file; rate limiting is covered in login.test.ts, so lift the limit here.
const app = buildTestApp(pool, {
  config: parseConfig(validEnv({ RATE_LIMIT_AUTH_MAX: '10000' })),
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await resetDatabase(pool);
});

const errorCode = (res: request.Response) =>
  (res.body as { error?: { code?: string } }).error?.code;

async function revocationReasons(): Promise<(string | null)[]> {
  const { rows } = await pool.query<{ revoked_reason: string | null }>(
    'SELECT revoked_reason FROM refresh_tokens ORDER BY created_at',
  );
  return rows.map((r) => r.revoked_reason);
}

describe('POST /api/v1/auth/logout', () => {
  it('revokes the session and clears the cookie', async () => {
    await registerUser(app);
    const { refreshToken } = await login(app);

    const res = await postWithRefreshCookie(app, 'logout', refreshToken).expect(200);
    expect(res.body).toEqual({ success: true, data: null, message: 'Logged out' });
    expect(refreshTokenFrom(res)).toBe('');
    expect(refreshSetCookie(res)).toMatch(/Path=\/api\/v1\/auth/);

    const after = await postWithRefreshCookie(app, 'refresh', refreshToken).expect(401);
    expect(errorCode(after)).toBe('INVALID_REFRESH_TOKEN'); // logged out, not "reused"
    expect(await revocationReasons()).toEqual(['LOGOUT']);
  });

  it('revokes the whole session, including tokens issued by earlier rotations', async () => {
    await registerUser(app);
    const original = (await login(app)).refreshToken;
    const current = refreshTokenFrom(await postWithRefreshCookie(app, 'refresh', original)) ?? '';

    // Logging out with an OLD token of the session still ends the session.
    await postWithRefreshCookie(app, 'logout', original).expect(200);

    await postWithRefreshCookie(app, 'refresh', current).expect(401);
    expect(await revocationReasons()).toEqual(['ROTATED', 'LOGOUT']);
  });

  it('only ends the presented session, not the user’s other sessions', async () => {
    await registerUser(app);
    const laptop = (await login(app)).refreshToken;
    const phone = (await login(app)).refreshToken;

    await postWithRefreshCookie(app, 'logout', laptop).expect(200);
    await postWithRefreshCookie(app, 'refresh', phone).expect(200);
  });

  it.each([
    ['no cookie', undefined],
    ['a malformed cookie', 'garbage'],
    ['an unknown token', 'B'.repeat(43)],
  ])('is idempotent: succeeds with %s', async (_label, token) => {
    await postWithRefreshCookie(app, 'logout', token).expect(200);
  });

  it('can be repeated', async () => {
    await registerUser(app);
    const { refreshToken } = await login(app);
    await postWithRefreshCookie(app, 'logout', refreshToken).expect(200);
    await postWithRefreshCookie(app, 'logout', refreshToken).expect(200);
  });

  it('requires a JSON content type (CSRF defence)', async () => {
    await registerUser(app);
    const { refreshToken } = await login(app);
    await request(app)
      .post(`${AUTH}/logout`)
      .set('Cookie', `ys_refresh_token=${refreshToken}`)
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send('a=1')
      .expect(415);
    await postWithRefreshCookie(app, 'refresh', refreshToken).expect(200); // still logged in
  });
});

describe('POST /api/v1/auth/logout-all', () => {
  it('requires authentication', async () => {
    const res = await request(app).post(`${AUTH}/logout-all`).expect(401);
    expect(res.body).toEqual({
      success: false,
      error: { code: 'UNAUTHENTICATED', message: 'Authentication required' },
    });
    expect(res.headers['www-authenticate']).toBe('Bearer');
  });

  it('rejects an invalid access token', async () => {
    const res = await request(app)
      .post(`${AUTH}/logout-all`)
      .set('Authorization', 'Bearer not.a.jwt')
      .expect(401);
    expect(errorCode(res)).toBe('INVALID_TOKEN');
  });

  it('rejects an expired access token with TOKEN_EXPIRED', async () => {
    const user = await registerUser(app);
    const past = new Date(Date.now() - 60 * 60 * 1000);
    const stale = createTokenService({
      keyStore: testKeyStore,
      jwt: testConfig.jwt,
      now: () => past,
    });
    const { token } = await stale.issueAccessToken({ id: user.id, role: 'STUDENT' });

    const res = await request(app)
      .post(`${AUTH}/logout-all`)
      .set('Authorization', `Bearer ${token}`)
      .expect(401);
    expect(errorCode(res)).toBe('TOKEN_EXPIRED');
  });

  it('revokes every session of the caller, and only the caller', async () => {
    await registerUser(app);
    await registerUser(app, { email: 'other@example.com' });
    const laptop = await login(app);
    const phone = await login(app);
    const otherUser = await login(app, {
      email: 'other@example.com',
      password: 'a-long-passphrase',
    });

    const res = await request(app)
      .post(`${AUTH}/logout-all`)
      .set('Authorization', `Bearer ${laptop.accessToken}`)
      .expect(200);
    expect(res.body).toEqual({
      success: true,
      data: { revokedSessions: 2 },
      message: 'Logged out of all sessions',
    });
    expect(refreshTokenFrom(res)).toBe('');

    await postWithRefreshCookie(app, 'refresh', laptop.refreshToken).expect(401);
    await postWithRefreshCookie(app, 'refresh', phone.refreshToken).expect(401);
    await postWithRefreshCookie(app, 'refresh', otherUser.refreshToken).expect(200);
  });

  it('cannot be pointed at another user via headers or body', async () => {
    await registerUser(app);
    const victim = await registerUser(app, { email: 'victim@example.com' });
    const attacker = await login(app);
    const victimSession = await login(app, {
      email: 'victim@example.com',
      password: 'a-long-passphrase',
    });

    await request(app)
      .post(`${AUTH}/logout-all`)
      .set('Authorization', `Bearer ${attacker.accessToken}`)
      .set('X-User-Id', victim.id)
      .send({ userId: victim.id, sub: victim.id })
      .expect(200);

    await postWithRefreshCookie(app, 'refresh', victimSession.refreshToken).expect(200);
  });

  it('succeeds with zero sessions to revoke', async () => {
    const user = await registerUser(app);
    const tokens = createTokenService({ keyStore: testKeyStore, jwt: testConfig.jwt });
    const { token } = await tokens.issueAccessToken({ id: user.id, role: 'STUDENT' });
    const res = await request(app)
      .post(`${AUTH}/logout-all`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(res.body).toMatchObject({ data: { revokedSessions: 0 } });
  });

  it('ignores a token for a user id that does not exist (no error, nothing revoked)', async () => {
    const tokens = createTokenService({ keyStore: testKeyStore, jwt: testConfig.jwt });
    const { token } = await tokens.issueAccessToken({ id: randomUUID(), role: 'STUDENT' });
    await request(app)
      .post(`${AUTH}/logout-all`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
  });
});
