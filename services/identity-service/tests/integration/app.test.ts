import { Writable } from 'node:stream';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { parseConfig } from '../../src/config/env.js';
import { createLogger } from '../../src/utils/logger.js';
import { buildTestApp } from '../helpers/app.js';
import { createUnreachablePool } from '../helpers/db.js';
import { validEnv } from '../helpers/env.js';

/**
 * Cross-cutting behaviour of the fully assembled app: security headers, CORS, request ids,
 * caching and the error envelope. None of it touches the database, so the pool is never queried.
 */
const pool = createUnreachablePool();
const app = buildTestApp(pool);
const ALLOWED_ORIGIN = 'http://localhost:5173';

afterAll(async () => {
  await pool.end();
});

describe('security headers (helmet)', () => {
  it('sets hardening headers on every response', async () => {
    const res = await request(app).get('/health/live');

    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(res.headers['strict-transport-security']).toMatch(/max-age=\d+/);
    expect(res.headers['content-security-policy']).toMatch(/default-src 'self'/);
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('also sets them on error responses', async () => {
    const res = await request(app).get('/does-not-exist').expect(404);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });
});

describe('CORS', () => {
  it('allows a configured origin, with credentials', async () => {
    const res = await request(app).get('/health/live').set('Origin', ALLOWED_ORIGIN);
    expect(res.headers['access-control-allow-origin']).toBe(ALLOWED_ORIGIN);
    expect(res.headers['access-control-allow-credentials']).toBe('true');
    expect(res.headers['access-control-expose-headers']).toMatch(/X-Request-Id/);
  });

  it('does not allow an unknown origin', async () => {
    const res = await request(app).get('/health/live').set('Origin', 'https://evil.example');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('answers preflight requests for allowed origins', async () => {
    const res = await request(app)
      .options('/api/v1/auth/login')
      .set('Origin', ALLOWED_ORIGIN)
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'Content-Type, Authorization')
      .expect(204);

    expect(res.headers['access-control-allow-origin']).toBe(ALLOWED_ORIGIN);
    expect(res.headers['access-control-allow-methods']).toMatch(/POST/);
    expect(res.headers['access-control-allow-headers']).toMatch(/Authorization/);
    expect(res.headers['access-control-max-age']).toBe('600');
  });

  it('supports multiple configured origins', async () => {
    const config = parseConfig(
      validEnv({ CORS_ORIGIN: 'http://localhost:5173,https://app.yoursarthi.local' }),
    );
    const res = await request(buildTestApp(pool, { config }))
      .get('/health/live')
      .set('Origin', 'https://app.yoursarthi.local');
    expect(res.headers['access-control-allow-origin']).toBe('https://app.yoursarthi.local');
  });
});

describe('request ids', () => {
  it('generates a UUID request id when none is supplied', async () => {
    const res = await request(app).get('/health/live');
    expect(res.headers['x-request-id']).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
  });

  it('propagates a safe incoming X-Request-Id for cross-service tracing', async () => {
    const res = await request(app).get('/health/live').set('X-Request-Id', 'trace-abc-12345');
    expect(res.headers['x-request-id']).toBe('trace-abc-12345');
  });

  it.each(['short', 'has spaces in it', 'x'.repeat(65), 'evil"}{"inject":"1'])(
    'replaces an unsafe incoming id %j',
    async (id) => {
      const res = await request(app).get('/health/live').set('X-Request-Id', id);
      expect(res.headers['x-request-id']).not.toBe(id);
      expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    },
  );
});

describe('API router', () => {
  it('marks /api/v1 responses as non-cacheable', async () => {
    const res = await request(app).get('/api/v1/anything').expect(404);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('returns the error envelope for unknown API routes', async () => {
    const res = await request(app).get('/api/v1/anything').expect(404);
    expect(res.body).toEqual({
      success: false,
      error: { code: 'NOT_FOUND', message: 'Route GET /api/v1/anything not found' },
    });
  });

  it('rejects malformed JSON before reaching any route', async () => {
    const res = await request(app)
      .post('/api/v1/auth/login')
      .set('Content-Type', 'application/json')
      .send('{"email":')
      .expect(400);
    expect(res.body).toMatchObject({ error: { code: 'MALFORMED_JSON' } });
  });

  it('rejects bodies over 100kb with 413', async () => {
    const res = await request(app)
      .post('/api/v1/auth/login')
      .send({ blob: 'x'.repeat(110 * 1024) })
      .expect(413);
    expect(res.body).toMatchObject({ error: { code: 'PAYLOAD_TOO_LARGE' } });
  });
});

describe('request logging', () => {
  it('logs one compact line per request, without headers or credentials', async () => {
    const lines: string[] = [];
    const logger = createLogger(
      { logLevel: 'info', nodeEnv: 'test' },
      new Writable({
        write(chunk: Buffer, _encoding, callback) {
          lines.push(chunk.toString());
          callback();
        },
      }),
    );

    await request(buildTestApp(pool, { logger }))
      .get('/api/v1/private')
      .set('Authorization', 'Bearer super-secret-token')
      .set('Cookie', 'refresh_token=opaque-secret')
      .set('X-Request-Id', 'trace-logging-01')
      .expect(404);

    expect(lines).toHaveLength(1);
    const entry = JSON.parse(lines[0] ?? '{}') as Record<string, unknown>;
    expect(entry).toMatchObject({
      level: 40, // warn, because the response was a 4xx
      msg: 'request completed',
      req: { id: 'trace-logging-01', method: 'GET', url: '/api/v1/private' },
      res: { statusCode: 404 },
    });
    expect(entry.req).not.toHaveProperty('headers');
    expect(lines[0]).not.toMatch(/super-secret-token|opaque-secret/);
  });

  it('does not log health probes', async () => {
    const lines: string[] = [];
    const logger = createLogger(
      { logLevel: 'info', nodeEnv: 'test' },
      new Writable({
        write(chunk: Buffer, _encoding, callback) {
          lines.push(chunk.toString());
          callback();
        },
      }),
    );
    await request(buildTestApp(pool, { logger })).get('/health/live').expect(200);
    expect(lines).toHaveLength(0);
  });
});

describe('trust proxy', () => {
  it('ignores X-Forwarded-For by default (a client cannot spoof its IP)', () => {
    expect(app.get('trust proxy')).toBe(false);
  });

  it('trusts the configured number of proxy hops', () => {
    const config = parseConfig(validEnv({ TRUST_PROXY: '1' }));
    expect(buildTestApp(pool, { config }).get('trust proxy')).toBe(1);
  });
});
