import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Resolve sibling workspace packages to their TypeScript source (see tsconfig customConditions).
  ssr: { resolve: { conditions: ['@yoursarthi/source'] } },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    restoreMocks: true,
  },
});
