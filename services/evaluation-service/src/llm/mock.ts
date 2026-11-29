import { createHash } from 'node:crypto';
import { roundToStep } from '../domain/ai-output.js';
import {
  TransientError,
  type EvaluationRequest,
  type LlmProvider,
  type LlmResponse,
} from './provider.js';

export interface MockOptions {
  latencyMinMs: number;
  latencyMaxMs: number;
  /** Probability (0-1) that a call fails with a transient error, to exercise retries. */
  failureRate: number;
  random?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Markers that a test or demo file can contain to steer the mock (they are plain text, so a
 * generated PDF only needs to include the string):
 *
 *   MOCK:TRANSIENT  every call fails transiently → retries → DLQ → FAILED (poison-message demo)
 *   MOCK:ILLEGIBLE  every answer is flagged illegible → NEEDS_REVIEW
 *   MOCK:INVALID    first reply has out-of-range marks → repair request → valid reply
 */
export const MOCK_MARKERS = {
  transient: 'MOCK:TRANSIENT',
  illegible: 'MOCK:ILLEGIBLE',
  invalid: 'MOCK:INVALID',
} as const;

/** A stable number in [0, 1) derived from the inputs, so the same sheet always gets the same marks. */
function unit(...parts: string[]): number {
  const digest = createHash('sha256').update(parts.join('|')).digest();
  return digest.readUInt32BE(0) / 0x1_0000_0000;
}

/**
 * Deterministic stand-in for Gemini with realistic latency and no quota. Used by tests and by
 * the 200-sheet KEDA demo, which should measure our system, not Google's rate limiter.
 */
export function createMockProvider(options: MockOptions): LlmProvider {
  const random = options.random ?? Math.random;
  const sleep = options.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));

  async function respond(request: EvaluationRequest, repairing: boolean): Promise<LlmResponse> {
    const latency = options.latencyMinMs + random() * (options.latencyMaxMs - options.latencyMinMs);
    await sleep(Math.round(latency));

    const content = request.file.data.toString('latin1');
    if (content.includes(MOCK_MARKERS.transient) || random() < options.failureRate) {
      throw new TransientError('mock provider: simulated upstream failure (HTTP 503)');
    }
    const illegible = content.includes(MOCK_MARKERS.illegible);
    const invalid = content.includes(MOCK_MARKERS.invalid) && !repairing;

    const questions = request.snapshot.questions.map((q) => {
      const share = 0.4 + 0.6 * unit(request.sheetId, q.questionId, 'marks');
      const marks = illegible ? 0 : roundToStep(q.maxMarks * share);
      return {
        questionId: q.questionId,
        marksAwarded: invalid ? q.maxMarks + 10 : marks,
        feedback: illegible
          ? 'The answer could not be read.'
          : `Mock evaluation: ${marks} of ${q.maxMarks} marks. Covers the main idea; add detail from the rubric.`,
        confidence: illegible
          ? 0.2
          : Math.round((0.7 + 0.29 * unit(request.sheetId, q.questionId, 'conf')) * 100) / 100,
        illegible,
      };
    });

    const promptSize = JSON.stringify(request.snapshot).length;
    return {
      raw: { questions },
      usage: { inputTokens: Math.round(promptSize / 4) + 258, outputTokens: questions.length * 40 },
    };
  }

  return {
    name: 'mock',
    model: 'mock-evaluator-v1',
    evaluate: (request) => respond(request, false),
    repair: (request) => respond(request, true),
  };
}
