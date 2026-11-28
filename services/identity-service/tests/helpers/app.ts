import type { Express } from 'express';
import { createApp, type AppDependencies } from '../../src/app.js';
import { parseConfig } from '../../src/config/env.js';
import type { Pool } from '../../src/db/pool.js';
import { createLogger } from '../../src/utils/logger.js';
import { validEnv } from './env.js';
import { testKeyStore } from './keys.js';

export const testConfig = parseConfig(validEnv());
export const testLogger = createLogger(testConfig);

export function buildTestApp(
  pool: Pool,
  overrides: Partial<Omit<AppDependencies, 'pool'>> = {},
): Express {
  return createApp({
    config: testConfig,
    logger: testLogger,
    pool,
    keyStore: testKeyStore,
    ...overrides,
  });
}
