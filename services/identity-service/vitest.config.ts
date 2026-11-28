import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // Integration tests will share one PostgreSQL test database (from M1), so files run serially.
    fileParallelism: false,
    restoreMocks: true,
  },
});
