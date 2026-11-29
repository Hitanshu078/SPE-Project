import { AppError, ConfigError } from '@yoursarthi/common';
import { describe, expect, it, vi } from 'vitest';
import { createAssessmentClient } from '../../src/clients/assessment-client.js';
import { parseConfig } from '../../src/config/env.js';
import { rollNoFromFilename, sniffMimeType } from '../../src/domain/uploads.js';
import { pdf, png, snapshot } from '../helpers/fixtures.js';
import { validEnv } from '../helpers/env.js';

describe('upload rules', () => {
  it.each([
    ['21CS1042.pdf', '21CS1042'],
    ['21cs1042.PDF', '21CS1042'],
    ['scans/A-07.png', 'A-07'],
    ['C:\\scans\\b_12.jpeg', 'B_12'],
  ])('reads the roll number from %s', (filename, rollNo) => {
    expect(rollNoFromFilename(filename)).toBe(rollNo);
  });

  it.each(['.pdf', 'has space.pdf', 'a*b.pdf', `${'x'.repeat(40)}.pdf`, '-leading.pdf', 'dir/'])(
    'rejects the filename %s',
    (filename) => {
      expect(rollNoFromFilename(filename)).toBeNull();
    },
  );

  it('uses only the last path segment, so paths cannot smuggle anything in', () => {
    // Harmless either way: storage keys are server-generated UUIDs, never the filename.
    expect(rollNoFromFilename('../../etc/21CS1.pdf')).toBe('21CS1');
  });

  it('detects the real file type from magic bytes, not the name', () => {
    expect(sniffMimeType(pdf())).toBe('application/pdf');
    expect(sniffMimeType(png())).toBe('image/png');
    expect(sniffMimeType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(sniffMimeType(Buffer.from('RIFF\0\0\0\0WEBPVP8 ', 'latin1'))).toBe('image/webp');
    expect(sniffMimeType(Buffer.from('<html><script>'))).toBeNull();
    expect(sniffMimeType(Buffer.from('PK\x03\x04', 'latin1'))).toBeNull();
  });
});

describe('configuration', () => {
  it('defaults to the mock provider, so tests and demos need no key', () => {
    const config = parseConfig(validEnv());
    expect(config.llm.provider).toBe('mock');
    expect(config.llm.gemini.model).toBe('gemini-2.5-flash');
    expect(config.amqp).toMatchObject({ retryDelayMs: 30_000, maxAttempts: 3 });
  });

  it('requires GEMINI_API_KEY only in the worker, and only for the gemini provider', () => {
    const env = validEnv({ LLM_PROVIDER: 'gemini' });
    expect(() => parseConfig(env, 'api')).not.toThrow();
    expect(() => parseConfig(env, 'worker')).toThrow(ConfigError);
    const worker = parseConfig({ ...env, GEMINI_API_KEY: 'k' }, 'worker');
    expect(worker.llm.gemini.apiKey).toBe('k');
  });

  it('never hands the Gemini key to the API process', () => {
    expect(parseConfig(validEnv({ GEMINI_API_KEY: 'k' }), 'api').llm.gemini.apiKey).toBeUndefined();
  });

  it.each([
    { AMQP_URL: 'http://localhost:5672' },
    { S3_BUCKET: 'Not_A_Bucket' },
    { MOCK_LATENCY_MIN_MS: '9000', MOCK_LATENCY_MAX_MS: '1000' },
    { LLM_PROVIDER: 'openai' },
  ])('rejects %o', (overrides) => {
    expect(() => parseConfig(validEnv(overrides))).toThrow(ConfigError);
  });
});

describe('assessment client', () => {
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const client = (fetchImpl: () => Promise<Response>) =>
    createAssessmentClient({
      baseUrl: 'http://assessment',
      timeoutMs: 1000,
      fetch: vi.fn(fetchImpl),
      retryDelayMs: () => 0,
    });

  async function errorOf(promise: Promise<unknown>): Promise<AppError> {
    try {
      await promise;
    } catch (error) {
      if (error instanceof AppError) return error;
      throw error;
    }
    throw new Error('expected an AppError');
  }

  it('returns a validated snapshot and forwards the caller’s token', async () => {
    const fetchImpl = vi.fn(() =>
      Promise.resolve(json(200, { success: true, data: { snapshot } })),
    );
    const c = createAssessmentClient({
      baseUrl: 'http://assessment',
      timeoutMs: 1000,
      fetch: fetchImpl,
    });
    expect(await c.getSnapshot(snapshot.paperId, 'tok')).toEqual(snapshot);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`http://assessment/api/v1/assessment/papers/${snapshot.paperId}/snapshot`);
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer tok');
  });

  it.each([
    [404, 404, 'NOT_FOUND'],
    [409, 409, 'PAPER_NOT_APPROVED'],
    [403, 403, 'FORBIDDEN'],
    [401, 503, 'DEPENDENCY_UNAVAILABLE'],
  ])('maps HTTP %i to %i %s', async (upstream, status, code) => {
    const error = await errorOf(
      client(() => Promise.resolve(json(upstream, { success: false }))).getSnapshot(
        snapshot.paperId,
        't',
      ),
    );
    expect([error.status, error.code]).toEqual([status, code]);
  });

  it('retries once on a 5xx, then reports the dependency as unavailable', async () => {
    const fetchImpl = vi.fn(() => Promise.resolve(json(503, {})));
    const c = createAssessmentClient({
      baseUrl: 'http://a',
      timeoutMs: 1000,
      fetch: fetchImpl,
      retryDelayMs: () => 0,
    });
    const error = await errorOf(c.getSnapshot(snapshot.paperId, 't'));
    expect(error.code).toBe('DEPENDENCY_UNAVAILABLE');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('treats a malformed snapshot as the dependency being broken', async () => {
    const error = await errorOf(
      client(() =>
        Promise.resolve(json(200, { success: true, data: { snapshot: { paperId: 'x' } } })),
      ).getSnapshot(snapshot.paperId, 't'),
    );
    expect(error.status).toBe(503);
  });

  it('reports network failures as 503', async () => {
    const error = await errorOf(
      client(() => Promise.reject(new TypeError('fetch failed'))).getSnapshot(
        snapshot.paperId,
        't',
      ),
    );
    expect(error.code).toBe('DEPENDENCY_UNAVAILABLE');
  });
});
