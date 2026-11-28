import { delay } from 'msw';
import { http, HttpResponse } from 'msw/http';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTokenStore } from '../auth/token-store';
import { apiUrl, fail, ok, server, testUser, tokenResponse } from '../test/msw';
import { createApiClient, type ApiClientOptions } from './client';
import { ApiError } from './errors';

beforeAll(() => {
  // Any request without a handler fails the test (msw 3 calls these 'frames').
  server.listen({ onUnhandledFrame: 'error' });
});
afterEach(() => {
  server.resetHandlers();
});
afterAll(() => {
  server.close();
});

/** Rejection of a promise, as a value (for asserting on ApiError fields). */
const rejectionOf = (p: Promise<unknown>) =>
  p.then(
    () => {
      throw new Error('expected the promise to reject');
    },
    (e: unknown) => e as ApiError,
  );

function setup(options: ApiClientOptions = {}) {
  const now = { value: 1_000_000 };
  const tokens = createTokenStore(() => now.value);
  const onSessionEnded = vi.fn();
  const onSessionStarted = vi.fn();
  const client = createApiClient({
    tokenStore: tokens,
    onSessionEnded,
    onSessionStarted,
    ...options,
  });
  return { client, tokens, now, onSessionEnded, onSessionStarted };
}

/** /users/me answers 200 only for `validToken`, otherwise 401 TOKEN_EXPIRED; counts hits. */
function meEndpoint(validToken: string) {
  const hits: (string | null)[] = [];
  server.use(
    http.get(apiUrl('/users/me'), ({ request }) => {
      const auth = request.headers.get('Authorization');
      hits.push(auth);
      return auth === `Bearer ${validToken}` ? ok({ user: testUser }) : fail(401, 'TOKEN_EXPIRED');
    }),
  );
  return hits;
}

/** /auth/refresh issues `newToken` after an optional delay; counts calls. */
function refreshEndpoint(newToken: string, ms = 0) {
  const calls: Request[] = [];
  server.use(
    http.post(apiUrl('/auth/refresh'), async ({ request }) => {
      calls.push(request.clone());
      if (ms) await delay(ms);
      return ok(tokenResponse(newToken), 'Token refreshed');
    }),
  );
  return calls;
}

describe('requests and responses', () => {
  it('returns `data` from the success envelope and attaches the in-memory token', async () => {
    const { client, tokens } = setup();
    tokens.set('good', 900);
    const hits = meEndpoint('good');

    await expect(client.users.me()).resolves.toEqual({ user: testUser });
    expect(hits).toEqual(['Bearer good']);
  });

  it('sends no Authorization header on public endpoints, even with a token in memory', async () => {
    const { client, tokens } = setup();
    tokens.set('good', 900);
    let auth: string | null = 'unset';
    server.use(
      http.post(apiUrl('/auth/login'), ({ request }) => {
        auth = request.headers.get('Authorization');
        return ok(tokenResponse('new'));
      }),
    );
    await client.auth.login({ email: 'a@example.com', password: 'pw' });
    expect(auth).toBeNull();
  });

  it('sends cookies only to the same origin', async () => {
    const fetchSpy = vi.fn((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
    const { client } = setup({ fetch: fetchSpy });
    refreshEndpoint('t');
    await client.refreshSession();
    expect(fetchSpy.mock.calls[0]?.[1]?.credentials).toBe('same-origin');
  });

  it('turns the error envelope into an ApiError with status, code and details', async () => {
    const { client } = setup();
    server.use(
      http.post(apiUrl('/auth/register'), () =>
        HttpResponse.json(
          {
            success: false,
            error: {
              code: 'VALIDATION_ERROR',
              message: 'Request validation failed',
              details: [
                { path: 'email', message: 'must be a valid email address' },
                { path: 'password', message: 'must be at least 8 characters' },
                { path: 'email', message: 'second email issue (ignored)' },
              ],
            },
          },
          { status: 400 },
        ),
      ),
    );

    const error = await rejectionOf(
      client.auth.register({ name: 'A', email: 'nope', password: 'x' }),
    );
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });
    expect(error.fieldErrors()).toEqual({
      email: 'must be a valid email address',
      password: 'must be at least 8 characters',
    });
  });

  it.each([
    ['an HTML error page from a proxy', () => new HttpResponse('<h1>502</h1>', { status: 502 })],
    ['JSON that is not the envelope', () => HttpResponse.json({ hello: 'world' })],
    ['an error code this build does not know', () => fail(400, 'BRAND_NEW_CODE')],
  ])('reports UNEXPECTED_RESPONSE for %s', async (_label, respond) => {
    const { client } = setup();
    server.use(http.post(apiUrl('/auth/login'), respond));
    const error = await rejectionOf(client.auth.login({ email: 'a@example.com', password: 'pw' }));
    expect(error.code).toBe('UNEXPECTED_RESPONSE');
  });

  it('reports NETWORK_ERROR (status 0) when the request never gets a response', async () => {
    const { client } = setup();
    server.use(http.post(apiUrl('/auth/login'), () => HttpResponse.error()));
    const error = await rejectionOf(client.auth.login({ email: 'a@example.com', password: 'pw' }));
    expect(error).toMatchObject({ status: 0, code: 'NETWORK_ERROR' });
  });

  it('builds the users list query string', async () => {
    const { client, tokens } = setup();
    tokens.set('good', 900);
    let url = '';
    server.use(
      http.get(apiUrl('/users'), ({ request }) => {
        url = request.url;
        return ok({ users: [], pagination: { page: 2, pageSize: 10, total: 0, totalPages: 0 } });
      }),
    );
    await client.users.list({ page: 2, pageSize: 10, role: 'FACULTY' });
    expect(new URL(url).search).toBe('?page=2&pageSize=10&role=FACULTY');
  });
});

describe('refresh and retry', () => {
  it('refreshes once and retries once after TOKEN_EXPIRED', async () => {
    const { client, tokens, onSessionStarted } = setup();
    tokens.set('stale', 900);
    const meHits = meEndpoint('fresh');
    const refreshes = refreshEndpoint('fresh');

    await expect(client.users.me()).resolves.toEqual({ user: testUser });
    expect(meHits).toEqual(['Bearer stale', 'Bearer fresh']);
    expect(refreshes).toHaveLength(1);
    expect(tokens.get()).toBe('fresh');
    expect(onSessionStarted).toHaveBeenCalledOnce();
  });

  it('also recovers from INVALID_TOKEN (e.g. after an emergency key rotation)', async () => {
    const { client, tokens } = setup();
    tokens.set('signed-by-revoked-key', 900);
    server.use(
      http.get(apiUrl('/users/me'), ({ request }) =>
        request.headers.get('Authorization') === 'Bearer fresh'
          ? ok({ user: testUser })
          : fail(401, 'INVALID_TOKEN'),
      ),
    );
    refreshEndpoint('fresh');
    await expect(client.users.me()).resolves.toEqual({ user: testUser });
  });

  it('makes exactly ONE refresh request for 5 concurrent calls with an expired token', async () => {
    const { client, tokens } = setup();
    tokens.set('stale', 900);
    const meHits = meEndpoint('fresh');
    const refreshes = refreshEndpoint('fresh', 50); // slow, so all 5 overlap

    const results = await Promise.all(Array.from({ length: 5 }, () => client.users.me()));

    expect(results).toHaveLength(5);
    expect(refreshes).toHaveLength(1);
    expect(meHits.filter((h) => h === 'Bearer stale')).toHaveLength(5);
    expect(meHits.filter((h) => h === 'Bearer fresh')).toHaveLength(5);
  });

  it('starts a new refresh for a later expiry (the single flight resets)', async () => {
    const { client } = setup();
    const refreshes = refreshEndpoint('t1');
    await client.refreshSession();
    await client.refreshSession();
    expect(refreshes).toHaveLength(2);
  });

  it('retries only once: a second 401 is returned to the caller, no loop', async () => {
    const { client, tokens } = setup();
    tokens.set('stale', 900);
    const meHits = meEndpoint('never-valid');
    const refreshes = refreshEndpoint('also-rejected');

    const error = await rejectionOf(client.users.me());
    expect(error.code).toBe('TOKEN_EXPIRED');
    expect(meHits).toHaveLength(2);
    expect(refreshes).toHaveLength(1);
  });

  it('refreshes up front when the token is about to expire, avoiding a 401', async () => {
    const { client, tokens } = setup();
    tokens.set('stale', 3); // 3 s left: inside the 5 s safety margin
    const meHits = meEndpoint('fresh');
    const refreshes = refreshEndpoint('fresh');

    await client.users.me();
    expect(refreshes).toHaveLength(1);
    expect(meHits).toEqual(['Bearer fresh']); // never sent the stale token
  });

  it.each([
    ['403 FORBIDDEN', () => fail(403, 'FORBIDDEN')],
    ['401 UNAUTHENTICATED', () => fail(401, 'UNAUTHENTICATED')],
    ['500 INTERNAL_ERROR', () => fail(500, 'INTERNAL_ERROR')],
  ])('does not refresh on %s', async (_label, respond) => {
    const { client, tokens } = setup();
    tokens.set('good', 900);
    server.use(http.get(apiUrl('/users'), respond));
    const refreshes = refreshEndpoint('x');
    await expect(client.users.list()).rejects.toBeInstanceOf(ApiError);
    expect(refreshes).toHaveLength(0);
  });

  it('sends the refresh request as JSON with a "{}" body (the server requires it)', async () => {
    const { client } = setup();
    const refreshes = refreshEndpoint('t');
    await client.refreshSession();
    const request = refreshes[0];
    expect(request?.headers.get('Content-Type')).toBe('application/json');
    expect(request?.headers.get('Authorization')).toBeNull();
    expect(await request?.text()).toBe('{}');
  });

  it('runs the refresh inside the cross-tab lock', async () => {
    const order: string[] = [];
    let lockCalls = 0;
    const withRefreshLock = async <T>(task: () => Promise<T>): Promise<T> => {
      lockCalls++;
      order.push('lock acquired');
      const result = await task();
      order.push('lock released');
      return result;
    };
    const { client } = setup({ withRefreshLock });
    server.use(
      http.post(apiUrl('/auth/refresh'), () => {
        order.push('refresh request');
        return ok(tokenResponse('t'));
      }),
    );

    await client.refreshSession();
    expect(lockCalls).toBe(1);
    expect(order).toEqual(['lock acquired', 'refresh request', 'lock released']);
  });
});

describe('ending sessions', () => {
  it('ends the session with reason "reused" on REFRESH_TOKEN_REUSED', async () => {
    const { client, tokens, onSessionEnded } = setup();
    tokens.set('stale', 900);
    meEndpoint('fresh');
    server.use(http.post(apiUrl('/auth/refresh'), () => fail(401, 'REFRESH_TOKEN_REUSED')));

    const error = await rejectionOf(client.users.me());
    expect(error.code).toBe('REFRESH_TOKEN_REUSED');
    expect(tokens.get()).toBeNull();
    expect(onSessionEnded).toHaveBeenCalledExactlyOnceWith('reused');
  });

  it('ends the session with reason "expired" on INVALID_REFRESH_TOKEN', async () => {
    const { client, tokens, onSessionEnded } = setup();
    tokens.set('stale', 900);
    meEndpoint('fresh');
    server.use(http.post(apiUrl('/auth/refresh'), () => fail(401, 'INVALID_REFRESH_TOKEN')));

    await expect(client.users.me()).rejects.toMatchObject({ code: 'INVALID_REFRESH_TOKEN' });
    expect(onSessionEnded).toHaveBeenCalledExactlyOnceWith('expired');
  });

  it('does NOT report an ended session when a silent restore finds no session (page load)', async () => {
    const { client, onSessionEnded } = setup();
    server.use(http.post(apiUrl('/auth/refresh'), () => fail(401, 'INVALID_REFRESH_TOKEN')));
    await expect(client.refreshSession()).rejects.toMatchObject({ code: 'INVALID_REFRESH_TOKEN' });
    expect(onSessionEnded).not.toHaveBeenCalled();
  });

  it('keeps the session through transient refresh failures (network, 5xx)', async () => {
    const { client, tokens, onSessionEnded } = setup();
    tokens.set('stale', 900);
    meEndpoint('fresh');
    server.use(http.post(apiUrl('/auth/refresh'), () => HttpResponse.error()));

    await expect(client.users.me()).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
    expect(tokens.get()).toBe('stale');
    expect(onSessionEnded).not.toHaveBeenCalled();
  });

  it('logout clears the token even if the request fails', async () => {
    const { client, tokens } = setup();
    tokens.set('good', 900);
    server.use(http.post(apiUrl('/auth/logout'), () => HttpResponse.error()));
    await expect(client.auth.logout()).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
    expect(tokens.get()).toBeNull();
  });

  it('logout-all is authenticated and clears the token', async () => {
    const { client, tokens } = setup();
    tokens.set('good', 900);
    let auth: string | null = null;
    server.use(
      http.post(apiUrl('/auth/logout-all'), ({ request }) => {
        auth = request.headers.get('Authorization');
        return ok({ revokedSessions: 2 });
      }),
    );
    await expect(client.auth.logoutAll()).resolves.toEqual({ revokedSessions: 2 });
    expect(auth).toBe('Bearer good');
    expect(tokens.get()).toBeNull();
  });

  it('logout-all keeps the session when the request fails, so the user can retry', async () => {
    const { client, tokens } = setup();
    tokens.set('good', 900);
    server.use(http.post(apiUrl('/auth/logout-all'), () => HttpResponse.error()));
    await expect(client.auth.logoutAll()).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
    expect(tokens.get()).toBe('good');
  });
});

describe('token storage', () => {
  it('never writes the access token to Web Storage or document.cookie', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    const { client, tokens } = setup();
    server.use(http.post(apiUrl('/auth/login'), () => ok(tokenResponse('secret-login-token'))));
    refreshEndpoint('secret-refreshed-token');
    meEndpoint('secret-refreshed-token');

    await client.auth.login({ email: 'a@example.com', password: 'pw' });
    tokens.set('stale', 900);
    await client.users.me();

    expect(setItem).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    expect(document.cookie).not.toMatch(/secret/);
    expect(tokens.get()).toBe('secret-refreshed-token'); // it lives only here, in memory
  });
});
