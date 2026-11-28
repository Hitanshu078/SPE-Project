import { z } from 'zod';
import { parseDurationToSeconds } from '../utils/duration.js';

const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;

const nonEmpty = z.string().trim().min(1, 'must not be empty');

const duration = (fallback: string) =>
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

/** Validates a PostgreSQL connection URL. Exported for the migration CLI. */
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
  // "user:p@ss@host" is ambiguous: the client splits at the wrong "@" and tries to resolve part
  // of the password as a hostname. Special characters in credentials must be percent-encoded.
  const authority = value.slice(value.indexOf('//') + 2).split('/')[0] ?? '';
  if (authority.split('@').length > 2) {
    ctx.addIssue({
      code: 'custom',
      message: 'contains an unencoded "@" in the credentials; percent-encode it as %40',
    });
  }
});

const corsOrigins = nonEmpty.transform((value, ctx) => {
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
    // An origin is scheme://host[:port] only: no path, query, wildcard or trailing slash.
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

const trustProxy = z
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

/** A JWT key id: appears in token headers and the JWKS, so keep it short and URL-safe. */
const KEY_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
const keyId = nonEmpty.regex(
  KEY_ID_PATTERN,
  'must be 1-64 characters of A-Z, a-z, 0-9, ".", "_", "-"',
);

/**
 * Retired public keys that are still published in the JWKS (verification only) during a key
 * rotation, so tokens signed before the rotation stay valid until they expire.
 * Format: "kid=path[,kid=path...]". Empty or unset means none.
 */
const previousPublicKeys = z
  .string()
  .trim()
  .default('')
  .transform((value, ctx) => {
    const entries: { kid: string; path: string }[] = [];
    for (const entry of value
      .split(',')
      .map((e) => e.trim())
      .filter(Boolean)) {
      const separator = entry.indexOf('=');
      const kid = entry.slice(0, separator).trim();
      const path = entry.slice(separator + 1).trim();
      if (separator < 1 || !path || !KEY_ID_PATTERN.test(kid)) {
        ctx.addIssue({
          code: 'custom',
          message: `invalid entry "${entry}" (expected kid=path, e.g. identity-key-1=./.keys/old-public.pem)`,
        });
        return z.NEVER;
      }
      entries.push({ kid, path });
    }
    return entries;
  });

/** "true"/"false" only: anything else (e.g. "yes", "1") is a configuration error. */
const booleanString = (fallback: boolean) =>
  z
    .enum(['true', 'false'], { error: 'must be "true" or "false"' })
    .default(fallback ? 'true' : 'false')
    .transform((value) => value === 'true');

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(4001),
    LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),

    DATABASE_URL: postgresUrl,
    DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),

    JWT_ISSUER: nonEmpty,
    JWT_AUDIENCE: nonEmpty,
    JWT_ACCESS_TOKEN_TTL: duration('15m'),
    JWT_REFRESH_TOKEN_TTL: duration('7d'),
    JWT_PRIVATE_KEY_PATH: nonEmpty,
    JWT_PUBLIC_KEY_PATH: nonEmpty,
    JWT_KEY_ID: keyId,
    JWT_PREVIOUS_PUBLIC_KEYS: previousPublicKeys,

    CORS_ORIGIN: corsOrigins,

    // Number of reverse proxies (e.g. the ingress) in front of the service, so req.ip is the real
    // client address. "false" means none. "true" is refused: it would trust any X-Forwarded-For
    // header, letting a client spoof its IP and bypass rate limiting.
    TRUST_PROXY: trustProxy,
    RATE_LIMIT_WINDOW: duration('15m'),
    RATE_LIMIT_AUTH_MAX: z.coerce.number().int().min(1).max(10_000).default(20),
    // Failed logins allowed per email address per window, from any IP (credential stuffing).
    RATE_LIMIT_LOGIN_EMAIL_MAX: z.coerce.number().int().min(1).max(10_000).default(10),

    // Send the refresh-token cookie only over HTTPS. Keep true anywhere reachable by others;
    // set false only for local HTTP development (some browsers drop Secure cookies on http://).
    REFRESH_COOKIE_SECURE: booleanString(true),
  })
  .refine((env) => env.JWT_ACCESS_TOKEN_TTL < env.JWT_REFRESH_TOKEN_TTL, {
    error: 'must be shorter than JWT_REFRESH_TOKEN_TTL',
    path: ['JWT_ACCESS_TOKEN_TTL'],
  })
  .refine(
    (env) => {
      const kids = [env.JWT_KEY_ID, ...env.JWT_PREVIOUS_PUBLIC_KEYS.map((k) => k.kid)];
      return new Set(kids).size === kids.length;
    },
    {
      error: 'key ids must be unique and must differ from JWT_KEY_ID',
      path: ['JWT_PREVIOUS_PUBLIC_KEYS'],
    },
  );

type ParsedEnv = z.infer<typeof envSchema>;

/** Validated, typed configuration consumed by the rest of the service. */
export interface AppConfig {
  nodeEnv: ParsedEnv['NODE_ENV'];
  isProduction: boolean;
  port: number;
  logLevel: ParsedEnv['LOG_LEVEL'];
  database: {
    url: string;
    poolMax: number;
  };
  jwt: {
    issuer: string;
    audience: string;
    accessTokenTtlSeconds: number;
    refreshTokenTtlSeconds: number;
    privateKeyPath: string;
    publicKeyPath: string;
    keyId: string;
    /** Retired keys still published in the JWKS for verification during a rotation. */
    previousPublicKeys: { kid: string; path: string }[];
  };
  corsOrigins: string[];
  /** Value for Express's "trust proxy" setting. */
  trustProxy: false | number;
  rateLimit: {
    windowSeconds: number;
    /** Max requests per client IP per window on credential endpoints (login, register). */
    authMax: number;
    /** Max failed logins per email address per window. */
    loginEmailMax: number;
  };
  refreshCookie: {
    secure: boolean;
  };
}

export class ConfigError extends Error {
  constructor(details: string) {
    super(`Invalid environment configuration:\n${details}`);
    this.name = 'ConfigError';
  }
}

/** Pure function: validates an environment map and returns typed config, or throws ConfigError. */
export function parseConfig(env: Record<string, string | undefined>): AppConfig {
  const result = envSchema.safeParse(env);
  if (!result.success) {
    throw new ConfigError(z.prettifyError(result.error));
  }

  const e = result.data;
  return {
    nodeEnv: e.NODE_ENV,
    isProduction: e.NODE_ENV === 'production',
    port: e.PORT,
    logLevel: e.LOG_LEVEL,
    database: {
      url: e.DATABASE_URL,
      poolMax: e.DATABASE_POOL_MAX,
    },
    jwt: {
      issuer: e.JWT_ISSUER,
      audience: e.JWT_AUDIENCE,
      accessTokenTtlSeconds: e.JWT_ACCESS_TOKEN_TTL,
      refreshTokenTtlSeconds: e.JWT_REFRESH_TOKEN_TTL,
      privateKeyPath: e.JWT_PRIVATE_KEY_PATH,
      publicKeyPath: e.JWT_PUBLIC_KEY_PATH,
      keyId: e.JWT_KEY_ID,
      previousPublicKeys: e.JWT_PREVIOUS_PUBLIC_KEYS,
    },
    corsOrigins: e.CORS_ORIGIN,
    trustProxy: e.TRUST_PROXY,
    rateLimit: {
      windowSeconds: e.RATE_LIMIT_WINDOW,
      authMax: e.RATE_LIMIT_AUTH_MAX,
      loginEmailMax: e.RATE_LIMIT_LOGIN_EMAIL_MAX,
    },
    refreshCookie: {
      secure: e.REFRESH_COOKIE_SECURE,
    },
  };
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Settings that are valid but unsafe in production. They are warnings, not errors, because a
 * local Minikube demo may legitimately run in production mode over plain HTTP; the warnings make
 * sure that is a deliberate choice rather than a copied development .env file.
 */
export function productionConfigWarnings(config: AppConfig): string[] {
  if (!config.isProduction) return [];
  const warnings: string[] = [];

  if (!config.refreshCookie.secure) {
    warnings.push(
      'REFRESH_COOKIE_SECURE=false in production: refresh tokens will be sent over plain HTTP',
    );
  }
  for (const origin of config.corsOrigins) {
    const { protocol, hostname } = new URL(origin);
    if (protocol === 'http:' && !LOCAL_HOSTS.has(hostname)) {
      warnings.push(`CORS_ORIGIN allows the non-HTTPS origin ${origin} in production`);
    }
  }
  return warnings;
}
