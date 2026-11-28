import { Navigate, Outlet, useLocation, type Location } from 'react-router';
import type { Role } from '@yoursarthi/contracts';
import { Spinner } from '../components/ui';
import { NotAllowed } from '../pages/ErrorPages';
import { useAuth, useCurrentUser } from './AuthProvider';

/**
 * Route guards decide what to SHOW. They are a convenience, not security: the server checks
 * the access token and role on every request regardless of what the UI renders.
 */

export interface RedirectState {
  /** Where the user was going before being sent to the login page. */
  from?: Pick<Location, 'pathname' | 'search'>;
}

export function FullPageLoader() {
  return (
    <div className="page-loader">
      <Spinner size={28} label="Loading your session" />
    </div>
  );
}

/** Renders child routes only for signed-in users; everyone else goes to /login. */
export function RequireAuth() {
  const { state } = useAuth();
  const location = useLocation();

  if (state.status === 'restoring') return <FullPageLoader />;
  if (state.status === 'anonymous') {
    if (state.signedOutByUser) return <Navigate to="/login" replace />;
    const redirect: RedirectState = {
      from: { pathname: location.pathname, search: location.search },
    };
    return <Navigate to="/login" replace state={redirect} />;
  }
  return <Outlet />;
}

/**
 * Inside RequireAuth: renders child routes only for the given roles. Others see a "not allowed"
 * panel in place (no redirect), so the URL they typed stays visible and the reason is clear.
 */
export function RequireRole({ roles }: { roles: readonly Role[] }) {
  const user = useCurrentUser();
  return roles.includes(user.role) ? <Outlet /> : <NotAllowed />;
}

/** For /login and /register: signed-in users are sent on to where they were going. */
export function GuestOnly() {
  const { state } = useAuth();
  const location = useLocation();

  if (state.status === 'restoring') return <FullPageLoader />;
  if (state.status === 'authenticated') {
    const from = (location.state as RedirectState | null)?.from;
    return <Navigate to={from ? `${from.pathname}${from.search}` : '/'} replace />;
  }
  return <Outlet />;
}
