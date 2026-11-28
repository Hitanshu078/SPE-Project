/** A complete, valid environment map for tests. Override individual keys per test. */
export function validEnv(overrides: Record<string, string | undefined> = {}) {
  return {
    NODE_ENV: 'test',
    PORT: '4001',
    LOG_LEVEL: 'silent',
    DATABASE_URL: 'postgres://user:pass@localhost:5432/identity_test_db',
    JWT_ISSUER: 'http://localhost:4001',
    JWT_AUDIENCE: 'yoursarthi-api',
    JWT_ACCESS_TOKEN_TTL: '15m',
    JWT_REFRESH_TOKEN_TTL: '7d',
    JWT_PRIVATE_KEY_PATH: './.keys/jwt-private.pem',
    JWT_PUBLIC_KEY_PATH: './.keys/jwt-public.pem',
    JWT_KEY_ID: 'test-key-1',
    CORS_ORIGIN: 'http://localhost:5173',
    ...overrides,
  };
}
