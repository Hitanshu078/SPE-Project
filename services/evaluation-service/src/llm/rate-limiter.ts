/**
 * Spaces out calls so one worker never exceeds `perMinute` requests per minute (a sliding
 * window). The Gemini free tier allows only a handful of requests per minute per project, and
 * bursting past it just earns HTTP 429s, so each worker paces itself. With N workers, set
 * GEMINI_MAX_RPM to (quota / N); KEDA's maxReplicaCount should follow the same quota maths.
 */
export interface RateLimiter {
  /** Resolves when a call may be made, and records it. */
  acquire(): Promise<void>;
}

export function createRateLimiter(
  perMinute: number,
  clock: { now: () => number; sleep: (ms: number) => Promise<void> } = {
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  },
): RateLimiter {
  const windowMs = 60_000;
  const calls: number[] = [];
  let chain: Promise<void> = Promise.resolve();

  const acquireOne = async () => {
    for (;;) {
      const now = clock.now();
      while (calls.length > 0 && (calls[0] ?? 0) <= now - windowMs) calls.shift();
      if (calls.length < perMinute) {
        calls.push(now);
        return;
      }
      await clock.sleep((calls[0] ?? now) + windowMs - now);
    }
  };

  return {
    // Calls queue up behind each other, so waiters are served in order.
    acquire() {
      const next = chain.then(acquireOne);
      chain = next.catch(() => undefined);
      return next;
    },
  };
}
