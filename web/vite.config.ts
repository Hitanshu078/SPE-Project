import react from '@vitejs/plugin-react';
import { defaultClientConditions } from 'vite';
import { defineConfig } from 'vitest/config';

/**
 * Where the dev server forwards API calls. The browser only ever talks to the Vite origin and
 * calls the relative path /api, exactly as it will behind the Kubernetes ingress later, so there
 * is no CORS and the HttpOnly refresh cookie (Path=/api/v1/auth) just works.
 */
const identityServiceUrl = process.env.IDENTITY_SERVICE_URL ?? 'http://localhost:4001';
const assessmentServiceUrl = process.env.ASSESSMENT_SERVICE_URL ?? 'http://localhost:4002';
const evaluationServiceUrl = process.env.EVALUATION_SERVICE_URL ?? 'http://localhost:4003';

/**
 * Path-based routing, like the ingress: the first matching prefix wins, so the specific service
 * prefixes come before the catch-all /api (the Identity Service). Keep the browser's Host header
 * (changeOrigin: false), so cookies are stored for the origin the user sees.
 */
const apiProxy = {
  '/api/v1/assessment': { target: assessmentServiceUrl, changeOrigin: false },
  '/api/v1/evaluations': { target: evaluationServiceUrl, changeOrigin: false },
  '/socket.io': { target: evaluationServiceUrl, changeOrigin: false, ws: true },
  '/api': { target: identityServiceUrl, changeOrigin: false },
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
