import type { AuthTokenResponse, PublicUser } from '@yoursarthi/contracts';
import { createContext, use, useEffect, useMemo, useState, type ReactNode } from 'react';
import { createApiClient, type ApiClient, type SessionEndReason } from '../api/client';
import { ApiError, ClientErrorCode } from '../api/errors';
import { refreshDelayMs } from './refresh-schedule';

/** Why the user is signed out, shown on the login page. */
export type SignedOutNotice =
  'session_expired' | 'session_reused' | 'signed_out_everywhere' | 'server_unreachable';

export type AuthState =
  | { status: 'restoring' }
  | {
      status: 'anonymous';
      notice?: SignedOutNotice;
      /**
       * The user pressed Sign out (here or everywhere). The login page then starts fresh instead
       * of returning the NEXT person who signs in on this browser to the page this user was on.
       * Expired or revoked sessions do not set it: that user wants to carry on where they were.
       */
      signedOutByUser?: true;
    }
  | { status: 'authenticated'; user: PublicUser };

export interface AuthContextValue {
  state: AuthState;
  api: ApiClient;
  login: (credentials: { email: string; password: string }) => Promise<void>;
  /** Creates a STUDENT account, then signs in with it. */
  register: (input: { name: string; email: string; password: string }) => Promise<void>;
  logout: () => Promise<void>;
  /** Signs out on every device. Resolves with the number of sessions ended. */
  logoutAll: () => Promise<number>;
  /** Replaces the cached user, e.g. after re-reading /users/me. */
  setUser: (user: PublicUser) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

const NOTICE_FOR_REASON: Record<SessionEndReason, SignedOutNotice> = {
  expired: 'session_expired',
  reused: 'session_reused',
};

/**
 * Owns the session for the whole app: restores it once on page load (the refresh token is an
 * HttpOnly cookie), keeps the in-memory access token fresh on a timer, and reacts when the
 * server ends the session. Pages read `state`; route guards decide what to render.
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({ status: 'restoring' });
  // Created once: the API client plus the timer that refreshes the access token before it
  // expires. The timer is a plain closure variable; nothing here is read during render.
  const [session] = useState(() => {
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    const stopRefreshTimer = () => {
      clearTimeout(refreshTimer);
    };
    const api: ApiClient = createApiClient({
      onSessionStarted: (started: AuthTokenResponse) => {
        setState({ status: 'authenticated', user: started.user });
        stopRefreshTimer();
        // Refresh shortly before expiry. A failure here is harmless: transient errors keep
        // the session, and a real session end arrives through onSessionEnded.
        refreshTimer = setTimeout(
          () => {
            api.refreshSession().catch(() => undefined);
          },
          refreshDelayMs(started.expiresIn * 1000),
        );
      },
      onSessionEnded: (reason) => {
        stopRefreshTimer();
        setState({ status: 'anonymous', notice: NOTICE_FOR_REASON[reason] });
      },
    });
    return { api, stopRefreshTimer };
  });
  const { api, stopRefreshTimer } = session;

  // Restore the session once on load. Under React StrictMode this effect runs twice in
  // development; the client's single-flight refresh turns that into ONE request.
  useEffect(() => {
    let active = true;
    api.refreshSession().catch((error: unknown) => {
      if (!active) return;
      const unreachable =
        error instanceof ApiError &&
        (error.code === ClientErrorCode.NETWORK_ERROR || error.status >= 500);
      setState((current) =>
        current.status === 'restoring'
          ? { status: 'anonymous', ...(unreachable && { notice: 'server_unreachable' }) }
          : current,
      );
    });
    return () => {
      active = false;
    };
  }, [api]);

  // Stop the refresh timer when the provider unmounts.
  useEffect(() => stopRefreshTimer, [stopRefreshTimer]);

  // Stable function identities: pages use these in effect dependencies, so recreating them on
  // every render would re-run those effects (e.g. re-fetching the profile in a loop).
  const actions = useMemo(
    () => ({
      login: async (credentials: { email: string; password: string }) => {
        await api.auth.login(credentials); // onSessionStarted updates the state
      },
      register: async (input: { name: string; email: string; password: string }) => {
        await api.auth.register(input);
        await api.auth.login({ email: input.email, password: input.password });
      },
      logout: async () => {
        stopRefreshTimer();
        try {
          await api.auth.logout();
        } catch {
          // Signed out locally even if the server could not be reached.
        }
        setState({ status: 'anonymous', signedOutByUser: true });
      },
      logoutAll: async () => {
        const { revokedSessions } = await api.auth.logoutAll();
        stopRefreshTimer();
        setState({ status: 'anonymous', notice: 'signed_out_everywhere', signedOutByUser: true });
        return revokedSessions;
      },
      setUser: (user: PublicUser) => {
        setState((current) =>
          current.status === 'authenticated' ? { ...current, user } : current,
        );
      },
    }),
    [api, stopRefreshTimer],
  );

  const value = useMemo<AuthContextValue>(
    () => ({ state, api, ...actions }),
    [state, api, actions],
  );

  return <AuthContext value={value}>{children}</AuthContext>;
}

export function useAuth(): AuthContextValue {
  const value = use(AuthContext);
  if (!value) throw new Error('useAuth() must be used inside <AuthProvider>');
  return value;
}

/** The signed-in user. Only call this inside routes protected by <RequireAuth>. */
export function useCurrentUser(): PublicUser {
  const { state } = useAuth();
  if (state.status !== 'authenticated') {
    throw new Error('useCurrentUser() used outside an authenticated route');
  }
  return state.user;
}
