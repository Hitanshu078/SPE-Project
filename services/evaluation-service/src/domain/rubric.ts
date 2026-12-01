import {
  RubricSource,
  type BatchRubricQuestion,
  type PaperSnapshot,
  type RubricCriterion,
  type RubricScope,
  type SnapshotQuestion,
} from '@yoursarthi/contracts';
import { z } from 'zod';
import { MARK_STEP } from './ai-output.js';

/**
 * Rubric-first grading (adapted from the YourSarthi prototype's "extract questions & rubrics"
 * step): before sheets are graded, the AI writes a mark-by-mark rubric for each question; faculty
 * can correct it; then every sheet of the batch is graded against that same rubric.
 *
 * Like the marks, a generated rubric is never trusted: every question's criteria must be
 * non-empty, positive, on the 0.5 grid, and add up exactly to the question's maximum marks.
 */

export const MAX_CRITERIA = 8;
export const MAX_CRITERION_LENGTH = 300;

/** One question's criteria as stored on the batch (the batch's own, not the paper's). */
export interface StoredRubricEntry {
  questionId: string;
  source: typeof RubricSource.AI | typeof RubricSource.FACULTY;
  criteria: RubricCriterion[];
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/** Problems with one question's criteria, phrased for a person or a repair prompt. */
export function criteriaProblems(criteria: RubricCriterion[], maxMarks: number): string[] {
  const problems: string[] = [];
  if (criteria.length === 0) problems.push('has no criteria');
  if (criteria.length > MAX_CRITERIA) problems.push(`has more than ${MAX_CRITERIA} criteria`);
  criteria.forEach((c, i) => {
    const text = c.criterion.trim();
    if (text.length === 0) problems.push(`criterion ${i + 1} has no description`);
    if (text.length > MAX_CRITERION_LENGTH) {
      problems.push(`criterion ${i + 1} is longer than ${MAX_CRITERION_LENGTH} characters`);
    }
    if (!Number.isFinite(c.marks) || c.marks <= 0) {
      problems.push(`criterion ${i + 1} must be worth more than 0 marks`);
    } else if (!Number.isInteger(c.marks / MARK_STEP)) {
      problems.push(`criterion ${i + 1} must be worth a multiple of ${MARK_STEP} marks`);
    }
  });
  const total = round1(criteria.reduce((t, c) => t + (Number.isFinite(c.marks) ? c.marks : 0), 0));
  if (criteria.length > 0 && total !== maxMarks) {
    problems.push(`criteria add up to ${total} marks instead of ${maxMarks}`);
  }
  return problems;
}

/**
 * The rubric each question of the batch is graded against: the batch's own criteria if it has
 * any for the question, else the moderated rubric from the paper, else none (model answer only).
 */
export function effectiveRubric(
  snapshot: PaperSnapshot,
  stored: StoredRubricEntry[],
): BatchRubricQuestion[] {
  const byId = new Map(stored.map((e) => [e.questionId, e]));
  return snapshot.questions.map((q) => {
    const own = byId.get(q.questionId);
    const base = {
      questionId: q.questionId,
      position: q.position,
      text: q.text,
      maxMarks: q.maxMarks,
      modelAnswer: q.modelAnswer,
    };
    if (own) return { ...base, source: own.source, criteria: own.criteria };
    if (q.rubric.length > 0) return { ...base, source: RubricSource.PAPER, criteria: q.rubric };
    return { ...base, source: RubricSource.NONE, criteria: [] };
  });
}

/** The snapshot as the grader sees it: every question carrying its effective rubric. */
export function applyRubric(snapshot: PaperSnapshot, stored: StoredRubricEntry[]): PaperSnapshot {
  if (stored.length === 0) return snapshot;
  const rubric = new Map(effectiveRubric(snapshot, stored).map((q) => [q.questionId, q.criteria]));
  return {
    ...snapshot,
    questions: snapshot.questions.map((q) => ({ ...q, rubric: rubric.get(q.questionId) ?? [] })),
  };
}

/**
 * The questions a generation request should write criteria for. "missing" (the default) keeps
 * every rubric a person wrote, the moderated paper's included; "all" rewrites all of them.
 */
export function rubricTargets(
  snapshot: PaperSnapshot,
  stored: StoredRubricEntry[],
  scope: RubricScope,
): SnapshotQuestion[] {
  if (scope === 'all') return snapshot.questions;
  const missing = new Set(
    effectiveRubric(snapshot, stored)
      .filter((q) => q.source === RubricSource.NONE)
      .map((q) => q.questionId),
  );
  return snapshot.questions.filter((q) => missing.has(q.questionId));
}

/** Replaces (or adds) entries by questionId, keeping paper order. */
export function mergeRubric(
  snapshot: PaperSnapshot,
  current: StoredRubricEntry[],
  updates: StoredRubricEntry[],
): StoredRubricEntry[] {
  const byId = new Map(current.map((e) => [e.questionId, e]));
  for (const update of updates) byId.set(update.questionId, update);
  return snapshot.questions.flatMap((q) => {
    const entry = byId.get(q.questionId);
    return entry ? [entry] : [];
  });
}

// ── AI output ────────────────────────────────────────────────────────────────

/** The JSON shape the model is asked for (also sent to Gemini as its response schema). */
export const aiRubricJsonSchema = {
  type: 'object',
  properties: {
    questions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          questionId: { type: 'string', description: 'The id of the question, exactly as given' },
          criteria: {
            type: 'array',
            description: `1 to ${MAX_CRITERIA} criteria whose marks add up to the question's maxMarks`,
            items: {
              type: 'object',
              properties: {
                criterion: {
                  type: 'string',
                  description: 'What the answer must show to earn these marks',
                },
                marks: { type: 'number', description: 'Marks for this criterion, in steps of 0.5' },
              },
              required: ['criterion', 'marks'],
            },
          },
        },
        required: ['questionId', 'criteria'],
      },
    },
  },
  required: ['questions'],
} as const;

const aiRubricSchema = z.object({
  questions: z.array(
    z.object({
      questionId: z.string(),
      criteria: z.array(z.object({ criterion: z.string(), marks: z.number() })),
    }),
  ),
});

type AiRubricQuestion = z.infer<typeof aiRubricSchema>['questions'][number];

export type RubricValidationFailure =
  | 'rubric_not_json'
  | 'rubric_schema'
  | 'rubric_unknown_question'
  | 'rubric_duplicate_question'
  | 'rubric_missing_question'
  | 'rubric_bad_criteria';

export interface RubricIssue {
  reason: RubricValidationFailure;
  message: string;
}

function parse(
  raw: unknown,
): { ok: true; data: AiRubricQuestion[] } | { ok: false; issue: RubricIssue } {
  let value = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw.trim().replace(/^```(?:json)?\s*|\s*```$/g, ''));
    } catch {
      return {
        ok: false,
        issue: { reason: 'rubric_not_json', message: 'the response is not valid JSON' },
      };
    }
  }
  const parsed = aiRubricSchema.safeParse(value);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return {
      ok: false,
      issue: {
        reason: 'rubric_schema',
        message: `the JSON does not match the required shape (${first?.path.join('.') ?? ''}: ${first?.message ?? 'invalid'})`,
      },
    };
  }
  return { ok: true, data: parsed.data.questions };
}

const trimCriteria = (criteria: RubricCriterion[]): RubricCriterion[] =>
  criteria.map((c) => ({ criterion: c.criterion.trim(), marks: c.marks }));

/**
 * Everything wrong with a generated rubric for `targets`. An empty list means it is usable as is.
 */
export function findRubricIssues(raw: unknown, targets: SnapshotQuestion[]): RubricIssue[] {
  const parsed = parse(raw);
  if (!parsed.ok) return [parsed.issue];

  const issues: RubricIssue[] = [];
  const expected = new Map(targets.map((q) => [q.questionId, q]));
  const seen = new Set<string>();
  for (const entry of parsed.data) {
    const question = expected.get(entry.questionId);
    if (!question) {
      issues.push({
        reason: 'rubric_unknown_question',
        message: `questionId "${entry.questionId}" is not one of the questions asked for`,
      });
      continue;
    }
    if (seen.has(entry.questionId)) {
      issues.push({
        reason: 'rubric_duplicate_question',
        message: `question ${question.position} (${entry.questionId}) appears more than once`,
      });
      continue;
    }
    seen.add(entry.questionId);
    for (const problem of criteriaProblems(trimCriteria(entry.criteria), question.maxMarks)) {
      issues.push({
        reason: 'rubric_bad_criteria',
        message: `question ${question.position}: ${problem}`,
      });
    }
  }
  for (const question of targets) {
    if (!seen.has(question.questionId)) {
      issues.push({
        reason: 'rubric_missing_question',
        message: `question ${question.position} (${question.questionId}) has no rubric`,
      });
    }
  }
  return issues;
}

/**
 * Keeps the questions whose generated criteria pass every rule; the others are reported so
 * faculty can write them by hand (until then they are graded against the model answer).
 */
export function extractValidRubric(
  raw: unknown,
  targets: SnapshotQuestion[],
): { entries: StoredRubricEntry[]; unusable: SnapshotQuestion[] } {
  const parsed = parse(raw);
  const byId = new Map<string, AiRubricQuestion>();
  for (const entry of parsed.ok ? parsed.data : []) {
    if (!byId.has(entry.questionId)) byId.set(entry.questionId, entry); // first one wins
  }
  const entries: StoredRubricEntry[] = [];
  const unusable: SnapshotQuestion[] = [];
  for (const question of targets) {
    const entry = byId.get(question.questionId);
    const criteria = entry ? trimCriteria(entry.criteria) : [];
    if (entry && criteriaProblems(criteria, question.maxMarks).length === 0) {
      entries.push({ questionId: question.questionId, source: RubricSource.AI, criteria });
    } else {
      unusable.push(question);
    }
  }
  return { entries, unusable };
}
