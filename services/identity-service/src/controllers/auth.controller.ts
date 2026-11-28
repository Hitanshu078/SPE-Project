import { requireAuth } from '@yoursarthi/common';
import type { AuthTokenResponse } from '@yoursarthi/contracts';
import type { CookieOptions, Request, RequestHandler, Response } from 'express';
import type { AppConfig } from '../config/env.js';
import type { AuthService, Session } from '../services/auth.service.js';
import { sendSuccess } from '../utils/http.js';
import type { LoginInput, RegisterInput } from '../validators/auth.validators.js';

export const REFRESH_COOKIE_NAME = 'ys_refresh_token';
/** The cookie is only ever sent to the auth endpoints, never to the rest of the API. */
export const REFRESH_COOKIE_PATH = '/api/v1/auth';

/** Thin HTTP adapters: translate requests into service calls and results into responses. */
export function createAuthController(authService: AuthService, config: AppConfig) {
  const cookieOptions: CookieOptions = {
    httpOnly: true, // unreadable by page scripts, so XSS cannot steal it
    secure: config.refreshCookie.secure, // HTTPS only
    sameSite: 'strict', // never sent on cross-site requests (CSRF)
    path: REFRESH_COOKIE_PATH,
  };

  const setRefreshCookie = (res: Response, session: Session) => {
    res.cookie(REFRESH_COOKIE_NAME, session.refreshToken, {
      ...cookieOptions,
      maxAge: session.refreshTokenTtlSeconds * 1000,
    });
  };
  const clearRefreshCookie = (res: Response) => {
    res.clearCookie(REFRESH_COOKIE_NAME, cookieOptions);
  };
  const presentedRefreshToken = (req: Request): unknown =>
    (req.cookies as Record<string, unknown> | undefined)?.[REFRESH_COOKIE_NAME];

  const tokenResponse = (session: Session): AuthTokenResponse => ({
    accessToken: session.accessToken.token,
    tokenType: 'Bearer',
    expiresIn: session.accessToken.expiresIn,
    user: session.user,
  });

  const register: RequestHandler = async (req, res) => {
    const user = await authService.register(req.body as RegisterInput);
    sendSuccess(res, 201, { user }, 'Registration successful');
  };

  const login: RequestHandler = async (req, res) => {
    const session = await authService.login(req.body as LoginInput);
    setRefreshCookie(res, session);
    sendSuccess(res, 200, tokenResponse(session), 'Login successful');
  };

  const refresh: RequestHandler = async (req, res) => {
    let session: Session;
    try {
      session = await authService.refresh(presentedRefreshToken(req));
    } catch (error) {
      // A rejected token is dead for good: tell the browser to stop sending it.
      clearRefreshCookie(res);
      throw error;
    }
    setRefreshCookie(res, session);
    sendSuccess(res, 200, tokenResponse(session), 'Token refreshed');
  };

  const logout: RequestHandler = async (req, res) => {
    await authService.logout(presentedRefreshToken(req));
    clearRefreshCookie(res);
    sendSuccess(res, 200, null, 'Logged out');
  };

  const logoutAll: RequestHandler = async (req, res) => {
    const { sub } = requireAuth(req);
    const revokedSessions = await authService.logoutAll(sub);
    clearRefreshCookie(res);
    sendSuccess(res, 200, { revokedSessions }, 'Logged out of all sessions');
  };

  return { register, login, refresh, logout, logoutAll };
}
