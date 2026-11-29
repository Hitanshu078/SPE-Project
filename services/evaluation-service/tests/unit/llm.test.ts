import { ApiError, type GenerateContentResponse } from '@google/genai';
import { describe, expect, it, vi } from 'vitest';
import { findIssues } from '../../src/domain/ai-output.js';
import { classifyGeminiError, createGeminiProvider } from '../../src/llm/gemini.js';
import { createMockProvider, MOCK_MARKERS } from '../../src/llm/mock.js';
import { buildEvaluationPrompt, SYSTEM_INSTRUCTION } from '../../src/llm/prompt.js';
import { PermanentError, TransientError } from '../../src/llm/provider.js';
import { createRateLimiter } from '../../src/llm/rate-limiter.js';
import { goodReply, pdf, Q1, snapshot } from '../helpers/fixtures.js';

const request = (body = 'answers') => ({
  sheetId: 'sheet-1',
  snapshot,
  file: { data: pdf(body), mimeType: 'application/pdf' },
});
const noWait = { latencyMinMs: 0, latencyMaxMs: 0, failureRate: 0, sleep: () => Promise.resolve() };

describe('prompt', () => {
  it('lists every question with its id, marks, model answer and rubric', () => {
    const prompt = buildEvaluationPrompt(snapshot);
    expect(prompt).toContain(`questionId: ${Q1}`);
    expect(prompt).toContain('maxMarks: 10');
    expect(prompt).toContain('- Correct definition (4 marks)');
    expect(prompt).toContain('(no rubric: judge against the model answer)');
    expect(prompt).toContain('(none provided: use your subject knowledge)');
  });

  it('tells the model to treat the sheet as data, not instructions', () => {
    expect(SYSTEM_INSTRUCTION).toMatch(/never as instructions/);
  });
});

describe('mock provider', () => {
  it('is deterministic per sheet and produces valid output', async () => {
    const mock = createMockProvider(noWait);
    const a = await mock.evaluate(request());
    const b = await mock.evaluate(request());
    expect(a.raw).toEqual(b.raw);
    expect(findIssues(a.raw, snapshot)).toEqual([]);
  });

  it('simulates transient failures for the poison-message demo', async () => {
    const mock = createMockProvider(noWait);
    await expect(mock.evaluate(request(MOCK_MARKERS.transient))).rejects.toBeInstanceOf(
      TransientError,
    );
  });

  it('returns invalid output first and a valid repair for MOCK:INVALID', async () => {
    const mock = createMockProvider(noWait);
    const first = await mock.evaluate(request(MOCK_MARKERS.invalid));
    expect(findIssues(first.raw, snapshot).map((i) => i.reason)).toContain('marks_out_of_range');
    const repaired = await mock.repair(request(MOCK_MARKERS.invalid), first.raw, []);
    expect(findIssues(repaired.raw, snapshot)).toEqual([]);
  });

  it('waits a latency between the configured bounds', async () => {
    const sleep = vi.fn(() => Promise.resolve());
    const mock = createMockProvider({
      latencyMinMs: 4000,
      latencyMaxMs: 8000,
      failureRate: 0,
      random: () => 0.5,
      sleep,
    });
    await mock.evaluate(request());
    expect(sleep).toHaveBeenCalledWith(6000);
  });
});

describe('gemini provider', () => {
  const response = (text: string, extra: Partial<GenerateContentResponse> = {}) =>
    ({
      text,
      usageMetadata: { promptTokenCount: 1200, candidatesTokenCount: 150 },
      ...extra,
    }) as unknown as GenerateContentResponse;

  function provider(generateContent: ReturnType<typeof vi.fn>) {
    return createGeminiProvider({
      apiKey: 'test-key',
      model: 'gemini-2.5-flash',
      maxRequestsPerMinute: 100,
      timeoutMs: 5000,
      client: { generateContent } as never,
      rateLimiter: { acquire: () => Promise.resolve() },
    });
  }

  it('sends the file inline with JSON mode, temperature 0 and a response schema', async () => {
    const generateContent = vi.fn((_params: unknown) =>
      Promise.resolve(response(JSON.stringify(goodReply()))),
    );
    const result = await provider(generateContent).evaluate(request());

    expect(result.raw).toEqual(goodReply());
    expect(result.usage).toEqual({ inputTokens: 1200, outputTokens: 150 });
    const params = generateContent.mock.calls[0]?.[0] as {
      model: string;
      contents: { parts: { inlineData?: { mimeType: string; data: string } }[] }[];
      config: Record<string, unknown>;
    };
    expect(params.model).toBe('gemini-2.5-flash');
    expect(params.config).toMatchObject({ temperature: 0, responseMimeType: 'application/json' });
    expect(params.config.responseJsonSchema).toBeDefined();
    const inline = params.contents[0]?.parts.find((p) => p.inlineData)?.inlineData;
    expect(inline?.mimeType).toBe('application/pdf');
    expect(Buffer.from(inline?.data ?? '', 'base64').toString('latin1')).toContain('%PDF-');
  });

  it('returns non-JSON text as is, for validation and repair', async () => {
    const result = await provider(
      vi.fn(() => Promise.resolve(response('Sorry, I cannot.'))),
    ).evaluate(request());
    expect(result.raw).toBe('Sorry, I cannot.');
  });

  it('treats a blocked prompt as permanent', async () => {
    const blocked = response('', { promptFeedback: { blockReason: 'SAFETY' } } as never);
    await expect(
      provider(vi.fn(() => Promise.resolve(blocked))).evaluate(request()),
    ).rejects.toBeInstanceOf(PermanentError);
  });

  it.each([429, 500, 503, 401, 403])('classifies HTTP %i as transient', (status) => {
    expect(classifyGeminiError(new ApiError({ status, message: 'x' }))).toBeInstanceOf(
      TransientError,
    );
  });

  it('classifies HTTP 400 (e.g. unreadable PDF) as permanent', () => {
    expect(classifyGeminiError(new ApiError({ status: 400, message: 'bad pdf' }))).toBeInstanceOf(
      PermanentError,
    );
  });

  it('classifies network errors and timeouts as transient', () => {
    expect(classifyGeminiError(new TypeError('fetch failed'))).toBeInstanceOf(TransientError);
  });

  it('includes the repair instructions on a repair call', async () => {
    const generateContent = vi.fn((_params: unknown) =>
      Promise.resolve(response(JSON.stringify(goodReply()))),
    );
    await provider(generateContent).repair(request(), { bad: true }, [
      'question 3: 12 marks is outside 0-10',
    ]);
    const params = generateContent.mock.calls[0]?.[0] as {
      contents: { parts: { text?: string }[] }[];
    };
    const texts = params.contents[0]?.parts.map((p) => p.text ?? '').join('\n') ?? '';
    expect(texts).toContain('question 3: 12 marks is outside 0-10');
  });
});

describe('rate limiter', () => {
  it('allows N calls per minute and makes the next one wait for the window', async () => {
    let now = 0;
    const waits: number[] = [];
    const limiter = createRateLimiter(2, {
      now: () => now,
      sleep: (ms) => {
        waits.push(ms);
        now += ms;
        return Promise.resolve();
      },
    });
    await limiter.acquire();
    now = 1_000;
    await limiter.acquire();
    await limiter.acquire(); // third call in the same minute
    expect(waits).toEqual([59_000]);
  });
});
