import { describe, expect, it } from 'vitest';
import {
  buildOutcome,
  findIssues,
  MANUAL_REVIEW_FEEDBACK,
  MAX_FEEDBACK_LENGTH,
} from '../../src/domain/ai-output.js';
import { goodReply, Q1, Q2, Q3, snapshot } from '../helpers/fixtures.js';

const reasons = (raw: unknown) => findIssues(raw, snapshot).map((i) => i.reason);

describe('findIssues (strict validation of model output)', () => {
  it('accepts a complete, in-range reply', () => {
    expect(findIssues(goodReply(), snapshot)).toEqual([]);
  });

  it('accepts JSON text, including a Markdown-fenced reply', () => {
    expect(findIssues(JSON.stringify(goodReply()), snapshot)).toEqual([]);
    expect(findIssues('```json\n' + JSON.stringify(goodReply()) + '\n```', snapshot)).toEqual([]);
  });

  it('ignores extra keys such as a model-computed total', () => {
    expect(findIssues({ ...goodReply(), total: 999 }, snapshot)).toEqual([]);
  });

  it('rejects text that is not JSON', () => {
    expect(reasons('I think the student did well.')).toEqual(['not_json']);
  });

  it('rejects JSON of the wrong shape', () => {
    expect(reasons({ results: [] })).toEqual(['schema']);
    expect(reasons({ questions: [{ questionId: Q1, marksAwarded: '3' }] })).toEqual(['schema']);
  });

  it('requires every question exactly once and no others', () => {
    const reply = goodReply();
    const missing = { questions: reply.questions.slice(0, 2) };
    expect(reasons(missing)).toEqual(['missing_question']);

    const extra = {
      questions: [...reply.questions, { ...reply.questions[0], questionId: 'q-99' }],
    };
    expect(reasons(extra)).toEqual(['unknown_question']);

    const duplicate = { questions: [...reply.questions, reply.questions[1]] };
    expect(reasons(duplicate)).toEqual(['duplicate_question']);
  });

  it.each([[-1], [4.5], [1e9]])('flags %s marks on a 4-mark question as out of range', (marks) => {
    expect(reasons(goodReply([{ marksAwarded: marks }]))).toContain('marks_out_of_range');
  });

  it('treats a non-finite number as a schema error', () => {
    expect(reasons(goodReply([{ marksAwarded: Number.NaN }]))).toEqual(['schema']);
  });

  it('requires non-empty feedback', () => {
    expect(reasons(goodReply([{}, { feedback: '   ' }]))).toEqual(['empty_feedback']);
  });

  it('phrases issues so they can be sent back to the model', () => {
    const [issue] = findIssues(goodReply([{}, {}, { marksAwarded: 12 }]), snapshot);
    expect(issue?.message).toBe('question 3: 12 marks is outside 0-10');
  });
});

describe('buildOutcome (what gets stored)', () => {
  const options = { minConfidence: 0.6 };

  it('recomputes the total server-side and keeps one row per question in paper order', () => {
    const outcome = buildOutcome({ ...goodReply(), total: 20 }, snapshot, options);
    expect(outcome.totalMarks).toBe(14.5);
    expect(outcome.results.map((r) => [r.questionId, r.position, r.coCode, r.maxMarks])).toEqual([
      [Q1, 1, 'CO1', 4],
      [Q2, 2, 'CO2', 6],
      [Q3, 3, 'CO3', 10],
    ]);
    expect(outcome.reviewReasons).toEqual([]);
    expect(outcome.minConfidence).toBe(0.75);
  });

  it('rounds marks to the nearest 0.5 and clamps them to the question range', () => {
    const outcome = buildOutcome(
      goodReply([{ marksAwarded: 2.26 }, { marksAwarded: -3 }, { marksAwarded: 99 }]),
      snapshot,
      options,
    );
    expect(outcome.results.map((r) => r.marksAwarded)).toEqual([2.5, 0, 10]);
  });

  it('clamps confidence to 0-1 and truncates long feedback', () => {
    const outcome = buildOutcome(
      goodReply([{ confidence: 7, feedback: 'x'.repeat(2000) }]),
      snapshot,
      options,
    );
    expect(outcome.results[0]?.confidence).toBe(1);
    expect(outcome.results[0]?.feedback).toHaveLength(MAX_FEEDBACK_LENGTH);
  });

  it('sends low-confidence and illegible answers to review', () => {
    const outcome = buildOutcome(
      goodReply([{ confidence: 0.3 }, { illegible: true }]),
      snapshot,
      options,
    );
    expect(outcome.reviewReasons).toEqual([
      'question 1: AI confidence 0.30 is below 0.6',
      'question 2: the answer was marked illegible',
    ]);
  });

  it('fills skipped questions with a zero, zero-confidence placeholder for manual marking', () => {
    const outcome = buildOutcome(
      { questions: goodReply().questions.slice(0, 1) },
      snapshot,
      options,
    );
    expect(outcome.results).toHaveLength(3);
    expect(outcome.results[2]).toMatchObject({
      marksAwarded: 0,
      confidence: 0,
      feedback: MANUAL_REVIEW_FEEDBACK,
    });
    expect(outcome.reviewReasons.length).toBeGreaterThan(0);
  });

  it('still produces a full manual-review grid from unusable output', () => {
    const outcome = buildOutcome('not json at all', snapshot, {
      ...options,
      issues: [{ reason: 'not_json', message: 'the response is not valid JSON' }],
    });
    expect(outcome.totalMarks).toBe(0);
    expect(outcome.results.every((r) => r.feedback === MANUAL_REVIEW_FEEDBACK)).toBe(true);
    expect(outcome.reviewReasons[0]).toBe('AI output corrected: the response is not valid JSON');
  });

  it('keeps the first of duplicated answers', () => {
    const reply = goodReply();
    const outcome = buildOutcome(
      { questions: [...reply.questions, { ...reply.questions[0], marksAwarded: 0 }] },
      snapshot,
      options,
    );
    expect(outcome.results[0]?.marksAwarded).toBe(3.5);
  });
});
