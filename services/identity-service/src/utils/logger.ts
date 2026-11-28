import { pino, type DestinationStream, type Logger } from 'pino';
import type { AppConfig } from '../config/env.js';

export type { Logger };

/** Log paths that must never reach log storage. Exported so tests can assert on it. */
export const REDACTED_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  '*.password',
  '*.passwordHash',
  '*.refreshToken',
  '*.accessToken',
];

/**
 * Structured JSON logger. Pretty-printing is used only in development (pino-pretty is a dev
 * dependency); other environments emit one JSON object per line for log collectors.
 * `destination` exists for tests that need to inspect log output.
 */
export function createLogger(
  config: Pick<AppConfig, 'logLevel' | 'nodeEnv'>,
  destination?: DestinationStream,
): Logger {
  const options = {
    name: 'identity-service',
    level: config.logLevel,
    redact: { paths: REDACTED_PATHS, censor: '[REDACTED]' },
    ...(config.nodeEnv === 'development' &&
      !destination && {
        transport: { target: 'pino-pretty', options: { translateTime: 'SYS:standard' } },
      }),
  };
  return destination ? pino(options, destination) : pino(options);
}
