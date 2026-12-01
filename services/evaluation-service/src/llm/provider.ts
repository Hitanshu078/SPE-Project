import type { PaperSnapshot, SnapshotQuestion } from '@yoursarthi/contracts';

export interface SheetFile {
  data: Buffer;
  mimeType: string;
}

export interface EvaluationRequest {
  sheetId: string;
  snapshot: PaperSnapshot;
  file: SheetFile;
}

/** Write grading criteria for `questions` (a subset of the paper's) of one batch. */
export interface RubricRequest {
  batchId: string;
  snapshot: PaperSnapshot;
  questions: SnapshotQuestion[];
}

/** A second try after invalid output: what the model said, and what was wrong with it. */
export interface RepairContext {
  previous: unknown;
  problems: string[];
}

export interface LlmUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface LlmResponse {
  /** The model's output: parsed JSON, or the raw text if it was not JSON. Validated by the caller. */
  raw: unknown;
  usage: LlmUsage;
}

/**
 * One interface, two implementations chosen by LLM_PROVIDER: `gemini` (real multimodal grading)
 * and `mock` (deterministic, latency-faithful, no quota). Both run through the same worker code,
 * so the autoscaling demo exercises exactly the production path.
 */
export interface LlmProvider {
  readonly name: 'gemini' | 'mock';
  readonly model: string;
  evaluate(request: EvaluationRequest): Promise<LlmResponse>;
  /** Asks again, telling the model what was wrong with its previous output. */
  repair(request: EvaluationRequest, previous: unknown, problems: string[]): Promise<LlmResponse>;
  /** Writes a mark-by-mark rubric for each requested question (text only, no file). */
  generateRubric(request: RubricRequest, repair?: RepairContext): Promise<LlmResponse>;
}

/**
 * Worth retrying later: rate limits (429), provider outages (5xx), timeouts, network errors,
 * object-storage hiccups. The job goes to the retry queue, then the DLQ after max attempts.
 */
export class TransientError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'TransientError';
  }
}

/** Retrying will not help: unreadable or unsupported file, request refused by the model. */
export class PermanentError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'PermanentError';
  }
}
