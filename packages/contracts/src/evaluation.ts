/**
 * Evaluation Service contracts: batches of answer sheets, AI results, queue messages and events.
 */

/**
 * Sheet lifecycle:
 *
 *   UPLOADED ─start─▶ QUEUED ─worker─▶ PROCESSING ─▶ EVALUATED ─approve─▶ APPROVED
 *                       ▲                 │    │                  └─reject─▶ REJECTED
 *                       │ (retry < 3)     │    └─▶ NEEDS_REVIEW ─approve─▶ APPROVED
 *                       └─────────────────┤
 *                                         └─▶ FAILED (3 attempts → DLQ, or unreadable file)
 *
 * FAILED, NEEDS_REVIEW and REJECTED sheets can be retried by faculty (back to QUEUED).
 */
export const SheetStatus = {
  UPLOADED: 'UPLOADED',
  QUEUED: 'QUEUED',
  PROCESSING: 'PROCESSING',
  EVALUATED: 'EVALUATED',
  NEEDS_REVIEW: 'NEEDS_REVIEW',
  FAILED: 'FAILED',
  APPROVED: 'APPROVED',
  REJECTED: 'REJECTED',
} as const;

export type SheetStatus = (typeof SheetStatus)[keyof typeof SheetStatus];

/** OPEN batches accept uploads; CLOSED batches are finished (every sheet approved or rejected). */
export const BatchStatus = {
  OPEN: 'OPEN',
  CLOSED: 'CLOSED',
} as const;

export type BatchStatus = (typeof BatchStatus)[keyof typeof BatchStatus];

/** Sheet counts of a batch, by status. */
export type SheetCounts = Record<SheetStatus, number> & { total: number };

export interface Batch {
  id: string;
  paperId: string;
  title: string;
  courseCode: string;
  totalMarks: number;
  questionCount: number;
  status: BatchStatus;
  createdBy: string;
  counts: SheetCounts;
  /** ISO-8601 timestamps. */
  createdAt: string;
  updatedAt: string;
}

export interface Sheet {
  id: string;
  batchId: string;
  rollNo: string;
  originalFilename: string;
  mimeType: string;
  sizeBytes: number;
  status: SheetStatus;
  attempts: number;
  lastError: string | null;
  /** Sum of per-question marks, recomputed server-side; null until evaluated. */
  totalMarks: number | null;
  maxMarks: number;
  /** Lowest per-question AI confidence (0-1); null until evaluated. */
  minConfidence: number | null;
  /** Provider and model that produced the AI marks, e.g. "gemini:gemini-2.5-flash". */
  evaluatedBy: string | null;
  /** ISO-8601 timestamps. */
  createdAt: string;
  updatedAt: string;
  evaluatedAt: string | null;
  reviewedAt: string | null;
  reviewedBy: string | null;
}

export const ResultSource = {
  AI: 'AI',
  FACULTY: 'FACULTY',
} as const;

export type ResultSource = (typeof ResultSource)[keyof typeof ResultSource];

/** Marks for one question of one sheet. */
export interface SheetQuestionResult {
  questionId: string;
  position: number;
  coCode: string;
  marksAwarded: number;
  maxMarks: number;
  feedback: string;
  /** AI confidence, 0-1. */
  confidence: number;
  illegible: boolean;
  source: ResultSource;
  /** The AI's original mark, kept when faculty override it. */
  aiMarks: number | null;
}

export interface ReviewEvent {
  id: string;
  action: 'OVERRIDE' | 'APPROVE' | 'REJECT' | 'RETRY';
  actorId: string;
  details: unknown;
  /** ISO-8601 timestamp. */
  createdAt: string;
}

export interface SheetDetail extends Sheet {
  results: SheetQuestionResult[];
  events: ReviewEvent[];
}

/** Body of a message on `eval.jobs.q`. Files never travel on the queue, only their keys. */
export interface EvaluationJobMessage {
  jobId: string;
  batchId: string;
  sheetId: string;
  /** 1 for the first try; the worker re-publishes with attempt + 1 after a transient failure. */
  attempt: number;
  objectKey: string;
  mimeType: string;
}

/** Published on the `eval.progress` fanout exchange and pushed to browsers over Socket.io. */
export interface EvaluationProgressEvent {
  batchId: string;
  sheetId: string;
  rollNo: string;
  status: SheetStatus;
  totalMarks: number | null;
  /** ISO-8601 timestamp. */
  at: string;
}

/** Routing key on the `domain.events` topic exchange when faculty approve a sheet's marks. */
export const EVALUATION_RESULT_APPROVED = 'evaluation.result.approved';

/** Payload of `evaluation.result.approved`, consumed by the (future) Results Service. */
export interface EvaluationResultApprovedEvent {
  eventId: string;
  sheetId: string;
  batchId: string;
  paperId: string;
  courseCode: string;
  rollNo: string;
  totalMarks: number;
  maxMarks: number;
  questions: { questionId: string; coCode: string; marksAwarded: number; maxMarks: number }[];
  /** ISO-8601 timestamp. */
  approvedAt: string;
  approvedBy: string;
}
