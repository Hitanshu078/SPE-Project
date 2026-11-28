import type { Express } from 'express';
import request, { type Response } from 'supertest';
import { REFRESH_COOKIE_NAME } from '../../src/controllers/auth.controller.js';

export const AUTH = '/api/v1/auth';

export const defaultUser = {
  name: 'Asha Rao',
  email: 'asha@example.com',
  password: 'a-long-passphrase',
};

/** Login body for defaultUser (the login schema is strict: no `name`). */
export const defaultCredentials = { email: defaultUser.email, password: defaultUser.password };

/** The `ys_refresh_token` Set-Cookie header of a response, if any. */
export function refreshSetCookie(res: Response): string | undefined {
  const raw = res.headers['set-cookie'] as unknown;
  const cookies = Array.isArray(raw) ? (raw as string[]) : [];
  return cookies.find((c) => c.startsWith(`${REFRESH_COOKIE_NAME}=`));
}

/** The refresh-token value set by a response ('' when the cookie is being cleared). */
export function refreshTokenFrom(res: Response): string | undefined {
  const cookie = refreshSetCookie(res);
  return cookie?.split(';')[0]?.slice(REFRESH_COOKIE_NAME.length + 1);
}

export async function registerUser(app: Express, overrides: Partial<typeof defaultUser> = {}) {
  const res = await request(app)
    .post(`${AUTH}/register`)
    .send({ ...defaultUser, ...overrides })
    .expect(201);
  return (res.body as { data: { user: { id: string } } }).data.user;
}

export interface LoggedIn {
  accessToken: string;
  refreshToken: string;
  res: Response;
}

export async function login(
  app: Express,
  credentials: { email: string; password: string } = defaultCredentials,
): Promise<LoggedIn> {
  const res = await request(app).post(`${AUTH}/login`).send(credentials).expect(200);
  const refreshToken = refreshTokenFrom(res);
  if (!refreshToken) throw new Error('login did not set a refresh cookie');
  return {
    accessToken: (res.body as { data: { accessToken: string } }).data.accessToken,
    refreshToken,
    res,
  };
}

/** POST to a cookie endpoint the way a browser SPA would (JSON content type, cookie attached). */
export function postWithRefreshCookie(
  app: Express,
  path: 'refresh' | 'logout',
  refreshToken?: string,
) {
  const req = request(app).post(`${AUTH}/${path}`).set('Content-Type', 'application/json');
  if (refreshToken !== undefined) void req.set('Cookie', `${REFRESH_COOKIE_NAME}=${refreshToken}`);
  return req.send('{}');
}
