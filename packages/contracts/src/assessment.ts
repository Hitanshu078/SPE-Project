/**
 * Assessment Service contracts: question bank, question papers and moderation.
 * Shared by the Assessment Service, the Evaluation Service (paper snapshots) and the web app.
 */

/** Bloom's revised taxonomy levels, L1 (remember) to L6 (create). */
export const BloomLevel = {
  L1: 'L1',
  L2: 'L2',
  L3: 'L3',
  L4: 'L4',
  L5: 'L5',
  L6: 'L6',
} as const;

export type BloomLevel = (typeof BloomLevel)[keyof typeof BloomLevel];

export const BLOOM_LEVEL_LABELS: Record<BloomLevel, string> = {
  L1: 'L1 · Remember',
  L2: 'L2 · Understand',
  L3: 'L3 · Apply',
  L4: 'L4 · Analyse',
  L5: 'L5 · Evaluate',
  L6: 'L6 · Create',
};

export const Difficulty = {
  EASY: 'EASY',
  MEDIUM: 'MEDIUM',
  HARD: 'HARD',
} as const;

export type Difficulty = (typeof Difficulty)[keyof typeof Difficulty];

/** One marking criterion of a question's rubric. The points of all criteria sum to maxMarks. */
export interface RubricCriterion {
  criterion: string;
  marks: number;
}

export interface Question {
  id: string;
  /** Course the question belongs to, e.g. "CS816". Free-form until the Academic Service exists. */
  courseCode: string;
  /** Course Outcome the question assesses, e.g. "CO2". */
  coCode: string;
  text: string;
  /** Positive, in steps of 0.5. */
  maxMarks: number;
  bloomLevel: BloomLevel;
  difficulty: Difficulty;
  /** Reference answer used by reviewers and by the AI evaluator. */
  modelAnswer: string;
  rubric: RubricCriterion[];
  createdBy: string;
  /** ISO-8601 timestamp. */
  createdAt: string;
  /** ISO-8601 timestamp. */
  updatedAt: string;
}

/**
 * Moderation workflow:
 *
 *   DRAFT ──submit──▶ SUBMITTED ──approve──▶ APPROVED
 *     ▲                  │  │
 *     │      request-changes  └──reject──▶ REJECTED
 *     │                  ▼
 *     └──(edit)── CHANGES_REQUESTED ──submit──▶ SUBMITTED
 *
 * Only DRAFT and CHANGES_REQUESTED papers can be edited. APPROVED papers are frozen into an
 * immutable snapshot, which is what the Evaluation Service grades against.
 */
export const PaperStatus = {
  DRAFT: 'DRAFT',
  SUBMITTED: 'SUBMITTED',
  CHANGES_REQUESTED: 'CHANGES_REQUESTED',
  APPROVED: 'APPROVED',
  REJECTED: 'REJECTED',
} as const;

export type PaperStatus = (typeof PaperStatus)[keyof typeof PaperStatus];

export const ModerationAction = {
  CREATE: 'CREATE',
  SUBMIT: 'SUBMIT',
  APPROVE: 'APPROVE',
  REQUEST_CHANGES: 'REQUEST_CHANGES',
  REJECT: 'REJECT',
} as const;

export type ModerationAction = (typeof ModerationAction)[keyof typeof ModerationAction];

/** One entry of a paper's audit trail. */
export interface ModerationEvent {
  id: string;
  action: ModerationAction;
  fromStatus: PaperStatus | null;
  toStatus: PaperStatus;
  actorId: string;
  comment: string | null;
  /** ISO-8601 timestamp. */
  createdAt: string;
}

/** A paper as listed (no questions). */
export interface PaperSummary {
  id: string;
  title: string;
  courseCode: string;
  instructions: string;
  durationMinutes: number | null;
  status: PaperStatus;
  questionCount: number;
  totalMarks: number;
  createdBy: string;
  /** ISO-8601 timestamps. */
  createdAt: string;
  updatedAt: string;
  submittedAt: string | null;
  decidedAt: string | null;
  decidedBy: string | null;
}

export interface PaperDetail extends PaperSummary {
  /** Live questions while the paper can change; the frozen snapshot once it is APPROVED. */
  questions: PaperQuestion[];
  events: ModerationEvent[];
}

/** A question as it appears in a paper, with its 1-based position. */
export interface PaperQuestion {
  questionId: string;
  position: number;
  text: string;
  maxMarks: number;
  coCode: string;
  bloomLevel: BloomLevel;
  difficulty: Difficulty;
  modelAnswer: string;
  rubric: RubricCriterion[];
}

/** One question of an approved paper, frozen at approval time. */
export type SnapshotQuestion = PaperQuestion;

/**
 * The immutable content of an APPROVED paper. Editing a question later never changes it, so an
 * evaluation batch always grades against exactly what the moderator approved.
 */
export interface PaperSnapshot {
  paperId: string;
  title: string;
  courseCode: string;
  instructions: string;
  totalMarks: number;
  /** ISO-8601 timestamp. */
  approvedAt: string;
  approvedBy: string;
  questions: SnapshotQuestion[];
}
