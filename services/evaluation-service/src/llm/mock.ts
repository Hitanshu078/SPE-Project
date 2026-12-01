import { createHash } from 'node:crypto';
import type { RubricCriterion, SnapshotQuestion } from '@yoursarthi/contracts';
import { MARK_STEP, roundToStep } from '../domain/ai-output.js';
import {
  TransientError,
  type EvaluationRequest,
  type LlmProvider,
  type LlmResponse,
  type RubricRequest,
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
 *
 * Rubric generation reads the same markers from the paper's instructions (there is no file):
 * MOCK:TRANSIENT fails every call; MOCK:INVALID makes the first rubric not add up.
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

  async function rubric(request: RubricRequest, repairing: boolean): Promise<LlmResponse> {
    const latency = options.latencyMinMs + random() * (options.latencyMaxMs - options.latencyMinMs);
    await sleep(Math.round(latency));

    const instructions = request.snapshot.instructions;
    if (instructions.includes(MOCK_MARKERS.transient) || random() < options.failureRate) {
      throw new TransientError('mock provider: simulated upstream failure (HTTP 503)');
    }
    const invalid = instructions.includes(MOCK_MARKERS.invalid) && !repairing;
    const questions = request.questions.map((q) => {
      const criteria = mockCriteria(q);
      if (invalid && criteria[0]) criteria[0] = { ...criteria[0], marks: criteria[0].marks + 1 };
      return { questionId: q.questionId, criteria };
    });
    return {
      raw: { questions },
      usage: {
        inputTokens: Math.round(JSON.stringify(request.questions).length / 4) + 300,
        outputTokens: questions.length * 60,
      },
    };
  }

  return {
    name: 'mock',
    model: 'mock-evaluator-v1',
    evaluate: (request) => respond(request, false),
    repair: (request) => respond(request, true),
    generateRubric: (request, repair) => rubric(request, repair !== undefined),
  };
}

/**
 * Up to three criteria built from the model answer's sentences (or generic examiner criteria),
 * with marks on the 0.5 grid that always add up exactly to the question's maximum.
 */
export function mockCriteria(question: SnapshotQuestion): RubricCriterion[] {
  const points = question.modelAnswer
    .split(/(?<=[.;!?])\s+/)
    .map((p) => p.trim().replace(/[.;!?]+$/, ''))
    .filter((p) => p.length > 0)
    .slice(0, 3);
  const descriptions =
    points.length > 0
      ? points.map((p) => `States: ${p.slice(0, 200)}`)
      : [
          'Identifies the key concept the question asks about',
          'Explains it correctly with relevant detail',
          'Supports the answer with an example or justification',
        ];
  const steps = Math.round(question.maxMarks / MARK_STEP);
  const count = Math.max(1, Math.min(descriptions.length, steps));
  const base = Math.floor(steps / count);
  return descriptions.slice(0, count).map((criterion, i) => ({
    criterion,
    // The first criteria absorb the remainder, so the total is exact.
    marks: (base + (i < steps % count ? 1 : 0)) * MARK_STEP,
  }));
}
