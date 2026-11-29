import type { PaperSnapshot } from '@yoursarthi/contracts';
import { z } from 'zod';

/**
 * Validation of what the LLM returns. The model is never trusted: its JSON is checked against
 * the paper, marks are range-checked and rounded here, and the total is always recomputed
 * server-side (any total the model offers is ignored).
 */

export const MAX_FEEDBACK_LENGTH = 600;
export const MARK_STEP = 0.5;

/** The JSON shape the model is asked for (also sent to Gemini as its response schema). */
export const aiEvaluationJsonSchema = {
  type: 'object',
  properties: {
    questions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          questionId: { type: 'string', description: 'The id of the question, exactly as given' },
          marksAwarded: { type: 'number', description: 'Marks for this answer, in steps of 0.5' },
          feedback: { type: 'string', description: 'One to three sentences for the student' },
          confidence: { type: 'number', minimum: 0, maximum: 1 },
          illegible: { type: 'boolean', description: 'True if the answer cannot be read' },
        },
        required: ['questionId', 'marksAwarded', 'feedback', 'confidence', 'illegible'],
      },
    },
  },
  required: ['questions'],
} as const;

/** Lenient parse: unknown keys (e.g. a "total") are stripped, not errors. */
const aiEvaluationSchema = z.object({
  questions: z.array(
    z.object({
      questionId: z.string(),
      marksAwarded: z.number(),
      feedback: z.string(),
      confidence: z.number(),
      illegible: z.boolean().default(false),
    }),
  ),
});

type AiQuestion = z.infer<typeof aiEvaluationSchema>['questions'][number];

export type ValidationFailure =
  | 'not_json'
  | 'schema'
  | 'missing_question'
  | 'unknown_question'
  | 'duplicate_question'
  | 'marks_out_of_range'
  | 'empty_feedback';

export interface ValidationIssue {
  reason: ValidationFailure;
  message: string;
}

/** One question's validated result, ready to store. */
export interface ResultDraft {
  questionId: string;
  position: number;
  coCode: string;
  marksAwarded: number;
  maxMarks: number;
  feedback: string;
  confidence: number;
  illegible: boolean;
}

export interface EvaluationOutcome {
  results: ResultDraft[];
  totalMarks: number;
  minConfidence: number;
  /** Why the sheet needs a human (empty if the AI result can be trusted as is). */
  reviewReasons: string[];
}

export const roundToStep = (n: number, step = MARK_STEP) => Math.round(n / step) * step;
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
const sum = (values: number[]) => Math.round(values.reduce((a, b) => a + b, 0) * 10) / 10;

type Parsed = { ok: true; data: AiQuestion[] } | { ok: false; issue: ValidationIssue };

function parse(raw: unknown): Parsed {
  let value = raw;
  if (typeof raw === 'string') {
    try {
      // Models sometimes wrap JSON in a Markdown fence despite the JSON response mode.
      value = JSON.parse(raw.trim().replace(/^```(?:json)?\s*|\s*```$/g, ''));
    } catch {
      return {
        ok: false,
        issue: { reason: 'not_json', message: 'the response is not valid JSON' },
      };
    }
  }
  const parsed = aiEvaluationSchema.safeParse(value);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      ok: false,
      issue: {
        reason: 'schema',
        message: `the JSON does not match the required shape (${first?.path.join('.') ?? ''}: ${first?.message ?? 'invalid'})`,
      },
    };
  }
  return { ok: true, data: parsed.data.questions };
}

/**
 * Strict validation: every rule must hold. Returns the problems found, phrased so they can be
 * sent back to the model in a repair request. An empty list means the output is usable as is.
 */
export function findIssues(raw: unknown, snapshot: PaperSnapshot): ValidationIssue[] {
  const parsed = parse(raw);
  if (!parsed.ok) return [parsed.issue];
  const data = parsed.data;

  const issues: ValidationIssue[] = [];
  const expected = new Map(snapshot.questions.map((q) => [q.questionId, q]));
  const seen = new Set<string>();

  for (const answer of data) {
    const question = expected.get(answer.questionId);
    if (!question) {
      issues.push({
        reason: 'unknown_question',
        message: `questionId "${answer.questionId}" is not a question of this paper`,
      });
      continue;
    }
    if (seen.has(answer.questionId)) {
      issues.push({
        reason: 'duplicate_question',
        message: `question ${question.position} (${answer.questionId}) appears more than once`,
      });
      continue;
    }
    seen.add(answer.questionId);
    if (
      !Number.isFinite(answer.marksAwarded) ||
      answer.marksAwarded < 0 ||
      answer.marksAwarded > question.maxMarks
    ) {
      issues.push({
        reason: 'marks_out_of_range',
        message: `question ${question.position}: ${answer.marksAwarded} marks is outside 0-${question.maxMarks}`,
      });
    }
    if (answer.feedback.trim().length === 0) {
      issues.push({
        reason: 'empty_feedback',
        message: `question ${question.position}: feedback must not be empty`,
      });
    }
  }
  for (const question of snapshot.questions) {
    if (!seen.has(question.questionId)) {
      issues.push({
        reason: 'missing_question',
        message: `question ${question.position} (${question.questionId}) has no result`,
      });
    }
  }
  return issues;
}

export const MANUAL_REVIEW_FEEDBACK =
  'The AI evaluator could not produce a reliable result for this answer. Please mark it manually.';

/**
 * Builds the stored result from model output, always producing exactly one row per question:
 * marks are clamped and rounded to 0.5, feedback is trimmed to length, confidence clamped to
 * 0-1. Anything that had to be fixed, any low-confidence or illegible answer, and any question
 * the model skipped (stored as 0 marks, confidence 0) is listed in `reviewReasons`.
 */
export function buildOutcome(
  raw: unknown,
  snapshot: PaperSnapshot,
  options: { minConfidence: number; issues?: ValidationIssue[] },
): EvaluationOutcome {
  const parsed = parse(raw);
  const byId = new Map<string, AiQuestion>();
  for (const answer of parsed.ok ? parsed.data : []) {
    if (!byId.has(answer.questionId)) byId.set(answer.questionId, answer); // first one wins
  }

  const reviewReasons = new Set<string>(
    (options.issues ?? []).map((i) => `AI output corrected: ${i.message}`),
  );

  const results = snapshot.questions.map((q): ResultDraft => {
    const answer = byId.get(q.questionId);
    if (!answer) {
      return {
        questionId: q.questionId,
        position: q.position,
        coCode: q.coCode,
        marksAwarded: 0,
        maxMarks: q.maxMarks,
        feedback: MANUAL_REVIEW_FEEDBACK,
        confidence: 0,
        illegible: false,
      };
    }
    const marks = Number.isFinite(answer.marksAwarded) ? answer.marksAwarded : 0;
    const feedback = answer.feedback.trim() || MANUAL_REVIEW_FEEDBACK;
    return {
      questionId: q.questionId,
      position: q.position,
      coCode: q.coCode,
      marksAwarded: clamp(roundToStep(marks), 0, q.maxMarks),
      maxMarks: q.maxMarks,
      feedback:
        feedback.length > MAX_FEEDBACK_LENGTH
          ? `${feedback.slice(0, MAX_FEEDBACK_LENGTH - 1).trimEnd()}…`
          : feedback,
      confidence: Number.isFinite(answer.confidence) ? clamp(answer.confidence, 0, 1) : 0,
      illegible: answer.illegible,
    };
  });

  for (const r of results) {
    if (r.illegible) reviewReasons.add(`question ${r.position}: the answer was marked illegible`);
    if (r.confidence < options.minConfidence) {
      reviewReasons.add(
        `question ${r.position}: AI confidence ${r.confidence.toFixed(2)} is below ${options.minConfidence}`,
      );
    }
  }

  return {
    results,
    totalMarks: sum(results.map((r) => r.marksAwarded)),
    minConfidence: Math.min(...results.map((r) => r.confidence)),
    reviewReasons: [...reviewReasons],
  };
}
