/** A complete, valid environment map for tests. Override individual keys per test. */
export function validEnv(overrides: Record<string, string | undefined> = {}) {
  return {
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: 'postgres://user:pass@localhost:5432/evaluation_test_db',
    JWT_ISSUER: 'http://localhost:4001',
    JWT_AUDIENCE: 'yoursarthi-api',
    IDENTITY_JWKS_URL: 'http://localhost:4001/.well-known/jwks.json',
    CORS_ORIGIN: 'http://localhost:5173',
    ASSESSMENT_SERVICE_URL: 'http://localhost:4002',
    AMQP_URL: 'amqp://guest:guest@localhost:5672',
    S3_ENDPOINT: 'http://localhost:9000',
    S3_BUCKET: 'answer-sheets',
    S3_ACCESS_KEY_ID: 'minio',
    S3_SECRET_ACCESS_KEY: 'minio-secret',
    ...overrides,
  };
}
