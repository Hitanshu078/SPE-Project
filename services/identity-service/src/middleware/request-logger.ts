import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';
import { pinoHttp } from 'pino-http';
import type { SerializedRequest, SerializedResponse } from 'pino-std-serializers';
import type { Logger } from '../utils/logger.js';

export const REQUEST_ID_HEADER = 'X-Request-Id';

/** Accept caller-supplied ids only if they are short and safe to write into logs. */
const SAFE_REQUEST_ID = /^[A-Za-z0-9._-]{8,64}$/;

/**
 * One structured log line per request, with a request id that is echoed in the X-Request-Id
 * response header. A valid incoming X-Request-Id is reused so a request can be traced across
 * services; anything else is replaced with a fresh UUID (prevents log injection).
 * Health probes are not logged: Kubernetes calls them every few seconds.
 */
export function createRequestLogger(logger: Logger): RequestHandler {
  return pinoHttp({
    logger,
    genReqId: (req, res) => {
      const incoming = req.headers['x-request-id'];
      const id =
        typeof incoming === 'string' && SAFE_REQUEST_ID.test(incoming) ? incoming : randomUUID();
      res.setHeader(REQUEST_ID_HEADER, id);
      return id;
    },
    customLogLevel: (_req, res, error) => {
      if (error || res.statusCode >= 500) return 'error';
      if (res.statusCode >= 400) return 'warn';
      return 'info';
    },
    autoLogging: { ignore: (req) => req.url.startsWith('/health/') },
    // Log only what is useful for debugging and tracing. Full header dumps are noisy, costly to
    // store, and the most likely place for credentials to leak (redaction remains a backstop).
    serializers: {
      req: (req: SerializedRequest) => ({
        id: req.id,
        method: req.method,
        url: req.url,
        remoteAddress: req.remoteAddress,
        userAgent: req.headers['user-agent'],
      }),
      res: (res: SerializedResponse) => ({ statusCode: res.statusCode }),
    },
  });
}
