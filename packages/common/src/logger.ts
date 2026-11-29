import { pino, type DestinationStream, type Logger } from 'pino';

export type { Logger };

/** Log paths that must never reach log storage. */
export const REDACTED_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  '*.password',
  '*.passwordHash',
  '*.refreshToken',
  '*.accessToken',
  '*.apiKey',
  '*.secretAccessKey',
];

export interface LoggerOptions {
  /** Service name, written into every line. */
  name: string;
  level: string;
  /** Pretty-print for humans (development only; pino-pretty must be installed). */
  pretty?: boolean;
  /** For tests that inspect log output. */
  destination?: DestinationStream;
}

/** Structured JSON logger: one object per line, with credentials redacted. */
export function createLogger(options: LoggerOptions): Logger {
  const base = {
    name: options.name,
    level: options.level,
    redact: { paths: REDACTED_PATHS, censor: '[REDACTED]' },
    ...(options.pretty === true &&
      !options.destination && {
        transport: { target: 'pino-pretty', options: { translateTime: 'SYS:standard' } },
      }),
  };
  return options.destination ? pino(base, options.destination) : pino(base);
}
