/**
 * Holds the access token IN MEMORY ONLY: a closure variable, never localStorage, sessionStorage
 * or a cookie, where an XSS payload could read it. After a page reload it is simply gone, and
 * the session is restored with one refresh (the refresh token is in an HttpOnly cookie).
 */
export interface TokenStore {
  get(): string | null;
  /** Milliseconds until the token expires (negative once expired), or null without a token. */
  msUntilExpiry(): number | null;
  set(token: string, expiresInSeconds: number): void;
  clear(): void;
}

export function createTokenStore(now: () => number = Date.now): TokenStore {
  let token: string | null = null;
  let expiresAt = 0;

  return {
    get: () => token,
    msUntilExpiry: () => (token === null ? null : expiresAt - now()),
    set(newToken, expiresInSeconds) {
      token = newToken;
      expiresAt = now() + expiresInSeconds * 1000;
    },
    clear() {
      token = null;
      expiresAt = 0;
    },
  };
}
