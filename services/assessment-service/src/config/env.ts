import {
  corsOrigins,
  intInRange,
  LOG_LEVELS,
  nonEmpty,
  parseEnv,
  postgresUrl,
  trustProxy,
  urlWithProtocol,
} from '@yoursarthi/common';
import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: intInRange(1, 65535, 4002),
  LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),

  DATABASE_URL: postgresUrl,
  DATABASE_POOL_MAX: intInRange(1, 100, 10),

  // Access tokens are issued by the Identity Service and verified here with its public keys.
  JWT_ISSUER: nonEmpty,
  JWT_AUDIENCE: nonEmpty,
  IDENTITY_JWKS_URL: urlWithProtocol(['http:', 'https:']),

  CORS_ORIGIN: corsOrigins,
  TRUST_PROXY: trustProxy,
});

/** Validated, typed configuration consumed by the rest of the service. */
export interface AppConfig {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  logLevel: string;
  database: { url: string; poolMax: number };
  auth: { issuer: string; audience: string; jwksUrl: URL };
  corsOrigins: string[];
  trustProxy: false | number;
}

/** Pure function: validates an environment map and returns typed config, or throws ConfigError. */
export function parseConfig(env: Record<string, string | undefined>): AppConfig {
  const e = parseEnv(envSchema, env);
  return {
    nodeEnv: e.NODE_ENV,
    port: e.PORT,
    logLevel: e.LOG_LEVEL,
    database: { url: e.DATABASE_URL, poolMax: e.DATABASE_POOL_MAX },
    auth: { issuer: e.JWT_ISSUER, audience: e.JWT_AUDIENCE, jwksUrl: new URL(e.IDENTITY_JWKS_URL) },
    corsOrigins: e.CORS_ORIGIN,
    trustProxy: e.TRUST_PROXY,
  };
}
