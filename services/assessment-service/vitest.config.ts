import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { defineConfig } from 'vitest/config';

// Locally, TEST_DATABASE_URL comes from .env; in CI it is set directly in the environment.
// Only that one variable is imported, so tests can never pick up the development DATABASE_URL.
if (!process.env.TEST_DATABASE_URL && existsSync('.env')) {
  const fromFile = parseEnv(readFileSync('.env', 'utf8')).TEST_DATABASE_URL;
  if (fromFile) process.env.TEST_DATABASE_URL = fromFile;
}

export default defineConfig({
  // Resolve workspace packages (e.g. @yoursarthi/contracts) to their TypeScript source, so tests
  // never depend on a stale build. Mirrors `customConditions` in tsconfig.json and tsx --conditions.
  ssr: { resolve: { conditions: ['@yoursarthi/source'] } },
  test: {
    environment: 'node',
    restoreMocks: true,
    // Integration test files share one PostgreSQL test database, so files run serially.
    fileParallelism: false,
    projects: [
      {
        extends: true,
        test: { name: 'unit', include: ['tests/unit/**/*.test.ts'] },
      },
      {
        extends: true,
        test: {
          name: 'integration',
          include: ['tests/integration/**/*.test.ts'],
          globalSetup: ['tests/integration/global-setup.ts'],
        },
      },
    ],
  },
});
