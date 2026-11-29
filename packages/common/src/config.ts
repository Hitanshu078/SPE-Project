import { z } from 'zod';

/**
 * Zod building blocks for service configuration. Every service validates its environment at
 * startup with these and exits with a clear message instead of failing later at runtime.
 */

export const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;

export const nonEmpty = z.string().trim().min(1, 'must not be empty');

const UNIT_SECONDS = { s: 1, m: 60, h: 3600, d: 86_400 } as const;
const DURATION_PATTERN = /^(\d+)\s*([smhd])$/;

/** "900s", "15m", "12h", "7d" → seconds; null for anything else (including zero). */
export function parseDurationToSeconds(input: string): number | null {
  const match = DURATION_PATTERN.exec(input.trim().toLowerCase());
  if (!match) return null;
  const seconds = Number(match[1]) * UNIT_SECONDS[match[2] as keyof typeof UNIT_SECONDS];
  return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : null;
}

/** A duration with units, parsed to seconds. */
export const durationSeconds = (fallback: string) =>
  z
    .string()
    .trim()
    .default(fallback)
    .transform((value, ctx) => {
      const seconds = parseDurationToSeconds(value);
      if (seconds === null) {
        ctx.addIssue({
          code: 'custom',
          message: `invalid duration "${value}" (use a positive number with s, m, h or d, e.g. 15m)`,
        });
        return z.NEVER;
      }
      return seconds;
    });

/** "true"/"false" only: anything else (e.g. "yes", "1") is a configuration error. */
export const booleanString = (fallback: boolean) =>
  z
    .enum(['true', 'false'], { error: 'must be "true" or "false"' })
    .default(fallback ? 'true' : 'false')
    .transform((value) => value === 'true');

export const intInRange = (min: number, max: number, fallback: number) =>
  z.coerce.number().int().min(min).max(max).default(fallback);

/** A URL with one of the given protocols. */
export const urlWithProtocol = (protocols: string[]) =>
  nonEmpty.superRefine((value, ctx) => {
    let protocol = '';
    try {
      protocol = new URL(value).protocol;
    } catch {
      // reported below
    }
    if (!protocols.includes(protocol)) {
      ctx.addIssue({
        code: 'custom',
        message: `must be a ${protocols.map((p) => `${p}//`).join(' or ')} URL`,
      });
    }
  });

/** A PostgreSQL connection URL with correctly percent-encoded credentials. */
export const postgresUrl = nonEmpty.superRefine((value, ctx) => {
  let protocol: string;
  try {
    protocol = new URL(value).protocol;
  } catch {
    protocol = '';
  }
  if (protocol !== 'postgres:' && protocol !== 'postgresql:') {
    ctx.addIssue({
      code: 'custom',
      message: 'must be a postgres:// or postgresql:// connection URL',
    });
    return;
  }
  // "user:p@ss@host" is ambiguous: the client splits at the wrong "@". Encode it as %40.
  const authority = value.slice(value.indexOf('//') + 2).split('/')[0] ?? '';
  if (authority.split('@').length > 2) {
    ctx.addIssue({
      code: 'custom',
      message: 'contains an unencoded "@" in the credentials; percent-encode it as %40',
    });
  }
});

/** Comma-separated browser origins (scheme://host[:port], no wildcards). */
export const corsOrigins = nonEmpty.transform((value, ctx) => {
  const origins = value
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  for (const origin of origins) {
    let parsed: URL | null = null;
    try {
      parsed = new URL(origin);
    } catch {
      // handled below
    }
    if (parsed?.origin !== origin) {
      ctx.addIssue({
        code: 'custom',
        message: `"${origin}" is not a valid origin (expected e.g. http://localhost:5173)`,
      });
      return z.NEVER;
    }
  }
  return origins;
});

/**
 * Express "trust proxy": "false" or the number of proxy hops (1-10). "true" is refused because it
 * would trust any client-supplied X-Forwarded-For header.
 */
export const trustProxy = z
  .string()
  .trim()
  .default('false')
  .transform((value, ctx): false | number => {
    if (value === 'false' || value === '0') return false;
    const hops = Number(value);
    if (/^\d+$/.test(value) && hops >= 1 && hops <= 10) return hops;
    ctx.addIssue({
      code: 'custom',
      message: `invalid value "${value}" (use "false" or the number of proxy hops, 1-10)`,
    });
    return z.NEVER;
  });

export class ConfigError extends Error {
  constructor(details: string) {
    super(`Invalid environment configuration:\n${details}`);
    this.name = 'ConfigError';
  }
}

/** Parses an environment map with `schema`, throwing ConfigError with readable details. */
export function parseEnv<S extends z.ZodType>(
  schema: S,
  env: Record<string, string | undefined>,
): z.infer<S> {
  const result = schema.safeParse(env);
  if (!result.success) throw new ConfigError(z.prettifyError(result.error));
  return result.data;
}

/**
 * Loads configuration or exits the process. The logger depends on configuration, so errors go
 * straight to stderr.
 */
export function loadConfigOrExit<T>(parse: () => T): T {
  try {
    return parse();
  } catch (error) {
    if (error instanceof ConfigError) {
      process.stderr.write(`${error.message}\n`);
      process.exit(1);
    }
    throw error;
  }
}
