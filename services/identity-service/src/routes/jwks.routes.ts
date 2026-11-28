import { Router } from 'express';
import type { KeyStore } from '../keys/key-store.js';

/** How long verifiers and proxies may cache the JWKS. */
export const JWKS_MAX_AGE_SECONDS = 300;

/**
 * GET /.well-known/jwks.json: the public signing keys in standard JWKS format (RFC 7517).
 *
 * This is intentionally NOT wrapped in the API envelope: JWT libraries in any language expect a
 * bare `{ "keys": [...] }` document. It is public and cacheable; it contains no secrets.
 * Verifiers refetch on an unknown `kid`, so a newly rotated key is picked up without waiting
 * for the cache to expire.
 */
export function createJwksRouter(keyStore: KeyStore): Router {
  const router = Router();
  const body = JSON.stringify(keyStore.jwks);

  router.get('/.well-known/jwks.json', (_req, res) => {
    res
      .status(200)
      .set('Cache-Control', `public, max-age=${JWKS_MAX_AGE_SECONDS}`)
      .type('application/json')
      .send(body);
  });

  return router;
}
