import type { GenerateContentResponse } from '@google/genai';
import type { SnapshotQuestion } from '@yoursarthi/contracts';
import { describe, expect, it, vi } from 'vitest';
import {
  applyRubric,
  criteriaProblems,
  effectiveRubric,
  extractValidRubric,
  findRubricIssues,
  mergeRubric,
  rubricTargets,
  type StoredRubricEntry,
} from '../../src/domain/rubric.js';
import { createGeminiProvider } from '../../src/llm/gemini.js';
import { createMockProvider, MOCK_MARKERS, mockCriteria } from '../../src/llm/mock.js';
import {
  buildEvaluationPrompt,
  buildRubricPrompt,
  RUBRIC_SYSTEM_INSTRUCTION,
} from '../../src/llm/prompt.js';
import { TransientError } from '../../src/llm/provider.js';
import { Q1, Q2, Q3, snapshot } from '../helpers/fixtures.js';

const [question1, question2, question3] = snapshot.questions as [
  SnapshotQuestion,
  SnapshotQuestion,
  SnapshotQuestion,
];
const noWait = { latencyMinMs: 0, latencyMaxMs: 0, failureRate: 0, sleep: () => Promise.resolve() };

/** A valid AI rubric for Q2 (6 marks) and Q3 (10 marks). */
const goodRubric = () => ({
  questions: [
    {
      questionId: Q2,
      criteria: [
        { criterion: 'Explains blue-green: two environments, switch all traffic', marks: 3 },
        { criterion: 'Explains canary: gradual traffic shift with monitoring', marks: 3 },
      ],
    },
    {
      questionId: Q3,
      criteria: [
        { criterion: 'Build and unit-test stages', marks: 4 },
        { criterion: 'Image build, scan and push', marks: 3.5 },
        { criterion: 'Automated deployment with rollback', marks: 2.5 },
      ],
    },
  ],
});

describe('criteria rules', () => {
  it('accepts criteria that add up to the maximum on the 0.5 grid', () => {
    expect(
      criteriaProblems(
        [
          { criterion: 'a', marks: 2.5 },
          { criterion: 'b', marks: 1.5 },
        ],
        4,
      ),
    ).toEqual([]);
  });

  it.each([
    [[], 4, 'has no criteria'],
    [[{ criterion: 'a', marks: 3 }], 4, 'add up to 3 marks instead of 4'],
    [[{ criterion: 'a', marks: 1.3 }], 1.3, 'multiple of 0.5'],
    [[{ criterion: ' ', marks: 4 }], 4, 'no description'],
    [
      [
        { criterion: 'a', marks: 5 },
        { criterion: 'b', marks: -1 },
      ],
      4,
      'more than 0 marks',
    ],
    [Array.from({ length: 9 }, () => ({ criterion: 'x', marks: 1 })), 9, 'more than 8 criteria'],
  ])('rejects %j for %d marks (%s)', (criteria, max, problem) => {
    expect(criteriaProblems(criteria, max).join('; ')).toContain(problem);
  });
});

describe('effective rubric', () => {
  const stored: StoredRubricEntry[] = [
    { questionId: Q2, source: 'AI', criteria: [{ criterion: 'Both strategies', marks: 6 }] },
  ];

  it('prefers the batch criteria, then the moderated paper rubric, then none', () => {
    expect(effectiveRubric(snapshot, stored).map((q) => q.source)).toEqual(['PAPER', 'AI', 'NONE']);
  });

  it('applies the batch criteria to the snapshot the grader sees', () => {
    const graded = applyRubric(snapshot, stored);
    expect(graded.questions[1]?.rubric).toEqual(stored[0]?.criteria);
    expect(graded.questions[0]?.rubric).toEqual(question1.rubric);
    expect(buildEvaluationPrompt(graded)).toContain('- Both strategies (6 marks)');
    expect(applyRubric(snapshot, [])).toBe(snapshot);
  });

  it('targets only uncovered questions by default, every question for "all"', () => {
    expect(rubricTargets(snapshot, [], 'missing').map((q) => q.questionId)).toEqual([Q2, Q3]);
    expect(rubricTargets(snapshot, stored, 'missing').map((q) => q.questionId)).toEqual([Q3]);
    expect(rubricTargets(snapshot, stored, 'all')).toHaveLength(3);
  });

  it('merges updates by question, in paper order', () => {
    const merged = mergeRubric(snapshot, stored, [
      { questionId: Q1, source: 'FACULTY', criteria: [{ criterion: 'x', marks: 4 }] },
      { questionId: Q2, source: 'FACULTY', criteria: [{ criterion: 'y', marks: 6 }] },
    ]);
    expect(merged.map((e) => [e.questionId, e.source])).toEqual([
      [Q1, 'FACULTY'],
      [Q2, 'FACULTY'],
    ]);
  });
});

describe('AI rubric validation', () => {
  const targets = [question2, question3];

  it('accepts a complete, consistent rubric', () => {
    expect(findRubricIssues(goodRubric(), targets)).toEqual([]);
    expect(findRubricIssues(JSON.stringify(goodRubric()), targets)).toEqual([]);
    const { entries, unusable } = extractValidRubric(goodRubric(), targets);
    expect(entries.map((e) => [e.questionId, e.source])).toEqual([
      [Q2, 'AI'],
      [Q3, 'AI'],
    ]);
    expect(unusable).toEqual([]);
  });

  it('reports every broken rule, phrased for a repair request', () => {
    const reply = goodRubric();
    reply.questions[0]?.criteria.push({ criterion: 'Extra', marks: 1 }); // 7 instead of 6
    reply.questions.push({ questionId: Q1, criteria: [{ criterion: 'x', marks: 4 }] }); // not asked
    reply.questions.splice(1, 1); // Q3 missing
    const reasons = findRubricIssues(reply, targets).map((i) => i.reason);
    expect(reasons).toEqual(
      expect.arrayContaining([
        'rubric_bad_criteria',
        'rubric_unknown_question',
        'rubric_missing_question',
      ]),
    );
    expect(findRubricIssues('not json', targets)[0]?.reason).toBe('rubric_not_json');
    expect(findRubricIssues({ questions: 'x' }, targets)[0]?.reason).toBe('rubric_schema');
  });

  it('keeps the usable questions and names the rest', () => {
    const reply = goodRubric();
    if (reply.questions[1]) reply.questions[1].criteria = [{ criterion: 'Too little', marks: 2 }];
    const { entries, unusable } = extractValidRubric(reply, targets);
    expect(entries.map((e) => e.questionId)).toEqual([Q2]);
    expect(unusable.map((q) => q.position)).toEqual([3]);
  });
});

describe('rubric prompt', () => {
  it('gives the model each question with marks, levels, model answer and any existing rubric', () => {
    const prompt = buildRubricPrompt(snapshot, snapshot.questions);
    expect(prompt).toContain(`questionId: ${Q2}`);
    expect(prompt).toContain('maxMarks: 6');
    expect(prompt).toContain('bloomLevel: L4, difficulty: MEDIUM, course outcome: CO2');
    expect(prompt).toContain('Blue-green switches all traffic at once');
    expect(prompt).toContain('- Correct definition (4 marks)');
    expect(prompt).toContain('Instructions to candidates: Answer all questions.');
    expect(RUBRIC_SYSTEM_INSTRUCTION).toMatch(/add up exactly to the question's maxMarks/);
  });
});

describe('mock rubric', () => {
  it.each([0.5, 1, 4, 6, 7.5, 10])('splits %d marks into valid criteria', (maxMarks) => {
    for (const q of [question2, question3]) {
      expect(criteriaProblems(mockCriteria({ ...q, maxMarks }), maxMarks)).toEqual([]);
    }
  });

  it('produces a valid, deterministic rubric for the requested questions', async () => {
    const mock = createMockProvider(noWait);
    const request = { batchId: 'b', snapshot, questions: [question2, question3] };
    const a = await mock.generateRubric(request);
    expect(findRubricIssues(a.raw, request.questions)).toEqual([]);
    expect((await mock.generateRubric(request)).raw).toEqual(a.raw);
  });

  it('honours the failure markers in the paper instructions', async () => {
    const mock = createMockProvider(noWait);
    const marked = (marker: string) => ({
      batchId: 'b',
      snapshot: { ...snapshot, instructions: marker },
      questions: [question2],
    });
    await expect(mock.generateRubric(marked(MOCK_MARKERS.transient))).rejects.toBeInstanceOf(
      TransientError,
    );
    const first = await mock.generateRubric(marked(MOCK_MARKERS.invalid));
    expect(findRubricIssues(first.raw, [question2])[0]?.reason).toBe('rubric_bad_criteria');
    const repaired = await mock.generateRubric(marked(MOCK_MARKERS.invalid), {
      previous: first.raw,
      problems: ['x'],
    });
    expect(findRubricIssues(repaired.raw, [question2])).toEqual([]);
  });
});

describe('gemini rubric', () => {
  it('asks for JSON with the rubric schema, text only, and sends repairs with the problems', async () => {
    const generateContent = vi.fn((_params: unknown) =>
      Promise.resolve({
        text: JSON.stringify(goodRubric()),
        usageMetadata: { promptTokenCount: 500, candidatesTokenCount: 80 },
      } as unknown as GenerateContentResponse),
    );
    const gemini = createGeminiProvider({
      apiKey: 'k',
      model: 'gemini-2.5-flash',
      maxRequestsPerMinute: 100,
      timeoutMs: 5000,
      client: { generateContent },
      rateLimiter: { acquire: () => Promise.resolve() },
    });
    const request = { batchId: 'b', snapshot, questions: [question2, question3] };

    const result = await gemini.generateRubric(request);
    expect(result.raw).toEqual(goodRubric());
    interface Params {
      contents: { parts: { text?: string; inlineData?: unknown }[] }[];
      config: { systemInstruction: string; responseJsonSchema: unknown; temperature: number };
    }
    const first = generateContent.mock.calls[0]?.[0] as Params;
    expect(first.config.systemInstruction).toBe(RUBRIC_SYSTEM_INSTRUCTION);
    expect(first.config.temperature).toBe(0);
    expect(JSON.stringify(first.config.responseJsonSchema)).toContain('criteria');
    expect(first.contents[0]?.parts.some((p) => p.inlineData)).toBe(false);

    await gemini.generateRubric(request, {
      previous: { questions: [] },
      problems: ['question 2 has no rubric'],
    });
    const second = generateContent.mock.calls[1]?.[0] as Params;
    expect(second.contents[0]?.parts.map((p) => p.text).join('\n')).toContain(
      '- question 2 has no rubric',
    );
  });
});
