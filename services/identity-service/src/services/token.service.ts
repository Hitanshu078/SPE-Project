import { randomUUID } from 'node:crypto';
import { ACCESS_TOKEN_ALGORITHM } from '@yoursarthi/common';
import { ACCESS_TOKEN_TYPE, type Role } from '@yoursarthi/contracts';
import { SignJWT } from 'jose';
import type { AppConfig } from '../config/env.js';
import type { KeyStore } from '../keys/key-store.js';

export interface IssuedAccessToken {
  token: string;
  /** Lifetime in seconds, for the `expires_in` field of token responses. */
  expiresIn: number;
  expiresAt: Date;
  jti: string;
}

export interface TokenService {
  issueAccessToken(user: { id: string; role: Role }): Promise<IssuedAccessToken>;
}

export interface TokenServiceDependencies {
  keyStore: KeyStore;
  jwt: Pick<AppConfig['jwt'], 'issuer' | 'audience' | 'accessTokenTtlSeconds'>;
  /** Injectable clock, for tests. */
  now?: () => Date;
}

/**
 * Issues short-lived RS256 access tokens. Claims are kept minimal: services need to know WHO
 * (`sub`) and WHAT ROLE (`role`); everything else (name, email) is fetched when needed, so a
 * token never carries stale or unnecessary personal data.
 */
export function createTokenService(deps: TokenServiceDependencies): TokenService {
  const now = deps.now ?? (() => new Date());

  return {
    async issueAccessToken(user) {
      const issuedAt = Math.floor(now().getTime() / 1000);
      const expiresAt = issuedAt + deps.jwt.accessTokenTtlSeconds;
      const jti = randomUUID();

      const token = await new SignJWT({ role: user.role })
        .setProtectedHeader({
          alg: ACCESS_TOKEN_ALGORITHM,
          typ: ACCESS_TOKEN_TYPE,
          kid: deps.keyStore.signingKey.kid,
        })
        .setSubject(user.id)
        .setIssuer(deps.jwt.issuer)
        .setAudience(deps.jwt.audience)
        .setIssuedAt(issuedAt)
        .setExpirationTime(expiresAt)
        .setJti(jti)
        .sign(deps.keyStore.signingKey.privateKey);

      return {
        token,
        expiresIn: deps.jwt.accessTokenTtlSeconds,
        expiresAt: new Date(expiresAt * 1000),
        jti,
      };
    },
  };
}
