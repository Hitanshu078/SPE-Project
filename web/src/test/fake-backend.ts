import { Role, type PublicUser } from '@yoursarthi/contracts';
import { delay, HttpResponse } from 'msw';
import { http } from 'msw/http';
import { apiUrl, fail, ok, testUser, tokenResponse } from './msw';

export const TEST_PASSWORD = 'a-long-passphrase';

export interface FakeBackendOptions {
  /** Whether the browser starts with a valid refresh cookie. */
  session?: boolean;
  /** Access-token lifetime in seconds. */
  expiresIn?: number;
  /** Delay before /auth/refresh answers, in ms. */
  refreshDelayMs?: number;
  /** More accounts besides the default test user (who is a STUDENT). */
  users?: PublicUser[];
  /** Whose session the refresh cookie belongs to. Default: the test user. */
  sessionUser?: PublicUser;
}

export const adminUser: PublicUser = {
  ...testUser,
  id: '0b7e3c55-2a43-4a0f-9d55-6d0f3a1c9e01',
  name: 'Admin Iyer',
  email: 'admin@example.com',
  role: 'ADMIN',
  createdAt: '2026-11-01T08:00:00.000Z',
};

/** `count` distinct users of `role`, newest first by createdAt, as the server would list them. */
export function makeUsers(count: number, role: Role, prefix = role.toLowerCase()): PublicUser[] {
  return Array.from({ length: count }, (_, i) => {
    const n = String(i + 1).padStart(2, '0');
    const createdAt = new Date(Date.UTC(2026, 9, 1) - i * 3_600_000).toISOString();
    return {
      ...testUser,
      id: `00000000-0000-4000-8000-${prefix.padEnd(6, 'x').slice(0, 6)}${n.padStart(6, '0')}`,
      name: `${prefix[0]?.toUpperCase() ?? ''}${prefix.slice(1)} ${n}`,
      email: `${prefix}${n}@example.com`,
      role,
      createdAt,
      updatedAt: createdAt,
    };
  });
}

const LIST_PARAMS = new Set(['page', 'pageSize', 'role']);
const ROLES: readonly string[] = Object.values(Role);

/**
 * A tiny in-memory Identity Service for page tests: one user, a session flag standing in for
 * the HttpOnly refresh cookie, and call counters for assertions.
 */
export function createFakeBackend(options: FakeBackendOptions = {}) {
  const state = {
    session: options.session ?? false,
    users: [testUser, adminUser, ...(options.users ?? [])],
    current: options.sessionUser ?? testUser,
    calls: { refresh: 0, login: 0, register: 0, me: 0, logout: 0, logoutAll: 0, list: 0 },
    /** Query strings of every GET /users request, e.g. "page=2&pageSize=20". */
    listQueries: [] as string[],
  };
  let tokenSerial = 0;
  const issue = (user: PublicUser) => {
    state.session = true;
    state.current = user;
    tokenSerial++;
    return ok({ ...tokenResponse(`access-${tokenSerial}`, options.expiresIn ?? 900), user });
  };
  const authorized = (request: Request) =>
    request.headers.get('Authorization')?.startsWith('Bearer access-') === true;

  const handlers = [
    http.post(apiUrl('/auth/refresh'), async () => {
      state.calls.refresh++;
      if (options.refreshDelayMs) await delay(options.refreshDelayMs);
      return state.session ? issue(state.current) : fail(401, 'INVALID_REFRESH_TOKEN');
    }),

    http.post(apiUrl('/auth/login'), async ({ request }) => {
      state.calls.login++;
      const body = (await request.json()) as { email: string; password: string };
      const user = state.users.find((u) => u.email === body.email.trim().toLowerCase());
      return user && body.password === TEST_PASSWORD
        ? issue(user)
        : fail(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
    }),

    http.post(apiUrl('/auth/register'), async ({ request }) => {
      state.calls.register++;
      const body = (await request.json()) as { name: string; email: string; password: string };
      if (body.name.trim().length < 2) {
        return HttpResponse.json(
          {
            success: false,
            error: {
              code: 'VALIDATION_ERROR',
              message: 'Request validation failed',
              details: [{ path: 'name', message: 'must be at least 2 characters' }],
            },
          },
          { status: 400 },
        );
      }
      if (state.users.some((u) => u.email === body.email.toLowerCase())) {
        return fail(409, 'EMAIL_ALREADY_REGISTERED');
      }
      const user: PublicUser = {
        ...testUser,
        id: crypto.randomUUID(),
        name: body.name,
        email: body.email.toLowerCase(),
      };
      state.users.push(user);
      return HttpResponse.json({ success: true, data: { user } }, { status: 201 });
    }),

    http.get(apiUrl('/users/me'), ({ request }) => {
      state.calls.me++;
      return authorized(request) ? ok({ user: state.current }) : fail(401, 'UNAUTHENTICATED');
    }),

    // Mirrors the real endpoint: ADMIN only, strict query validation, newest first.
    http.get(apiUrl('/users'), ({ request }) => {
      state.calls.list++;
      const url = new URL(request.url);
      state.listQueries.push(url.searchParams.toString());
      if (!authorized(request)) return fail(401, 'UNAUTHENTICATED');
      if (state.current.role !== 'ADMIN') return fail(403, 'FORBIDDEN');

      const params = url.searchParams;
      const page = Number(params.get('page') ?? '1');
      const pageSize = Number(params.get('pageSize') ?? '20');
      const role = params.get('role');
      const invalid =
        [...params.keys()].some((key) => !LIST_PARAMS.has(key)) ||
        !Number.isInteger(page) ||
        page < 1 ||
        page > 100_000 ||
        !Number.isInteger(pageSize) ||
        pageSize < 1 ||
        pageSize > 100 ||
        (role !== null && !ROLES.includes(role));
      if (invalid) return fail(400, 'VALIDATION_ERROR');

      const matching = state.users
        .filter((u) => role === null || u.role === role)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
      return ok({
        users: matching.slice((page - 1) * pageSize, page * pageSize),
        pagination: {
          page,
          pageSize,
          total: matching.length,
          totalPages: Math.ceil(matching.length / pageSize),
        },
      });
    }),

    http.post(apiUrl('/auth/logout'), () => {
      state.calls.logout++;
      state.session = false;
      return ok(null, 'Logged out');
    }),

    http.post(apiUrl('/auth/logout-all'), ({ request }) => {
      state.calls.logoutAll++;
      if (!authorized(request)) return fail(401, 'UNAUTHENTICATED');
      state.session = false;
      return ok({ revokedSessions: 2 });
    }),
  ];

  return { state, handlers };
}
