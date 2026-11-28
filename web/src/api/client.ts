import {
  ErrorCode,
  type ApiFailure,
  type ApiSuccess,
  type AuthTokenResponse,
  type Pagination,
  type PublicUser,
  type Role,
} from '@yoursarthi/contracts';
import { createTokenStore, type TokenStore } from '../auth/token-store';
import { ApiError, ClientErrorCode } from './errors';

/** Why a live session ended without the user asking for it. */
export type SessionEndReason = 'expired' | 'reused';

export interface ApiClientOptions {
  /** API root, relative to the page origin. The dev proxy and the ingress both serve /api. */
  baseUrl?: string;
  fetch?: typeof fetch;
  tokenStore?: TokenStore;
  /**
   * Runs `task` while holding a lock shared by every tab of this origin, so two tabs never
   * present the same refresh token (the server would treat that as token theft).
   * Default: the Web Locks API where available, otherwise no lock.
   */
  withRefreshLock?: <T>(task: () => Promise<T>) => Promise<T>;
  /** A live session ended (refresh token expired, revoked, or reused). */
  onSessionEnded?: (reason: SessionEndReason) => void;
  /** A new access token was obtained (login or refresh). */
  onSessionStarted?: (session: AuthTokenResponse) => void;
}

export interface ListUsersParams {
  page?: number;
  pageSize?: number;
  role?: Role;
}

/** Refresh shortly before the token actually expires, rather than waiting for a 401. */
const EXPIRY_MARGIN_MS = 5_000;
/** Codes after which one refresh-and-retry can succeed. */
const RETRY_AFTER_REFRESH = new Set<string>([ErrorCode.TOKEN_EXPIRED, ErrorCode.INVALID_TOKEN]);
const KNOWN_CODES = new Set<string>(Object.values(ErrorCode));

const defaultRefreshLock = <T>(task: () => Promise<T>): Promise<T> =>
  'locks' in navigator ? navigator.locks.request('yoursarthi:auth-refresh', task) : task();

interface SendOptions {
  body?: unknown;
  /** Attach the in-memory access token. */
  auth: boolean;
}

function isEnvelope(value: unknown): value is ApiSuccess<unknown> | ApiFailure {
  if (typeof value !== 'object' || value === null || !('success' in value)) return false;
  if (value.success === true) return 'data' in value;
  if (value.success !== false || !('error' in value)) return false;
  const { error } = value as { error: unknown };
  return typeof error === 'object' && error !== null && 'code' in error && 'message' in error;
}

export function createApiClient(options: ApiClientOptions = {}) {
  const baseUrl = options.baseUrl ?? '/api/v1';
  const fetchFn = options.fetch ?? ((input, init) => fetch(input, init));
  const tokens = options.tokenStore ?? createTokenStore();
  const withRefreshLock = options.withRefreshLock ?? defaultRefreshLock;

  /** One HTTP round trip: envelope in, data or ApiError out. */
  async function send<T>(method: string, path: string, opts: SendOptions): Promise<T> {
    const headers = new Headers({ Accept: 'application/json' });
    if (opts.body !== undefined) headers.set('Content-Type', 'application/json');
    const token = opts.auth ? tokens.get() : null;
    if (token) headers.set('Authorization', `Bearer ${token}`);

    let response: Response;
    try {
      response = await fetchFn(new URL(`${baseUrl}${path}`, window.location.origin), {
        method,
        headers,
        // Cookies go only to our own origin (the refresh cookie is scoped to /api/v1/auth).
        credentials: 'same-origin',
        ...(opts.body !== undefined && { body: JSON.stringify(opts.body) }),
      });
    } catch (cause) {
      throw new ApiError(0, ClientErrorCode.NETWORK_ERROR, 'Network request failed', { cause });
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch (cause) {
      throw new ApiError(
        response.status,
        ClientErrorCode.UNEXPECTED_RESPONSE,
        'Response was not JSON',
        {
          cause,
        },
      );
    }
    if (!isEnvelope(payload)) {
      throw new ApiError(
        response.status,
        ClientErrorCode.UNEXPECTED_RESPONSE,
        'Unexpected response shape',
      );
    }
    if (payload.success) return payload.data as T;

    const { code, message, details } = payload.error;
    // A code this build does not know (e.g. a newer server) is treated as unexpected.
    const knownCode = KNOWN_CODES.has(code) ? code : ClientErrorCode.UNEXPECTED_RESPONSE;
    throw new ApiError(response.status, knownCode, message, { details });
  }

  let refreshInFlight: Promise<AuthTokenResponse> | null = null;

  /**
   * Exchanges the refresh cookie for a new access token. Concurrent callers share ONE request
   * (single flight), and the request runs under a cross-tab lock.
   */
  function refreshSession(): Promise<AuthTokenResponse> {
    refreshInFlight ??= (async () => {
      // Only a session that was actually live can "end"; a failed silent restore on page load
      // (the user simply is not logged in) must not be reported as an expired session.
      const hadSession = tokens.get() !== null;
      try {
        const session = await withRefreshLock(() =>
          send<AuthTokenResponse>('POST', '/auth/refresh', { body: {}, auth: false }),
        );
        tokens.set(session.accessToken, session.expiresIn);
        options.onSessionStarted?.(session);
        return session;
      } catch (error) {
        const ended =
          error instanceof ApiError &&
          (error.code === ErrorCode.INVALID_REFRESH_TOKEN ||
            error.code === ErrorCode.REFRESH_TOKEN_REUSED);
        if (ended) {
          tokens.clear();
          if (hadSession) {
            options.onSessionEnded?.(
              error.code === ErrorCode.REFRESH_TOKEN_REUSED ? 'reused' : 'expired',
            );
          }
        }
        // Network errors and 5xx keep the session: they are transient.
        throw error;
      } finally {
        refreshInFlight = null;
      }
    })();
    return refreshInFlight;
  }

  /** An authenticated call: refreshes up front if the token is about to expire, retries once. */
  async function authed<T>(method: string, path: string, body?: unknown): Promise<T> {
    const msLeft = tokens.msUntilExpiry();
    if (msLeft !== null && msLeft <= EXPIRY_MARGIN_MS) await refreshSession();

    try {
      return await send<T>(method, path, { body, auth: true });
    } catch (error) {
      if (
        !(error instanceof ApiError) ||
        error.status !== 401 ||
        !RETRY_AFTER_REFRESH.has(error.code)
      ) {
        throw error;
      }
      await refreshSession();
      return send<T>(method, path, { body, auth: true }); // exactly one retry
    }
  }

  function startSession(session: AuthTokenResponse): AuthTokenResponse {
    tokens.set(session.accessToken, session.expiresIn);
    options.onSessionStarted?.(session);
    return session;
  }

  return {
    tokens,
    refreshSession,

    auth: {
      register: (input: { name: string; email: string; password: string }) =>
        send<{ user: PublicUser }>('POST', '/auth/register', { body: input, auth: false }),

      login: async (credentials: { email: string; password: string }) =>
        startSession(
          await send<AuthTokenResponse>('POST', '/auth/login', { body: credentials, auth: false }),
        ),

      /** Ends this session. Local state is cleared even if the request fails (e.g. offline). */
      logout: async () => {
        try {
          await send<null>('POST', '/auth/logout', { body: {}, auth: false });
        } finally {
          tokens.clear();
        }
      },

      /**
       * Ends every session of the user (all devices). If the request fails, the session is
       * kept: the caller is still signed in (here and elsewhere) and can simply try again.
       */
      logoutAll: async () => {
        const result = await authed<{ revokedSessions: number }>('POST', '/auth/logout-all');
        tokens.clear();
        return result;
      },
    },

    users: {
      me: () => authed<{ user: PublicUser }>('GET', '/users/me'),

      list: (params: ListUsersParams = {}) => {
        const query = new URLSearchParams();
        if (params.page !== undefined) query.set('page', String(params.page));
        if (params.pageSize !== undefined) query.set('pageSize', String(params.pageSize));
        if (params.role) query.set('role', params.role);
        const qs = query.toString();
        return authed<{ users: PublicUser[]; pagination: Pagination }>(
          'GET',
          `/users${qs ? `?${qs}` : ''}`,
        );
      },
    },
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;
