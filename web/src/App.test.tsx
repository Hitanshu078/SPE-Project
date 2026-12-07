import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay } from 'msw';
import { http, HttpResponse, type HttpHandler } from 'msw/http';
import { StrictMode } from 'react';
import { createMemoryRouter, RouterProvider, type InitialEntry } from 'react-router';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { AuthProvider } from './auth/AuthProvider';
import { refreshDelayMs } from './auth/refresh-schedule';
import { routes } from './routes';
import {
  adminUser,
  createFakeBackend,
  makeUsers,
  TEST_PASSWORD,
  type FakeBackendOptions,
} from './test/fake-backend';
import { apiUrl, fail, ok, server, testUser, tokenResponse } from './test/msw';

// Requests still in flight when a test ends (e.g. the profile re-read after the assertions
// passed). msw picks the handler when a request arrives, so without draining them a late
// request from one test would be answered, and counted, by the NEXT test's fake backend.
const inFlight = new Set<string>();
server.events.on('request:start', ({ requestId }) => inFlight.add(requestId));
server.events.on('request:end', ({ requestId }) => inFlight.delete(requestId));

beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
});
afterEach(async () => {
  await waitFor(() => {
    expect(inFlight.size).toBe(0);
  });
  server.resetHandlers();
});
afterAll(() => {
  server.close();
});

/** Renders the real app (routes + AuthProvider) in StrictMode, as in development. */
function renderApp(
  entry: InitialEntry = '/',
  backendOptions: FakeBackendOptions = {},
  /** Handlers that replace parts of the fake backend for this test. */
  overrides: HttpHandler[] = [],
) {
  const backend = createFakeBackend(backendOptions);
  // msw uses the FIRST matching handler, so overrides must come before the fake backend.
  server.use(...overrides, ...backend.handlers);
  const router = createMemoryRouter(routes, { initialEntries: [entry] });
  render(
    <StrictMode>
      <AuthProvider>
        <RouterProvider router={router} />
      </AuthProvider>
    </StrictMode>,
  );
  return { backend, router, user: userEvent.setup() };
}

async function signIn(user: ReturnType<typeof userEvent.setup>, email = testUser.email) {
  await user.type(await screen.findByLabelText('Email address'), email);
  await user.type(screen.getByLabelText('Password'), TEST_PASSWORD);
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
}

describe('session restore on page load', () => {
  it('restores an existing session with ONE refresh request, even under StrictMode', async () => {
    const { backend, router } = renderApp('/', { session: true });

    expect(await screen.findByRole('heading', { name: testUser.name })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'My profile' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/');
    expect(backend.state.calls.refresh).toBe(1);
  });

  it('shows a loading state while the session is being restored', async () => {
    renderApp('/', { session: true, refreshDelayMs: 150 });
    expect(screen.getByRole('status')).toHaveTextContent('Loading your session');
    expect(await screen.findByRole('heading', { name: testUser.name })).toBeInTheDocument();
  });

  it('sends visitors without a session to the login page, without a scary notice', async () => {
    const { router } = renderApp('/');
    expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/login');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('explains when the server could not be reached', async () => {
    renderApp('/', {}, [http.post(apiUrl('/auth/refresh'), () => HttpResponse.error())]);
    expect(await screen.findByText(/could not reach the server/i)).toBeInTheDocument();
  });
});

describe('signing in', () => {
  it('signs in and lands on the profile', async () => {
    const { user, router, backend } = renderApp('/login');
    await signIn(user);

    expect(await screen.findByRole('heading', { name: testUser.name })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/');
    expect(backend.state.calls.login).toBe(1);
  });

  it('shows a clear error for wrong credentials and stays on the form', async () => {
    const { user, router } = renderApp('/login');
    await user.type(await screen.findByLabelText('Email address'), testUser.email);
    await user.type(screen.getByLabelText('Password'), 'wrong-password');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Incorrect email or password.');
    expect(router.state.location.pathname).toBe('/login');
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeEnabled();
  });

  it('shows a rate-limit message', async () => {
    const { user } = renderApp('/login', {}, [
      http.post(apiUrl('/auth/login'), () => fail(429, 'RATE_LIMITED')),
    ]);
    await signIn(user);
    expect(await screen.findByRole('alert')).toHaveTextContent(/too many attempts/i);
  });

  it('returns the user to the page they were trying to open', async () => {
    const { user, router } = renderApp({
      pathname: '/login',
      state: { from: { pathname: '/', search: '?tab=sessions' } },
    });
    await signIn(user);
    await screen.findByRole('heading', { name: testUser.name });
    expect(router.state.location.search).toBe('?tab=sessions');
  });

  it('sends already signed-in users from /login to the app', async () => {
    const { router } = renderApp('/login', { session: true });
    expect(await screen.findByRole('heading', { name: testUser.name })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/');
  });
});

describe('registration', () => {
  it('creates the account, signs in, and opens the profile', async () => {
    const { user, backend } = renderApp('/register');
    await user.type(await screen.findByLabelText('Full name'), 'Ravi Kumar');
    await user.type(screen.getByLabelText('Email address'), 'ravi@example.com');
    await user.type(screen.getByLabelText('Password'), TEST_PASSWORD);
    await user.click(screen.getByRole('button', { name: 'Create account' }));

    expect(await screen.findByRole('heading', { name: 'Ravi Kumar' })).toBeInTheDocument();
    expect(backend.state.calls).toMatchObject({ register: 1, login: 1 });
  });

  it('explains a duplicate email and offers to sign in instead', async () => {
    const { user } = renderApp('/register');
    await user.type(await screen.findByLabelText('Full name'), 'Asha Again');
    await user.type(screen.getByLabelText('Email address'), testUser.email);
    await user.type(screen.getByLabelText('Password'), TEST_PASSWORD);
    await user.click(screen.getByRole('button', { name: 'Create account' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/already exists/i);
    expect(within(alert).getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/login');
    expect(screen.getByLabelText('Email address')).toHaveAttribute('aria-invalid', 'true');
  });

  it('shows server validation messages on the right field', async () => {
    const { user } = renderApp('/register');
    await user.type(await screen.findByLabelText('Full name'), 'X');
    await user.type(screen.getByLabelText('Email address'), 'x@example.com');
    await user.type(screen.getByLabelText('Password'), TEST_PASSWORD);
    await user.click(screen.getByRole('button', { name: 'Create account' }));

    const name = screen.getByLabelText('Full name');
    await waitFor(() => {
      expect(name).toHaveAttribute('aria-invalid', 'true');
    });
    expect(name).toHaveAccessibleDescription('must be at least 2 characters');
  });
});

describe('the signed-in shell', () => {
  it('shows the user and role-based navigation', async () => {
    renderApp('/', { session: true });
    const nav = await screen.findByRole('complementary', { name: 'Main navigation' });
    expect(within(nav).getByText('Student portal')).toBeInTheDocument();
    expect(within(nav).getByText(testUser.email)).toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: 'My profile' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  it('re-reads the profile from the server once (no request loop)', async () => {
    const { backend } = renderApp('/', { session: true });
    await screen.findByRole('heading', { name: testUser.name });
    // Give any accidental effect loop time to show itself.
    await new Promise((resolve) => setTimeout(resolve, 100));
    // StrictMode runs effects twice in development, so at most 2.
    expect(backend.state.calls.me).toBeGreaterThanOrEqual(1);
    expect(backend.state.calls.me).toBeLessThanOrEqual(2);
  });
});

describe('signing out', () => {
  it('signs out from the header and returns to the login page', async () => {
    const { user, router, backend } = renderApp('/', { session: true });
    await user.click(await screen.findByRole('button', { name: 'Sign out' }));

    expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/login');
    expect(backend.state.calls.logout).toBe(1);
  });

  it('signs out everywhere after confirmation, with a confirmation notice', async () => {
    const { user, backend } = renderApp('/', { session: true });
    await user.click(await screen.findByRole('button', { name: 'Sign out of all devices' }));
    expect(backend.state.calls.logoutAll).toBe(0); // nothing happens before confirming

    await user.click(screen.getByRole('button', { name: 'Yes, sign out everywhere' }));
    expect(await screen.findByText('You have been signed out on all devices.')).toBeInTheDocument();
    expect(backend.state.calls.logoutAll).toBe(1);
  });

  it('stays signed in when signing out everywhere fails, and the retry works', async () => {
    let failing = true;
    const { user, backend, router } = renderApp('/', { session: true }, [
      http.post(apiUrl('/auth/logout-all'), () => (failing ? HttpResponse.error() : undefined)),
    ]);
    await user.click(await screen.findByRole('button', { name: 'Sign out of all devices' }));
    await user.click(screen.getByRole('button', { name: 'Yes, sign out everywhere' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Cannot reach the server');
    expect(router.state.location.pathname).toBe('/');

    // Still a working session: the retry is authenticated and succeeds.
    failing = false;
    await user.click(screen.getByRole('button', { name: 'Yes, sign out everywhere' }));
    expect(await screen.findByText('You have been signed out on all devices.')).toBeInTheDocument();
    expect(backend.state.calls.logoutAll).toBe(1);
  });

  it('starts the next sign-in fresh instead of returning to the previous user’s page', async () => {
    const { user, router } = renderApp('/admin/users?page=2', {
      session: true,
      sessionUser: adminUser,
      users: makeUsers(30, 'STUDENT'),
    });
    await screen.findByText(/Page 2 of 2/);
    await user.click(screen.getByRole('button', { name: 'Sign out' }));
    await screen.findByRole('heading', { name: 'Welcome back' });

    await signIn(user, testUser.email); // someone else signs in on the same browser
    expect(await screen.findByRole('heading', { name: testUser.name })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/');
    expect(router.state.location.search).toBe('');
  });

  it('can cancel signing out everywhere', async () => {
    const { user, backend } = renderApp('/', { session: true });
    await user.click(await screen.findByRole('button', { name: 'Sign out of all devices' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Sign out of all devices' })).toBeInTheDocument();
    expect(backend.state.calls.logoutAll).toBe(0);
  });
});

describe('sessions ended by the server', () => {
  it('sends the user to login with a security notice when the refresh token was reused', async () => {
    // Restore succeeds, then the profile request finds the token expired, and the refresh that
    // follows is rejected as a reuse: exactly what happens if a stolen token was used first.
    let refreshes = 0;
    const { router } = renderApp('/', { session: true }, [
      http.post(apiUrl('/auth/refresh'), () =>
        ++refreshes === 1 ? ok(tokenResponse('access-ok')) : fail(401, 'REFRESH_TOKEN_REUSED'),
      ),
      http.get(apiUrl('/users/me'), () => fail(401, 'TOKEN_EXPIRED')),
    ]);

    expect(await screen.findByText(/used from somewhere else/i)).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/login');
  });

  it('returns the user to where they were after a session ends on its own', async () => {
    // Restore succeeds; the list request then finds the token expired and the refresh that
    // follows is refused, so the session ends while the admin is on page 2.
    let refreshes = 0;
    let expiredOnce = false;
    const { user, router } = renderApp(
      '/admin/users?page=2',
      { session: true, sessionUser: adminUser, users: makeUsers(30, 'STUDENT') },
      [
        http.post(apiUrl('/auth/refresh'), () =>
          ++refreshes === 1
            ? ok({ ...tokenResponse('access-ok'), user: adminUser })
            : fail(401, 'INVALID_REFRESH_TOKEN'),
        ),
        http.get(apiUrl('/users'), () => {
          if (expiredOnce) return undefined; // later calls reach the fake backend
          expiredOnce = true;
          return fail(401, 'TOKEN_EXPIRED');
        }),
      ],
    );

    expect(await screen.findByText('Your session has ended. Please sign in again.')).toBeVisible();
    await signIn(user, adminUser.email);
    expect(await screen.findByText(/Page 2 of 2/)).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/admin/users');
    expect(router.state.location.search).toBe('?page=2');
  });

  it('refreshes the access token on a timer before it expires', async () => {
    // 0.2 s tokens: the next refresh is scheduled halfway through (100 ms).
    const { backend } = renderApp('/', { session: true, expiresIn: 0.2 });
    await screen.findByRole('heading', { name: testUser.name });
    await waitFor(() => {
      expect(backend.state.calls.refresh).toBeGreaterThanOrEqual(3);
    });
  });
});

describe('admin: users page', () => {
  // The test user (STUDENT) + the admin + 30 students + 5 faculty = 37 users, 2 pages of 20.
  const crowd = () => [...makeUsers(30, 'STUDENT'), ...makeUsers(5, 'FACULTY')];
  const asAdmin = (extra: FakeBackendOptions = {}): FakeBackendOptions => ({
    session: true,
    sessionUser: adminUser,
    users: crowd(),
    ...extra,
  });
  const bodyRows = () => screen.getAllByRole('row').slice(1); // minus the header row
  const rowOf = (name: string) => {
    const row = within(screen.getByRole('table')).getByText(name).closest('tr');
    if (!row) throw new Error(`no table row for ${name}`);
    return within(row);
  };
  const notAllowed = "You don't have access to this page";

  it('shows the Users item only to administrators', async () => {
    renderApp('/', asAdmin());
    const nav = await screen.findByRole('complementary', { name: 'Main navigation' });
    expect(within(nav).getByText('Administrator portal')).toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: 'Users' })).toHaveAttribute(
      'href',
      '/admin/users',
    );
  });

  it('hides the Users item from students', async () => {
    renderApp('/', { session: true });
    const nav = await screen.findByRole('complementary', { name: 'Main navigation' });
    expect(within(nav).queryByText('Administration')).not.toBeInTheDocument();
    expect(within(nav).queryByRole('link', { name: 'Users' })).not.toBeInTheDocument();
  });

  it('lists users with role and status badges and marks the current admin', async () => {
    const { backend } = renderApp('/admin/users', asAdmin());

    expect(await screen.findByText('37 users in total')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Users' })).toBeInTheDocument();
    expect(bodyRows()).toHaveLength(20);
    expect(rowOf(testUser.name).getByText('Student')).toBeInTheDocument();
    expect(rowOf(testUser.name).getByText('Active')).toBeInTheDocument();
    expect(rowOf('Admin Iyer').getByText('Administrator')).toBeInTheDocument();
    expect(rowOf('Admin Iyer').getByText('(you)')).toBeInTheDocument();
    expect(screen.getByText('Showing 1–20 of 37 · Page 1 of 2')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled();
    expect(backend.state.listQueries.at(-1)).toBe('page=1&pageSize=20');
  });

  it('pages through the list, keeping the page in the URL and the back button working', async () => {
    const { user, router, backend } = renderApp('/admin/users', asAdmin());
    await screen.findByText('37 users in total');

    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('Showing 21–37 of 37 · Page 2 of 2')).toBeInTheDocument();
    expect(router.state.location.search).toBe('?page=2');
    expect(bodyRows()).toHaveLength(17);
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
    expect(backend.state.listQueries.at(-1)).toBe('page=2&pageSize=20');

    await router.navigate(-1);
    expect(await screen.findByText('Showing 1–20 of 37 · Page 1 of 2')).toBeInTheDocument();
  });

  it('filters by role and starts again at page 1', async () => {
    const { user, router, backend } = renderApp('/admin/users?page=2', asAdmin());
    await screen.findByText('Showing 21–37 of 37 · Page 2 of 2');

    await user.selectOptions(screen.getByLabelText('Role'), 'Faculty');
    expect(await screen.findByText('5 users with the Faculty role')).toBeInTheDocument();
    expect(router.state.location.search).toBe('?role=FACULTY');
    expect(bodyRows()).toHaveLength(5);
    expect(backend.state.listQueries.at(-1)).toBe('page=1&pageSize=20&role=FACULTY');

    await user.selectOptions(screen.getByLabelText('Role'), 'All roles');
    expect(await screen.findByText('37 users in total')).toBeInTheDocument();
    expect(router.state.location.search).toBe('');
  });

  it('ignores a slow response for a filter the user has already left', async () => {
    const { user } = renderApp('/admin/users', asAdmin(), [
      // The unfiltered list answers slowly; returning nothing hands over to the fake backend.
      http.get(apiUrl('/users'), async ({ request }) => {
        if (!new URL(request.url).searchParams.has('role')) await delay(250);
        return undefined;
      }),
    ]);

    await user.selectOptions(await screen.findByLabelText('Role'), 'Faculty');
    expect(await screen.findByText('5 users with the Faculty role')).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 400)); // the stale response arrives
    expect(screen.getByText('5 users with the Faculty role')).toBeInTheDocument();
    expect(bodyRows()).toHaveLength(5);
  });

  it.each(['?page=abc&role=WIZARD', '?page=-2', '?page=2.5', '?page=100001'])(
    'normalises the hand-edited URL %s instead of sending an invalid query',
    async (search) => {
      const { backend } = renderApp(`/admin/users${search}`, asAdmin());
      expect(await screen.findByText('37 users in total')).toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(backend.state.listQueries.every((q) => q === 'page=1&pageSize=20')).toBe(true);
    },
  );

  it('keeps a valid role from the URL', async () => {
    const { backend } = renderApp('/admin/users?role=FACULTY', asAdmin());
    expect(await screen.findByText('5 users with the Faculty role')).toBeInTheDocument();
    expect(screen.getByLabelText('Role')).toHaveValue('FACULTY');
    expect(backend.state.listQueries.at(-1)).toBe('page=1&pageSize=20&role=FACULTY');
  });

  it('explains an out-of-range page and offers the first page', async () => {
    const { user, router } = renderApp('/admin/users?page=9', asAdmin());
    expect(await screen.findByRole('heading', { name: 'This page is empty' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Go to the first page' }));
    expect(await screen.findByText('Showing 1–20 of 37 · Page 1 of 2')).toBeInTheDocument();
    expect(router.state.location.search).toBe('');
  });

  it('says when no users match a filter', async () => {
    const { user } = renderApp('/admin/users', asAdmin({ users: [] }));
    await screen.findByText('2 users in total');
    await user.selectOptions(screen.getByLabelText('Role'), 'Faculty');
    expect(await screen.findByRole('heading', { name: 'No users found' })).toBeInTheDocument();
    expect(screen.getByText('0 users with the Faculty role')).toBeInTheDocument();
  });

  it('shows students "not allowed" without asking the server for the list', async () => {
    const { backend } = renderApp('/admin/users', { session: true });
    expect(await screen.findByRole('heading', { name: notAllowed })).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to my profile' })).toHaveAttribute('href', '/');
    expect(backend.state.calls.list).toBe(0);
  });

  it('shows "not allowed" when the server refuses, whatever the UI believed', async () => {
    // E.g. the account was demoted after this access token was issued.
    renderApp('/admin/users', asAdmin(), [
      http.get(apiUrl('/users'), () => fail(403, 'FORBIDDEN')),
    ]);
    expect(await screen.findByRole('heading', { name: notAllowed })).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('shows other failures with a working "Try again"', async () => {
    let failing = true;
    const { user } = renderApp('/admin/users', asAdmin(), [
      http.get(apiUrl('/users'), () => (failing ? fail(500, 'INTERNAL_ERROR') : undefined)),
    ]);
    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong on our side');

    failing = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('37 users in total')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('returns an administrator to the exact page and filter after signing in', async () => {
    const { user, router } = renderApp('/admin/users?role=STUDENT&page=2', {
      users: makeUsers(30, 'STUDENT'),
    });
    await signIn(user, adminUser.email);

    expect(await screen.findByText('Showing 21–31 of 31 · Page 2 of 2')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/admin/users');
    expect(router.state.location.search).toBe('?role=STUDENT&page=2');
  });
});

describe('other routes', () => {
  it('shows a not-found page for unknown paths', async () => {
    renderApp('/no/such/page');
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
  });
});

describe('refreshDelayMs', () => {
  it('refreshes one minute before expiry for normal tokens', () => {
    expect(refreshDelayMs(15 * 60_000)).toBe(14 * 60_000);
  });

  it('refreshes halfway through very short tokens', () => {
    expect(refreshDelayMs(60_000)).toBe(30_000);
    expect(refreshDelayMs(200)).toBe(100);
  });

  it('never returns a negative delay', () => {
    expect(refreshDelayMs(0)).toBe(0);
  });
});
