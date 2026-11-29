import { assertTestDatabaseUrl, createLogger } from '@yoursarthi/common';
import type { Express } from 'express';
import pg from 'pg';
import { createApp } from '../../src/app.js';
import { parseConfig } from '../../src/config/env.js';
import { TEST_AUDIENCE, TEST_ISSUER, testVerifier } from './tokens.js';

/** A complete, valid environment map for tests. Override individual keys per test. */
export function validEnv(overrides: Record<string, string | undefined> = {}) {
  return {
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: 'postgres://user:pass@localhost:5432/assessment_test_db',
    JWT_ISSUER: TEST_ISSUER,
    JWT_AUDIENCE: TEST_AUDIENCE,
    IDENTITY_JWKS_URL: 'http://localhost:4001/.well-known/jwks.json',
    CORS_ORIGIN: 'http://localhost:5173',
    ...overrides,
  };
}

export const testConfig = parseConfig(validEnv());
export const testLogger = createLogger({ name: 'assessment-service', level: 'silent' });

/** TEST_DATABASE_URL, verified to point at a *_test / *_test_db database. */
export function testDatabaseUrl(): string {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) {
    throw new Error(
      'TEST_DATABASE_URL is not set. Add it to services/assessment-service/.env (see .env.example).',
    );
  }
  assertTestDatabaseUrl(url);
  return url;
}

export function createTestPool(): pg.Pool {
  return new pg.Pool({ connectionString: testDatabaseUrl(), max: 5 });
}

export function buildTestApp(pool: pg.Pool): Express {
  return createApp({
    config: testConfig,
    logger: testLogger,
    pool,
    accessTokenVerifier: testVerifier,
  });
}

export async function resetDatabase(pool: pg.Pool): Promise<void> {
  await pool.query(
    'TRUNCATE TABLE moderation_events, paper_questions, papers, questions RESTART IDENTITY CASCADE',
  );
}
