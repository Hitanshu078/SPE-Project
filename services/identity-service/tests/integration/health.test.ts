import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { parseConfig } from '../../src/config/env.js';
import { createLogger } from '../../src/utils/logger.js';
import { validEnv } from '../helpers/env.js';

const config = parseConfig(validEnv());
const app = createApp({ config, logger: createLogger(config) });

describe('GET /health/live', () => {
  it('returns 200 with the standard success envelope', async () => {
    const res = await request(app).get('/health/live').expect(200);

    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(res.body).toEqual({
      success: true,
      data: { status: 'ok', uptimeSeconds: expect.any(Number) as number },
      message: 'Service is alive',
    });
  });

  it('does not advertise the framework', async () => {
    const res = await request(app).get('/health/live');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });
});
