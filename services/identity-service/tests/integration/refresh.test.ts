import { createAccessTokenVerifier } from '@yoursarthi/common';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { REFRESH_COOKIE_NAME } from '../../src/controllers/auth.controller.js';
import { hashRefreshToken } from '../../src/utils/refresh-token.js';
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

interface TokenRow {
  id: string;
  family_id: string;
  revoked_at: Date | null;
  revoked_reason: string | null;
  replaced_by_token_id: string | null;
}

async function tokenRow(refreshToken: string): Promise<TokenRow | undefined> {
  const { rows } = await pool.query<TokenRow>(
    `SELECT id, family_id, revoked_at, revoked_reason, replaced_by_token_id
     FROM refresh_tokens WHERE token_hash = $1`,
    [hashRefreshToken(refreshToken)],
  );
  return rows[0];
}

const errorCode = (res: request.Response) =>
  (res.body as { error?: { code?: string } }).error?.code;

describe('POST /api/v1/auth/refresh: rotation', () => {
  it('issues a new access token and a NEW refresh token, and retires the old one', async () => {
    const user = await registerUser(app);
    const first = await login(app);

    const res = await postWithRefreshCookie(app, 'refresh', first.refreshToken).expect(200);
    const rotated = refreshTokenFrom(res);

    expect(res.body).toMatchObject({
      success: true,
      data: { tokenType: 'Bearer', expiresIn: 900, user: { id: user.id } },
      message: 'Token refreshed',
    });
    const { accessToken } = (res.body as { data: { accessToken: string } }).data;
    await expect(verifier.verify(accessToken)).resolves.toMatchObject({ sub: user.id });

    expect(rotated).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(rotated).not.toBe(first.refreshToken);
    expect(refreshSetCookie(res)).toMatch(/HttpOnly/i);

    const oldRow = await tokenRow(first.refreshToken);
    const newRow = await tokenRow(rotated ?? '');
    expect(oldRow).toMatchObject({ revoked_reason: 'ROTATED', replaced_by_token_id: newRow?.id });
    expect(newRow).toMatchObject({ revoked_at: null, family_id: oldRow?.family_id });
  });

  it('can rotate repeatedly; each token works exactly once', async () => {
    await registerUser(app);
    let token = (await login(app)).refreshToken;
    for (let i = 0; i < 3; i++) {
      const res = await postWithRefreshCookie(app, 'refresh', token).expect(200);
      token = refreshTokenFrom(res) ?? '';
    }
    const { rows } = await pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM refresh_tokens WHERE revoked_reason = 'ROTATED'`,
    );
    expect(rows[0]?.n).toBe(3);
  });

  it('picks up a role change at the next refresh', async () => {
    await registerUser(app);
    const { refreshToken } = await login(app);
    await pool.query(`UPDATE users SET role = 'FACULTY'`);

    const res = await postWithRefreshCookie(app, 'refresh', refreshToken).expect(200);
    const { accessToken } = (res.body as { data: { accessToken: string } }).data;
    await expect(verifier.verify(accessToken)).resolves.toMatchObject({ role: 'FACULTY' });
  });
});

describe('POST /api/v1/auth/refresh: replay detection', () => {
  it('revokes the whole session when an already-rotated token is reused', async () => {
    await registerUser(app);
    const stolen = (await login(app)).refreshToken;
    const legit = refreshTokenFrom(await postWithRefreshCookie(app, 'refresh', stolen).expect(200));

    // The attacker (or a confused client) replays the old token.
    const replay = await postWithRefreshCookie(app, 'refresh', stolen).expect(401);
    expect(errorCode(replay)).toBe('REFRESH_TOKEN_REUSED');
    expect(refreshTokenFrom(replay)).toBe(''); // cookie cleared

    // The legitimate holder's newer token is now dead too: the session is over.
    const after = await postWithRefreshCookie(app, 'refresh', legit).expect(401);
    expect(errorCode(after)).toBe('INVALID_REFRESH_TOKEN');

    const { rows } = await pool.query<{ revoked_reason: string }>(
      'SELECT revoked_reason FROM refresh_tokens ORDER BY created_at',
    );
    expect(rows.map((r) => r.revoked_reason)).toEqual(['ROTATED', 'REUSE_DETECTED']);
  });

  it('leaves the user’s other sessions untouched', async () => {
    await registerUser(app);
    const laptop = (await login(app)).refreshToken;
    const phone = (await login(app)).refreshToken;

    await postWithRefreshCookie(app, 'refresh', laptop).expect(200);
    await postWithRefreshCookie(app, 'refresh', laptop).expect(401); // replay kills the laptop session

    await postWithRefreshCookie(app, 'refresh', phone).expect(200);
  });

  it('lets exactly one of several concurrent refreshes win; the rest count as reuse', async () => {
    await registerUser(app);
    const { refreshToken } = await login(app);

    const responses = await Promise.all(
      Array.from({ length: 5 }, () => postWithRefreshCookie(app, 'refresh', refreshToken)),
    );
    const statuses = responses.map((r) => r.status).sort();
    expect(statuses).toEqual([200, 401, 401, 401, 401]);
    for (const r of responses.filter((x) => x.status === 401)) {
      expect(errorCode(r)).toBe('REFRESH_TOKEN_REUSED');
    }

    // Exactly one rotation happened (the row lock serialised the requests), and the replay
    // then revoked the winner's token as well, so nothing in the family is still usable.
    const { rows } = await pool.query<{ total: number; active: number; rotated: number }>(
      `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE revoked_at IS NULL)::int AS active,
              count(*) FILTER (WHERE revoked_reason = 'ROTATED')::int AS rotated
       FROM refresh_tokens`,
    );
    expect(rows[0]).toEqual({ total: 2, active: 0, rotated: 1 });
  });
});

describe('POST /api/v1/auth/refresh: rejected tokens', () => {
  it.each([
    ['no cookie', undefined],
    ['an empty cookie', ''],
    ['a malformed token', 'not-a-refresh-token'],
    ['an unknown but well-formed token', 'A'.repeat(43)],
  ])('answers 401 INVALID_REFRESH_TOKEN for %s and clears the cookie', async (_label, token) => {
    const res = await postWithRefreshCookie(app, 'refresh', token).expect(401);
    expect(res.body).toEqual({
      success: false,
      error: { code: 'INVALID_REFRESH_TOKEN', message: 'Session is invalid or has expired' },
    });
    expect(refreshSetCookie(res)).toMatch(/Expires=Thu, 01 Jan 1970/);
  });

  it('rejects an expired refresh token', async () => {
    await registerUser(app);
    const { refreshToken } = await login(app);
    await pool.query(
      `UPDATE refresh_tokens SET created_at = now() - interval '8 days',
                                 expires_at = now() - interval '1 day'`,
    );
    const res = await postWithRefreshCookie(app, 'refresh', refreshToken).expect(401);
    expect(errorCode(res)).toBe('INVALID_REFRESH_TOKEN');
  });

  it('rejects refresh for a user disabled after login', async () => {
    await registerUser(app);
    const { refreshToken } = await login(app);
    await pool.query('UPDATE users SET is_active = false');
    const res = await postWithRefreshCookie(app, 'refresh', refreshToken).expect(401);
    expect(errorCode(res)).toBe('INVALID_REFRESH_TOKEN');
  });

  it('ignores a refresh token sent in the body: only the HttpOnly cookie counts', async () => {
    await registerUser(app);
    const { refreshToken } = await login(app);
    const res = await request(app)
      .post(`${AUTH}/refresh`)
      .send({ refreshToken, [REFRESH_COOKIE_NAME]: refreshToken })
      .expect(401);
    expect(errorCode(res)).toBe('INVALID_REFRESH_TOKEN');
  });
});

describe('POST /api/v1/auth/refresh: CSRF defence', () => {
  it.each([
    ['no Content-Type', undefined],
    ['a form submission', 'application/x-www-form-urlencoded'],
    ['multipart', 'multipart/form-data; boundary=x'],
    ['text/plain', 'text/plain'],
  ])('answers 415 for %s and does not rotate the token', async (_label, contentType) => {
    await registerUser(app);
    const { refreshToken } = await login(app);

    const req = request(app)
      .post(`${AUTH}/refresh`)
      .set('Cookie', `${REFRESH_COOKIE_NAME}=${refreshToken}`);
    if (contentType) void req.set('Content-Type', contentType);
    const res = await req.send(contentType ? 'x=1' : undefined).expect(415);
    expect(errorCode(res)).toBe('UNSUPPORTED_MEDIA_TYPE');

    expect((await tokenRow(refreshToken))?.revoked_at).toBeNull();
    await postWithRefreshCookie(app, 'refresh', refreshToken).expect(200);
  });
});
