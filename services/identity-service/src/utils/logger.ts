import { pino, type Logger } from 'pino';
import type { AppConfig } from '../config/env.js';

export type { Logger };

/**
 * Structured JSON logger. Pretty-printing is used only in development (pino-pretty is a dev
 * dependency); production emits one JSON object per line for log collectors.
 */
export function createLogger(config: Pick<AppConfig, 'logLevel' | 'nodeEnv'>): Logger {
  return pino({
    name: 'identity-service',
    level: config.logLevel,
    // Defence in depth: never let credentials or tokens reach the logs.
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'res.headers["set-cookie"]',
        '*.password',
        '*.passwordHash',
        '*.refreshToken',
        '*.accessToken',
      ],
      censor: '[REDACTED]',
    },
    ...(config.nodeEnv === 'development' && {
      transport: { target: 'pino-pretty', options: { translateTime: 'SYS:standard' } },
    }),
  });
}
