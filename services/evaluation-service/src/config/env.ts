import {
  booleanString,
  ConfigError,
  corsOrigins,
  durationSeconds,
  intInRange,
  LOG_LEVELS,
  nonEmpty,
  parseEnv,
  postgresUrl,
  trustProxy,
  urlWithProtocol,
} from '@yoursarthi/common';
import { z } from 'zod';

/** Which process is starting: the HTTP API or the queue worker. They share one configuration. */
export type ProcessRole = 'api' | 'worker';

export const LLM_PROVIDERS = ['mock', 'gemini'] as const;
export type LlmProviderName = (typeof LLM_PROVIDERS)[number];

const fraction = (fallback: number) => z.coerce.number().min(0).max(1).default(fallback);

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: intInRange(1, 65535, 4003),
    LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),

    DATABASE_URL: postgresUrl,
    DATABASE_POOL_MAX: intInRange(1, 100, 10),

    JWT_ISSUER: nonEmpty,
    JWT_AUDIENCE: nonEmpty,
    IDENTITY_JWKS_URL: urlWithProtocol(['http:', 'https:']),
    CORS_ORIGIN: corsOrigins,
    TRUST_PROXY: trustProxy,

    // Approved paper snapshots come from the Assessment Service.
    ASSESSMENT_SERVICE_URL: urlWithProtocol(['http:', 'https:']),
    ASSESSMENT_TIMEOUT_MS: intInRange(100, 30_000, 2_000),

    // RabbitMQ: the job queue (KEDA scales workers on its depth), retries, DLQ and events.
    AMQP_URL: urlWithProtocol(['amqp:', 'amqps:']),
    EVAL_RETRY_DELAY: durationSeconds('30s'),
    EVAL_MAX_ATTEMPTS: intInRange(1, 10, 3),

    // S3-compatible object storage for the answer-sheet files.
    S3_ENDPOINT: urlWithProtocol(['http:', 'https:']).optional(),
    S3_REGION: nonEmpty.default('us-east-1'),
    S3_BUCKET: nonEmpty.regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/, 'must be a valid bucket name'),
    S3_ACCESS_KEY_ID: nonEmpty,
    S3_SECRET_ACCESS_KEY: nonEmpty,
    S3_FORCE_PATH_STYLE: booleanString(true),

    UPLOAD_MAX_FILE_MB: intInRange(1, 50, 15),
    UPLOAD_MAX_FILES: intInRange(1, 500, 50),

    // AI evaluation. "mock" needs no key and is what tests and the autoscaling demo use.
    LLM_PROVIDER: z.enum(LLM_PROVIDERS).default('mock'),
    GEMINI_API_KEY: z.string().trim().optional(),
    GEMINI_MODEL: nonEmpty.default('gemini-2.5-flash'),
    // Free tier: stay below the per-minute request quota of the chosen model (per worker).
    GEMINI_MAX_RPM: intInRange(1, 1_000, 8),
    GEMINI_TIMEOUT: durationSeconds('120s'),
    MOCK_LATENCY_MIN_MS: intInRange(0, 120_000, 4_000),
    MOCK_LATENCY_MAX_MS: intInRange(0, 120_000, 8_000),
    MOCK_FAILURE_RATE: fraction(0),
    // Results below this per-question confidence go to faculty review instead of EVALUATED.
    EVAL_MIN_CONFIDENCE: fraction(0.6),

    WORKER_CONCURRENCY: intInRange(1, 16, 1),
    WORKER_HEALTH_PORT: intInRange(1, 65535, 4013),
    WORKER_SHUTDOWN_TIMEOUT: durationSeconds('60s'),
  })
  .refine((e) => e.MOCK_LATENCY_MIN_MS <= e.MOCK_LATENCY_MAX_MS, {
    error: 'must not be greater than MOCK_LATENCY_MAX_MS',
    path: ['MOCK_LATENCY_MIN_MS'],
  });

export interface AppConfig {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  logLevel: string;
  database: { url: string; poolMax: number };
  auth: { issuer: string; audience: string; jwksUrl: URL };
  corsOrigins: string[];
  trustProxy: false | number;
  assessment: { baseUrl: string; timeoutMs: number };
  amqp: { url: string; retryDelayMs: number; maxAttempts: number };
  s3: {
    endpoint: string | undefined;
    region: string;
    bucket: string;
    accessKeyId: string;
    secretAccessKey: string;
    forcePathStyle: boolean;
  };
  uploads: { maxFileBytes: number; maxFiles: number };
  llm: {
    provider: LlmProviderName;
    minConfidence: number;
    gemini: { apiKey: string | undefined; model: string; maxRpm: number; timeoutMs: number };
    mock: { latencyMinMs: number; latencyMaxMs: number; failureRate: number };
  };
  worker: { concurrency: number; healthPort: number; shutdownTimeoutMs: number };
}

export function parseConfig(
  env: Record<string, string | undefined>,
  role: ProcessRole = 'api',
): AppConfig {
  const e = parseEnv(envSchema, env);

  // Only the worker talks to Gemini, so only the worker needs (and receives) the key.
  if (role === 'worker' && e.LLM_PROVIDER === 'gemini' && !e.GEMINI_API_KEY) {
    throw new ConfigError(
      '✖ is required when LLM_PROVIDER=gemini (create a free key at https://aistudio.google.com/apikey)\n  → at GEMINI_API_KEY',
    );
  }

  return {
    nodeEnv: e.NODE_ENV,
    port: e.PORT,
    logLevel: e.LOG_LEVEL,
    database: { url: e.DATABASE_URL, poolMax: e.DATABASE_POOL_MAX },
    auth: { issuer: e.JWT_ISSUER, audience: e.JWT_AUDIENCE, jwksUrl: new URL(e.IDENTITY_JWKS_URL) },
    corsOrigins: e.CORS_ORIGIN,
    trustProxy: e.TRUST_PROXY,
    assessment: {
      baseUrl: e.ASSESSMENT_SERVICE_URL.replace(/\/+$/, ''),
      timeoutMs: e.ASSESSMENT_TIMEOUT_MS,
    },
    amqp: {
      url: e.AMQP_URL,
      retryDelayMs: e.EVAL_RETRY_DELAY * 1000,
      maxAttempts: e.EVAL_MAX_ATTEMPTS,
    },
    s3: {
      endpoint: e.S3_ENDPOINT,
      region: e.S3_REGION,
      bucket: e.S3_BUCKET,
      accessKeyId: e.S3_ACCESS_KEY_ID,
      secretAccessKey: e.S3_SECRET_ACCESS_KEY,
      forcePathStyle: e.S3_FORCE_PATH_STYLE,
    },
    uploads: { maxFileBytes: e.UPLOAD_MAX_FILE_MB * 1024 * 1024, maxFiles: e.UPLOAD_MAX_FILES },
    llm: {
      provider: e.LLM_PROVIDER,
      minConfidence: e.EVAL_MIN_CONFIDENCE,
      gemini: {
        apiKey: role === 'worker' ? e.GEMINI_API_KEY : undefined,
        model: e.GEMINI_MODEL,
        maxRpm: e.GEMINI_MAX_RPM,
        timeoutMs: e.GEMINI_TIMEOUT * 1000,
      },
      mock: {
        latencyMinMs: e.MOCK_LATENCY_MIN_MS,
        latencyMaxMs: e.MOCK_LATENCY_MAX_MS,
        failureRate: e.MOCK_FAILURE_RATE,
      },
    },
    worker: {
      concurrency: e.WORKER_CONCURRENCY,
      healthPort: e.WORKER_HEALTH_PORT,
      shutdownTimeoutMs: e.WORKER_SHUTDOWN_TIMEOUT * 1000,
    },
  };
}
