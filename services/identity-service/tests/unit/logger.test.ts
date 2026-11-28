import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createLogger } from '../../src/utils/logger.js';

function captureLogger() {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      lines.push(chunk.toString());
      callback();
    },
  });
  const logger = createLogger({ logLevel: 'info', nodeEnv: 'test' }, stream);
  return { logger, output: () => lines.join('') };
}

describe('createLogger', () => {
  it('writes structured JSON with the service name', () => {
    const { logger, output } = captureLogger();
    logger.info({ userId: 'u1' }, 'hello');

    const entry = JSON.parse(output()) as Record<string, unknown>;
    expect(entry).toMatchObject({ name: 'identity-service', msg: 'hello', userId: 'u1' });
  });

  it('redacts credentials and tokens wherever they appear', () => {
    const { logger, output } = captureLogger();
    logger.info(
      {
        req: { headers: { authorization: 'Bearer eyJhbGciOi.secret', cookie: 'refresh=abc123' } },
        body: { email: 'a@example.com', password: 'hunter2' },
        user: { passwordHash: '$argon2id$v=19$...' },
        tokens: { accessToken: 'eyJ.access', refreshToken: 'opaque-refresh' },
      },
      'request with secrets',
    );

    const text = output();
    for (const secret of [
      'eyJhbGciOi.secret',
      'refresh=abc123',
      'hunter2',
      '$argon2id',
      'eyJ.access',
      'opaque-refresh',
    ]) {
      expect(text).not.toContain(secret);
    }
    expect(text).toContain('[REDACTED]');
    expect(text).toContain('a@example.com'); // non-secret fields are kept
  });
});
