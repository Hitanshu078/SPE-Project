import { describe, expect, it } from 'vitest';
import { ConfigError, parseConfig, productionConfigWarnings } from '../../src/config/env.js';
import { validEnv } from '../helpers/env.js';

describe('parseConfig', () => {
  it('parses a valid environment into typed config', () => {
    const config = parseConfig(validEnv());

    expect(config).toMatchObject({
      nodeEnv: 'test',
      isProduction: false,
      port: 4001,
      jwt: {
        issuer: 'http://localhost:4001',
        audience: 'yoursarthi-api',
        accessTokenTtlSeconds: 900,
        refreshTokenTtlSeconds: 604_800,
        keyId: 'test-key-1',
      },
      corsOrigins: ['http://localhost:5173'],
    });
  });

  it('applies defaults for optional values', () => {
    const config = parseConfig(
      validEnv({
        NODE_ENV: undefined,
        PORT: undefined,
        LOG_LEVEL: undefined,
        JWT_ACCESS_TOKEN_TTL: undefined,
        JWT_REFRESH_TOKEN_TTL: undefined,
      }),
    );

    expect(config.nodeEnv).toBe('development');
    expect(config.port).toBe(4001);
    expect(config.logLevel).toBe('info');
    expect(config.jwt.accessTokenTtlSeconds).toBe(15 * 60);
    expect(config.jwt.refreshTokenTtlSeconds).toBe(7 * 24 * 60 * 60);
  });

  it('parses a comma-separated CORS origin list', () => {
    const config = parseConfig(
      validEnv({ CORS_ORIGIN: 'http://localhost:5173, https://app.yoursarthi.local' }),
    );
    expect(config.corsOrigins).toEqual(['http://localhost:5173', 'https://app.yoursarthi.local']);
  });

  it.each([
    'DATABASE_URL',
    'JWT_ISSUER',
    'JWT_AUDIENCE',
    'JWT_PRIVATE_KEY_PATH',
    'JWT_PUBLIC_KEY_PATH',
    'JWT_KEY_ID',
    'CORS_ORIGIN',
  ])('fails fast and names the variable when %s is missing', (key) => {
    expect(() => parseConfig(validEnv({ [key]: undefined }))).toThrow(ConfigError);
    expect(() => parseConfig(validEnv({ [key]: undefined }))).toThrow(key);
  });

  it.each<[string, string]>([
    ['DATABASE_URL', 'mysql://user:pass@localhost/db'],
    ['DATABASE_URL', 'not a url'],
    ['PORT', '70000'],
    ['PORT', 'abc'],
    ['NODE_ENV', 'staging'],
    ['JWT_ACCESS_TOKEN_TTL', '15 minutes'],
    ['CORS_ORIGIN', '*'],
    ['CORS_ORIGIN', 'http://localhost:5173/path'],
    ['JWT_ISSUER', '   '],
  ])('rejects invalid %s=%j', (key, value) => {
    expect(() => parseConfig(validEnv({ [key]: value }))).toThrow(ConfigError);
  });

  it('exposes database settings with a default pool size', () => {
    const config = parseConfig(validEnv());
    expect(config.database).toEqual({
      url: 'postgres://user:pass@localhost:5432/identity_test_db',
      poolMax: 10,
    });
    expect(parseConfig(validEnv({ DATABASE_POOL_MAX: '25' })).database.poolMax).toBe(25);
    expect(() => parseConfig(validEnv({ DATABASE_POOL_MAX: '0' }))).toThrow(ConfigError);
  });

  it('defaults TRUST_PROXY to false and rate limiting to 20 requests per 15 minutes', () => {
    const config = parseConfig(validEnv());
    expect(config.trustProxy).toBe(false);
    expect(config.rateLimit).toEqual({ windowSeconds: 900, authMax: 20, loginEmailMax: 10 });
  });

  it('defaults the refresh cookie to Secure (fail safe)', () => {
    expect(parseConfig(validEnv()).refreshCookie.secure).toBe(true);
    expect(parseConfig(validEnv({ REFRESH_COOKIE_SECURE: 'false' })).refreshCookie.secure).toBe(
      false,
    );
  });

  it.each(['yes', '1', 'TRUE', ''])('rejects REFRESH_COOKIE_SECURE=%j', (value) => {
    expect(() => parseConfig(validEnv({ REFRESH_COOKIE_SECURE: value }))).toThrow(
      /REFRESH_COOKIE_SECURE/,
    );
  });

  it.each<[string, false | number]>([
    ['false', false],
    ['0', false],
    ['1', 1],
    ['2', 2],
  ])('parses TRUST_PROXY=%j', (value, expected) => {
    expect(parseConfig(validEnv({ TRUST_PROXY: value })).trustProxy).toBe(expected);
  });

  it.each(['true', '11', '-1', 'loopback', '1.5'])('rejects TRUST_PROXY=%j', (value) => {
    expect(() => parseConfig(validEnv({ TRUST_PROXY: value }))).toThrow(/TRUST_PROXY/);
  });

  it('defaults to no previous public keys', () => {
    expect(parseConfig(validEnv()).jwt.previousPublicKeys).toEqual([]);
    expect(
      parseConfig(validEnv({ JWT_PREVIOUS_PUBLIC_KEYS: '  ' })).jwt.previousPublicKeys,
    ).toEqual([]);
  });

  it('parses JWT_PREVIOUS_PUBLIC_KEYS as kid=path pairs', () => {
    const config = parseConfig(
      validEnv({ JWT_PREVIOUS_PUBLIC_KEYS: 'key-0=./.keys/k0.pem, key-old=/secrets/old.pem' }),
    );
    expect(config.jwt.previousPublicKeys).toEqual([
      { kid: 'key-0', path: './.keys/k0.pem' },
      { kid: 'key-old', path: '/secrets/old.pem' },
    ]);
  });

  it.each(['no-equals-sign', '=./path.pem', 'kid=', 'bad kid=./k.pem'])(
    'rejects the malformed JWT_PREVIOUS_PUBLIC_KEYS entry %j',
    (value) => {
      expect(() => parseConfig(validEnv({ JWT_PREVIOUS_PUBLIC_KEYS: value }))).toThrow(
        /JWT_PREVIOUS_PUBLIC_KEYS/,
      );
    },
  );

  it('rejects a previous key id that repeats JWT_KEY_ID or another previous key', () => {
    expect(() =>
      parseConfig(validEnv({ JWT_KEY_ID: 'k1', JWT_PREVIOUS_PUBLIC_KEYS: 'k1=./old.pem' })),
    ).toThrow(/key ids must be unique/);
    expect(() =>
      parseConfig(validEnv({ JWT_PREVIOUS_PUBLIC_KEYS: 'k0=./a.pem,k0=./b.pem' })),
    ).toThrow(/key ids must be unique/);
  });

  it.each(['has space', 'x'.repeat(65), 'key/1'])('rejects the JWT_KEY_ID %j', (kid) => {
    expect(() => parseConfig(validEnv({ JWT_KEY_ID: kid }))).toThrow(/JWT_KEY_ID/);
  });

  describe('productionConfigWarnings', () => {
    const prod = (overrides: Record<string, string> = {}) =>
      parseConfig(
        validEnv({ NODE_ENV: 'production', CORS_ORIGIN: 'https://app.example', ...overrides }),
      );

    it('is silent for a safe production configuration', () => {
      expect(productionConfigWarnings(prod())).toEqual([]);
    });

    it('is silent outside production, whatever the settings', () => {
      const dev = parseConfig(
        validEnv({ REFRESH_COOKIE_SECURE: 'false', CORS_ORIGIN: 'http://insecure.example' }),
      );
      expect(productionConfigWarnings(dev)).toEqual([]);
    });

    it('warns about a non-Secure refresh cookie in production', () => {
      expect(productionConfigWarnings(prod({ REFRESH_COOKIE_SECURE: 'false' }))).toEqual([
        expect.stringMatching(/REFRESH_COOKIE_SECURE=false/) as string,
      ]);
    });

    it('warns about public non-HTTPS CORS origins, but not localhost', () => {
      const warnings = productionConfigWarnings(
        prod({ CORS_ORIGIN: 'http://localhost:5173,http://app.example,https://ok.example' }),
      );
      expect(warnings).toEqual([expect.stringMatching(/http:\/\/app\.example/) as string]);
    });
  });

  it('explains an unencoded "@" in the database password', () => {
    expect(() =>
      parseConfig(validEnv({ DATABASE_URL: 'postgres://user:p@ss@localhost:5432/db' })),
    ).toThrow(/unencoded "@".*%40/);
  });

  it('accepts a percent-encoded "@" in the database password', () => {
    const url = 'postgres://user:p%40ss@localhost:5432/db';
    expect(parseConfig(validEnv({ DATABASE_URL: url })).database.url).toBe(url);
  });

  it('rejects an access-token TTL that is not shorter than the refresh-token TTL', () => {
    expect(() =>
      parseConfig(validEnv({ JWT_ACCESS_TOKEN_TTL: '7d', JWT_REFRESH_TOKEN_TTL: '1d' })),
    ).toThrow(/JWT_ACCESS_TOKEN_TTL/);
  });
});
