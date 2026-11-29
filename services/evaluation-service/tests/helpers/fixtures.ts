import type { PaperSnapshot } from '@yoursarthi/contracts';

export const Q1 = '11111111-1111-4111-8111-111111111111';
export const Q2 = '22222222-2222-4222-8222-222222222222';
export const Q3 = '33333333-3333-4333-8333-333333333333';
export const PAPER_ID = '99999999-9999-4999-8999-999999999999';

/** A small approved paper: 3 questions, 4 + 6 + 10 = 20 marks. */
export const snapshot: PaperSnapshot = {
  paperId: PAPER_ID,
  title: 'DevOps mid-term',
  courseCode: 'CS816',
  instructions: 'Answer all questions.',
  totalMarks: 20,
  approvedAt: '2026-11-20T10:00:00.000Z',
  approvedBy: '88888888-8888-4888-8888-888888888888',
  questions: [
    {
      questionId: Q1,
      position: 1,
      text: 'What is a readiness probe?',
      maxMarks: 4,
      coCode: 'CO1',
      bloomLevel: 'L1',
      difficulty: 'EASY',
      modelAnswer: 'A check that decides whether a pod receives traffic.',
      rubric: [{ criterion: 'Correct definition', marks: 4 }],
    },
    {
      questionId: Q2,
      position: 2,
      text: 'Compare blue-green and canary deployments.',
      maxMarks: 6,
      coCode: 'CO2',
      bloomLevel: 'L4',
      difficulty: 'MEDIUM',
      modelAnswer: 'Blue-green switches all traffic at once; canary shifts it gradually.',
      rubric: [],
    },
    {
      questionId: Q3,
      position: 3,
      text: 'Design a CI/CD pipeline for a microservice.',
      maxMarks: 10,
      coCode: 'CO3',
      bloomLevel: 'L6',
      difficulty: 'HARD',
      modelAnswer: '',
      rubric: [],
    },
  ],
};

/** A well-formed model reply for `snapshot`. */
export function goodReply(overrides: Partial<Record<string, unknown>>[] = []) {
  const base = [
    {
      questionId: Q1,
      marksAwarded: 3.5,
      feedback: 'Good definition.',
      confidence: 0.9,
      illegible: false,
    },
    {
      questionId: Q2,
      marksAwarded: 4,
      feedback: 'Missing rollback discussion.',
      confidence: 0.8,
      illegible: false,
    },
    {
      questionId: Q3,
      marksAwarded: 7,
      feedback: 'Solid pipeline; no security scan.',
      confidence: 0.75,
      illegible: false,
    },
  ];
  return { questions: base.map((q, i) => ({ ...q, ...overrides[i] })) };
}

/** Minimal valid file bodies (magic bytes + a marker the mock provider can react to). */
export const pdf = (body = 'answers') => Buffer.from(`%PDF-1.7\n${body}\n%%EOF`, 'latin1');
export const png = () => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
