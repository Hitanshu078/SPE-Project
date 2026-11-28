import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { buildTestApp } from '../helpers/app.js';
import { createTestPool, createUnreachablePool } from '../helpers/db.js';

const pool = createTestPool();
const deadPool = createUnreachablePool();

afterAll(async () => {
  await Promise.all([pool.end(), deadPool.end()]);
});

describe('GET /health/live', () => {
  it('returns 200 with the standard success envelope', async () => {
    const res = await request(buildTestApp(pool)).get('/health/live').expect(200);

    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(res.body).toEqual({
      success: true,
      data: { status: 'ok', uptimeSeconds: expect.any(Number) as number },
      message: 'Service is alive',
    });
  });

  it('stays 200 when PostgreSQL is down (liveness must not depend on the database)', async () => {
    await request(buildTestApp(deadPool)).get('/health/live').expect(200);
  });

  it('does not advertise the framework', async () => {
    const res = await request(buildTestApp(pool)).get('/health/live');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });
});

describe('GET /health/ready', () => {
  it('returns 200 when PostgreSQL is reachable', async () => {
    const res = await request(buildTestApp(pool)).get('/health/ready').expect(200);

    expect(res.body).toEqual({
      success: true,
      data: { status: 'ready', checks: { database: 'up' } },
      message: 'Service is ready',
    });
  });

  it('returns 503 without leaking internals when PostgreSQL is unreachable', async () => {
    const res = await request(buildTestApp(deadPool)).get('/health/ready').expect(503);

    expect(res.body).toEqual({
      success: false,
      error: {
        code: 'SERVICE_NOT_READY',
        message: 'Service is not ready',
        details: { database: 'down' },
      },
    });
    expect(JSON.stringify(res.body)).not.toMatch(/ECONNREFUSED|127\.0\.0\.1|nobody/);
  });

  it('returns 503 once graceful shutdown has started, even if the database is up', async () => {
    const app = buildTestApp(pool, { isShuttingDown: () => true });
    const res = await request(app).get('/health/ready').expect(503);

    expect(res.body).toMatchObject({ success: false, error: { code: 'SHUTTING_DOWN' } });
  });
});
