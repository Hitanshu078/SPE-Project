/** Refresh this long before the access token expires. */
export const REFRESH_LEAD_MS = 60_000;

/**
 * How long to wait before refreshing a token that lives `lifetimeMs`: one minute before it
 * expires, or halfway through for very short-lived tokens (so we never refresh "in the past").
 */
export function refreshDelayMs(lifetimeMs: number): number {
  return Math.max(lifetimeMs - REFRESH_LEAD_MS, lifetimeMs / 2, 0);
}
