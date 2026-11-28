const UNIT_SECONDS = {
  s: 1,
  m: 60,
  h: 60 * 60,
  d: 24 * 60 * 60,
} as const;

const DURATION_PATTERN = /^(\d+)\s*([smhd])$/;

/**
 * Parses a human-readable duration such as "900s", "15m", "12h" or "7d" into whole seconds.
 * Returns `null` for anything else (including zero), so callers can report a validation error.
 */
export function parseDurationToSeconds(input: string): number | null {
  const match = DURATION_PATTERN.exec(input.trim().toLowerCase());
  if (!match) return null;

  const unit = match[2] as keyof typeof UNIT_SECONDS;
  const seconds = Number(match[1]) * UNIT_SECONDS[unit];
  return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : null;
}
