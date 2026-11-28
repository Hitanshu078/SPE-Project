import react from '@vitejs/plugin-react';
import { defaultClientConditions } from 'vite';
import { defineConfig } from 'vitest/config';

/**
 * Where the dev server forwards API calls. The browser only ever talks to the Vite origin and
 * calls the relative path /api, exactly as it will behind the Kubernetes ingress later, so there
 * is no CORS and the HttpOnly refresh cookie (Path=/api/v1/auth) just works.
 */
const identityServiceUrl = process.env.IDENTITY_SERVICE_URL ?? 'http://localhost:4001';

const apiProxy = {
  '/api': {
    target: identityServiceUrl,
    // Keep the browser's Host header, so cookies are stored for the origin the user sees.
    changeOrigin: false,
  },
};

export default defineConfig({
  plugins: [react()],
  resolve: {
    // Use workspace packages (e.g. @yoursarthi/contracts) from their TypeScript source, the same
    // custom condition the backend tooling uses, so the web build never depends on stale builds.
    conditions: ['@yoursarthi/source', ...defaultClientConditions],
  },
  server: { port: 5173, strictPort: true, proxy: apiProxy },
  preview: { port: 4173, strictPort: true, proxy: apiProxy },
  build: { sourcemap: true },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    restoreMocks: true,
  },
});
