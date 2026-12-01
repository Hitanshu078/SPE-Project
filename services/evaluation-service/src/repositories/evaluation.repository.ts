import {
  SheetStatus,
  type RubricStatus,
  type Batch,
  type BatchStatus,
  type PaperSnapshot,
  type ReviewEvent,
  type ResultSource,
  type Sheet,
  type SheetCounts,
  type SheetQuestionResult,
} from '@yoursarthi/contracts';
import { toNumber, type Db } from '@yoursarthi/common';
import type { ResultDraft } from '../domain/ai-output.js';
import { applyRubric, type StoredRubricEntry } from '../domain/rubric.js';

const iso = (d: Date | null) => (d ? d.toISOString() : null);

// ── Batches ──────────────────────────────────────────────────────────────────

interface BatchRow {
  id: string;
  paper_id: string;
  title: string;
  course_code: string;
  total_marks: string;
  question_count: number;
  status: BatchStatus;
  rubric_status: RubricStatus;
  rubric_error: string | null;
  created_by: string;
  created_at: Date;
  updated_at: Date;
}

const BATCH_COLUMNS =
  'b.id, b.paper_id, b.title, b.course_code, b.total_marks, b.question_count, b.status, ' +
  'b.rubric_status, b.rubric_error, b.created_by, b.created_at, b.updated_at';

export function emptyCounts(): SheetCounts {
  const counts = { total: 0 } as SheetCounts;
  for (const status of Object.values(SheetStatus)) counts[status] = 0;
  return counts;
}

async function countsFor(db: Db, batchIds: string[]): Promise<Map<string, SheetCounts>> {
  const map = new Map(batchIds.map((id) => [id, emptyCounts()]));
  if (batchIds.length === 0) return map;
  const { rows } = await db.query<{ batch_id: string; status: SheetStatus; n: number }>(
    `SELECT batch_id, status, count(*)::int AS n FROM sheets
     WHERE batch_id = ANY($1::uuid[]) GROUP BY batch_id, status`,
    [batchIds],
  );
  for (const row of rows) {
    const counts = map.get(row.batch_id);
    if (!counts) continue;
    counts[row.status] = row.n;
    counts.total += row.n;
  }
  return map;
}

function toBatch(row: BatchRow, counts: SheetCounts): Batch {
  return {
    id: row.id,
    paperId: row.paper_id,
    title: row.title,
    courseCode: row.course_code,
    totalMarks: Number(row.total_marks),
    questionCount: row.question_count,
    status: row.status,
    rubricStatus: row.rubric_status,
    rubricError: row.rubric_error,
    createdBy: row.created_by,
    counts,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

/**
 * Inserts a batch. With a `rubricJobId` its rubric starts GENERATING (the caller enqueues the
 * job in the same transaction); without one it is READY at once (paper rubric or model answer).
 */
export async function insertBatch(
  db: Db,
  input: { title: string; snapshot: PaperSnapshot; createdBy: string; rubricJobId: string | null },
): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO batches (paper_id, title, course_code, paper_snapshot, total_marks, question_count,
                          created_by, rubric_status, rubric_job_id)
     VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7,
             CASE WHEN $8::uuid IS NULL THEN 'READY' ELSE 'GENERATING' END, $8::uuid)
     RETURNING id`,
    [
      input.snapshot.paperId,
      input.title,
      input.snapshot.courseCode,
      JSON.stringify(input.snapshot),
      input.snapshot.totalMarks,
      input.snapshot.questions.length,
      input.createdBy,
      input.rubricJobId,
    ],
  );
  const id = rows[0]?.id;
  if (!id) throw new Error('INSERT ... RETURNING returned no row');
  return id;
}

export async function findBatch(
  db: Db,
  id: string,
  options: { forUpdate?: boolean } = {},
): Promise<Batch | null> {
  const { rows } = await db.query<BatchRow>(
    `SELECT ${BATCH_COLUMNS} FROM batches b WHERE b.id = $1${options.forUpdate ? ' FOR UPDATE' : ''}`,
    [id],
  );
  const row = rows[0];
  if (!row) return null;
  return toBatch(row, (await countsFor(db, [id])).get(id) ?? emptyCounts());
}

/**
 * The paper as this batch grades it: the frozen snapshot, with each question carrying its
 * effective rubric (the batch's own criteria, else the moderated paper's).
 */
export async function findBatchSnapshot(db: Db, id: string): Promise<PaperSnapshot | null> {
  const { rows } = await db.query<{ paper_snapshot: PaperSnapshot; rubric: StoredRubricEntry[] }>(
    'SELECT paper_snapshot, rubric FROM batches WHERE id = $1',
    [id],
  );
  const row = rows[0];
  return row ? applyRubric(row.paper_snapshot, row.rubric) : null;
}

// ── Rubric ───────────────────────────────────────────────────────────────────

export interface BatchRubricRecord {
  batchId: string;
  createdBy: string;
  /** The snapshot as approved, WITHOUT the batch's criteria applied. */
  snapshot: PaperSnapshot;
  stored: StoredRubricEntry[];
  status: RubricStatus;
  error: string | null;
  jobId: string | null;
  attempts: number;
  generatedBy: string | null;
  updatedAt: string | null;
  /** True once any sheet has left UPLOADED: grading has started, the rubric is frozen. */
  locked: boolean;
}

interface RubricRow {
  id: string;
  created_by: string;
  paper_snapshot: PaperSnapshot;
  rubric: StoredRubricEntry[];
  rubric_status: RubricStatus;
  rubric_error: string | null;
  rubric_job_id: string | null;
  rubric_attempts: number;
  rubric_generated_by: string | null;
  rubric_updated_at: Date | null;
  locked?: boolean;
}

const RUBRIC_COLUMNS =
  'b.id, b.created_by, b.paper_snapshot, b.rubric, b.rubric_status, b.rubric_error, ' +
  'b.rubric_job_id, b.rubric_attempts, b.rubric_generated_by, b.rubric_updated_at';

function toRubricRecord(row: RubricRow): BatchRubricRecord {
  return {
    batchId: row.id,
    createdBy: row.created_by,
    snapshot: row.paper_snapshot,
    stored: row.rubric,
    status: row.rubric_status,
    error: row.rubric_error,
    jobId: row.rubric_job_id,
    attempts: row.rubric_attempts,
    generatedBy: row.rubric_generated_by,
    updatedAt: iso(row.rubric_updated_at),
    locked: row.locked === true,
  };
}

export async function findBatchRubric(
  db: Db,
  id: string,
  options: { forUpdate?: boolean } = {},
): Promise<BatchRubricRecord | null> {
  const { rows } = await db.query<RubricRow>(
    `SELECT ${RUBRIC_COLUMNS},
            EXISTS (SELECT 1 FROM sheets s WHERE s.batch_id = b.id AND s.status <> 'UPLOADED') AS locked
     FROM batches b WHERE b.id = $1${options.forUpdate ? ' FOR UPDATE OF b' : ''}`,
    [id],
  );
  return rows[0] ? toRubricRecord(rows[0]) : null;
}

/** (Re)starts generation: a new job id supersedes any request still in flight. */
export async function requestRubricGeneration(
  db: Db,
  batchId: string,
  jobId: string,
): Promise<void> {
  await db.query(
    `UPDATE batches SET rubric_status = 'GENERATING', rubric_job_id = $2, rubric_attempts = 0,
       rubric_error = NULL
     WHERE id = $1`,
    [batchId, jobId],
  );
}

/** Faculty's edit: stored as is, READY, and any generation in flight is superseded. */
export async function saveFacultyRubric(
  db: Db,
  batchId: string,
  rubric: StoredRubricEntry[],
): Promise<void> {
  await db.query(
    `UPDATE batches SET rubric = $2::jsonb, rubric_status = 'READY', rubric_error = NULL,
       rubric_job_id = NULL, rubric_updated_at = now()
     WHERE id = $1`,
    [batchId, JSON.stringify(rubric)],
  );
}

/**
 * Worker: claims a rubric job, counting the attempt. Returns null unless the batch is still
 * GENERATING for exactly this job (duplicate delivery, superseded or cancelled request).
 */
export async function claimRubricJob(
  db: Db,
  batchId: string,
  jobId: string,
): Promise<BatchRubricRecord | null> {
  const { rows } = await db.query<RubricRow>(
    `UPDATE batches AS b SET rubric_attempts = rubric_attempts + 1
     WHERE b.id = $1 AND b.rubric_status = 'GENERATING' AND b.rubric_job_id = $2
     RETURNING ${RUBRIC_COLUMNS}`,
    [batchId, jobId],
  );
  return rows[0] ? toRubricRecord(rows[0]) : null;
}

/** Worker: stores a generated rubric, only if this job is still the one in force. */
export async function saveGeneratedRubric(
  db: Db,
  input: {
    batchId: string;
    jobId: string;
    rubric: StoredRubricEntry[];
    note: string | null;
    generatedBy: string;
  },
): Promise<boolean> {
  const { rowCount } = await db.query(
    `UPDATE batches SET rubric = $3::jsonb, rubric_status = 'READY', rubric_error = $4,
       rubric_job_id = NULL, rubric_generated_by = $5, rubric_updated_at = now()
     WHERE id = $1 AND rubric_status = 'GENERATING' AND rubric_job_id = $2`,
    [input.batchId, input.jobId, JSON.stringify(input.rubric), input.note, input.generatedBy],
  );
  return rowCount === 1;
}

/** Worker: records a failed attempt; FAILED ends generation, GENERATING waits for a retry. */
export async function releaseRubricJob(
  db: Db,
  input: { batchId: string; jobId: string; status: 'GENERATING' | 'FAILED'; error: string },
): Promise<void> {
  await db.query(
    `UPDATE batches SET rubric_status = $3::text, rubric_error = $4,
       rubric_job_id = CASE WHEN $3::text = 'FAILED' THEN NULL ELSE rubric_job_id END
     WHERE id = $1 AND rubric_status = 'GENERATING' AND rubric_job_id = $2`,
    [input.batchId, input.jobId, input.status, input.error.slice(0, 1000)],
  );
}

export async function listBatches(
  db: Db,
  filter: { createdBy?: string | undefined; page: number; pageSize: number },
): Promise<{ batches: Batch[]; total: number }> {
  const owner = filter.createdBy ?? null;
  const [{ rows }, { rows: countRows }] = await Promise.all([
    db.query<BatchRow>(
      `SELECT ${BATCH_COLUMNS} FROM batches b WHERE ($1::uuid IS NULL OR b.created_by = $1)
       ORDER BY b.created_at DESC, b.id DESC LIMIT $2 OFFSET $3`,
      [owner, filter.pageSize, (filter.page - 1) * filter.pageSize],
    ),
    db.query<{ total: number }>(
      'SELECT count(*)::int AS total FROM batches b WHERE ($1::uuid IS NULL OR b.created_by = $1)',
      [owner],
    ),
  ]);
  const counts = await countsFor(
    db,
    rows.map((r) => r.id),
  );
  return {
    batches: rows.map((r) => toBatch(r, counts.get(r.id) ?? emptyCounts())),
    total: countRows[0]?.total ?? 0,
  };
}

export async function setBatchStatus(db: Db, id: string, status: BatchStatus): Promise<void> {
  await db.query('UPDATE batches SET status = $2 WHERE id = $1 AND status <> $2', [id, status]);
}

/** Closes the batch if it has sheets and every one of them is APPROVED or REJECTED. */
export async function closeBatchIfFinished(db: Db, id: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `UPDATE batches b SET status = 'CLOSED'
     WHERE b.id = $1 AND b.status = 'OPEN'
       AND EXISTS (SELECT 1 FROM sheets s WHERE s.batch_id = b.id)
       AND NOT EXISTS (SELECT 1 FROM sheets s WHERE s.batch_id = b.id
                       AND s.status NOT IN ('APPROVED', 'REJECTED'))`,
    [id],
  );
  return rowCount === 1;
}

// ── Sheets ───────────────────────────────────────────────────────────────────

interface SheetRow {
  id: string;
  batch_id: string;
  roll_no: string;
  original_filename: string;
  object_key: string;
  mime_type: string;
  size_bytes: number;
  status: SheetStatus;
  attempts: number;
  last_error: string | null;
  total_marks: string | null;
  max_marks: string;
  min_confidence: string | null;
  evaluated_by: string | null;
  evaluated_at: Date | null;
  reviewed_at: Date | null;
  reviewed_by: string | null;
  created_at: Date;
  updated_at: Date;
}

const SHEET_COLUMNS =
  's.id, s.batch_id, s.roll_no, s.original_filename, s.object_key, s.mime_type, s.size_bytes, ' +
  's.status, s.attempts, s.last_error, s.total_marks, s.max_marks, s.min_confidence, ' +
  's.evaluated_by, s.evaluated_at, s.reviewed_at, s.reviewed_by, s.created_at, s.updated_at';

/** A sheet as stored, including the internal object key (never sent to clients). */
export interface SheetRecord extends Sheet {
  objectKey: string;
}

function toSheet(row: SheetRow): SheetRecord {
  return {
    id: row.id,
    batchId: row.batch_id,
    rollNo: row.roll_no,
    originalFilename: row.original_filename,
    objectKey: row.object_key,
    mimeType: row.mime_type,
    sizeBytes: row.size_bytes,
    status: row.status,
    attempts: row.attempts,
    lastError: row.last_error,
    totalMarks: toNumber(row.total_marks),
    maxMarks: Number(row.max_marks),
    minConfidence: toNumber(row.min_confidence),
    evaluatedBy: row.evaluated_by,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    evaluatedAt: iso(row.evaluated_at),
    reviewedAt: iso(row.reviewed_at),
    reviewedBy: row.reviewed_by,
  };
}

/** Strips the storage key: clients download through GET /sheets/:id/file instead. */
export function toPublicSheet(sheet: SheetRecord): Sheet {
  const { objectKey: _objectKey, ...rest } = sheet;
  return rest;
}

export async function insertSheet(
  db: Db,
  sheet: {
    id: string;
    batchId: string;
    rollNo: string;
    originalFilename: string;
    objectKey: string;
    mimeType: string;
    sizeBytes: number;
    maxMarks: number;
  },
): Promise<SheetRecord> {
  const { rows } = await db.query<SheetRow>(
    `INSERT INTO sheets AS s (id, batch_id, roll_no, original_filename, object_key, mime_type, size_bytes, max_marks)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${SHEET_COLUMNS}`,
    [
      sheet.id,
      sheet.batchId,
      sheet.rollNo,
      sheet.originalFilename,
      sheet.objectKey,
      sheet.mimeType,
      sheet.sizeBytes,
      sheet.maxMarks,
    ],
  );
  const row = rows[0];
  if (!row) throw new Error('INSERT ... RETURNING returned no row');
  return toSheet(row);
}

export async function existingRollNos(
  db: Db,
  batchId: string,
  rollNos: string[],
): Promise<Set<string>> {
  if (rollNos.length === 0) return new Set();
  const { rows } = await db.query<{ roll_no: string }>(
    'SELECT roll_no FROM sheets WHERE batch_id = $1 AND roll_no = ANY($2::text[])',
    [batchId, rollNos],
  );
  return new Set(rows.map((r) => r.roll_no));
}

/** The sheet together with its batch's owner, for access checks. */
export async function findSheet(
  db: Db,
  id: string,
  options: { forUpdate?: boolean } = {},
): Promise<(SheetRecord & { batchOwner: string; batchStatus: BatchStatus }) | null> {
  const { rows } = await db.query<SheetRow & { batch_owner: string; batch_status: BatchStatus }>(
    `SELECT ${SHEET_COLUMNS}, b.created_by AS batch_owner, b.status AS batch_status
     FROM sheets s JOIN batches b ON b.id = s.batch_id
     WHERE s.id = $1${options.forUpdate ? ' FOR UPDATE OF s' : ''}`,
    [id],
  );
  const row = rows[0];
  return row
    ? { ...toSheet(row), batchOwner: row.batch_owner, batchStatus: row.batch_status }
    : null;
}

export async function listSheets(
  db: Db,
  filter: { batchId: string; status?: SheetStatus | undefined; page: number; pageSize: number },
): Promise<{ sheets: SheetRecord[]; total: number }> {
  const params = [filter.batchId, filter.status ?? null];
  const where = 'WHERE s.batch_id = $1 AND ($2::text IS NULL OR s.status = $2)';
  const [{ rows }, { rows: countRows }] = await Promise.all([
    db.query<SheetRow>(
      `SELECT ${SHEET_COLUMNS} FROM sheets s ${where} ORDER BY s.roll_no LIMIT $3 OFFSET $4`,
      [...params, filter.pageSize, (filter.page - 1) * filter.pageSize],
    ),
    db.query<{ total: number }>(`SELECT count(*)::int AS total FROM sheets s ${where}`, params),
  ]);
  return { sheets: rows.map(toSheet), total: countRows[0]?.total ?? 0 };
}

/**
 * Moves sheets to `to` only if they are currently in one of `from` (optimistic, race-safe:
 * a concurrent change makes the WHERE clause miss). Returns the sheets that moved.
 */
export async function transitionSheets(
  db: Db,
  where: { ids?: string[]; batchId?: string },
  from: SheetStatus[],
  to: SheetStatus,
  extra: { reviewedBy?: string; resetAttempts?: boolean; clearResults?: boolean } = {},
): Promise<SheetRecord[]> {
  const { rows } = await db.query<SheetRow>(
    `UPDATE sheets AS s SET
       status = $3,
       attempts = CASE WHEN $4::boolean THEN 0 ELSE attempts END,
       last_error = CASE WHEN $4::boolean THEN NULL ELSE last_error END,
       reviewed_by = CASE WHEN $5::uuid IS NOT NULL THEN $5::uuid ELSE reviewed_by END,
       reviewed_at = CASE WHEN $5::uuid IS NOT NULL THEN now() ELSE reviewed_at END,
       total_marks = CASE WHEN $6::boolean THEN NULL ELSE total_marks END,
       min_confidence = CASE WHEN $6::boolean THEN NULL ELSE min_confidence END,
       evaluated_at = CASE WHEN $6::boolean THEN NULL ELSE evaluated_at END,
       evaluated_by = CASE WHEN $6::boolean THEN NULL ELSE evaluated_by END
     WHERE ($1::uuid[] IS NULL OR s.id = ANY($1::uuid[]))
       AND ($2::uuid IS NULL OR s.batch_id = $2)
       AND s.status = ANY($7::text[])
     RETURNING ${SHEET_COLUMNS}`,
    [
      where.ids ?? null,
      where.batchId ?? null,
      to,
      extra.resetAttempts === true,
      extra.reviewedBy ?? null,
      extra.clearResults === true,
      from,
    ],
  );
  if (extra.clearResults === true && rows.length > 0) {
    await db.query('DELETE FROM sheet_results WHERE sheet_id = ANY($1::uuid[])', [
      rows.map((r) => r.id),
    ]);
  }
  return rows.map(toSheet);
}

export async function deleteSheetRow(db: Db, id: string): Promise<void> {
  await db.query('DELETE FROM sheets WHERE id = $1', [id]);
}

// ── Worker writes ────────────────────────────────────────────────────────────

/**
 * Claims a sheet for evaluation: QUEUED → PROCESSING, counting the attempt. A redelivered message
 * (its previous consumer died mid-job) may also reclaim a sheet stuck in PROCESSING. Returns null
 * if the sheet is in any other state (already done, deleted, or being processed by someone else),
 * which makes duplicate deliveries harmless.
 */
export async function claimSheet(
  db: Db,
  sheetId: string,
  redelivered: boolean,
): Promise<SheetRecord | null> {
  const { rows } = await db.query<SheetRow>(
    `UPDATE sheets AS s SET status = 'PROCESSING', attempts = attempts + 1
     WHERE s.id = $1 AND (s.status = 'QUEUED' OR (s.status = 'PROCESSING' AND $2::boolean))
     RETURNING ${SHEET_COLUMNS}`,
    [sheetId, redelivered],
  );
  return rows[0] ? toSheet(rows[0]) : null;
}

export async function currentStatus(db: Db, sheetId: string): Promise<SheetStatus | null> {
  const { rows } = await db.query<{ status: SheetStatus }>(
    'SELECT status FROM sheets WHERE id = $1',
    [sheetId],
  );
  return rows[0]?.status ?? null;
}

/** Stores the AI result (replacing any earlier AI rows) and finishes the sheet. */
export async function saveEvaluation(
  db: Db,
  input: {
    sheetId: string;
    results: ResultDraft[];
    status: 'EVALUATED' | 'NEEDS_REVIEW';
    totalMarks: number;
    minConfidence: number;
    evaluatedBy: string;
    note: string | null;
  },
): Promise<boolean> {
  const { rowCount } = await db.query(
    `UPDATE sheets SET status = $2, total_marks = $3, min_confidence = $4, evaluated_by = $5,
       evaluated_at = now(), last_error = $6
     WHERE id = $1 AND status = 'PROCESSING'`,
    [
      input.sheetId,
      input.status,
      input.totalMarks,
      input.minConfidence,
      input.evaluatedBy,
      input.note,
    ],
  );
  if (rowCount !== 1) return false;

  await db.query(
    `INSERT INTO sheet_results
       (sheet_id, question_id, position, co_code, marks_awarded, max_marks, feedback, confidence, illegible, source, ai_marks)
     SELECT $1::uuid, t.*, 'AI', NULL::numeric FROM unnest($2::uuid[], $3::int[], $4::text[], $5::numeric[], $6::numeric[], $7::text[], $8::numeric[], $9::boolean[])
       AS t(question_id, position, co_code, marks_awarded, max_marks, feedback, confidence, illegible)
     ON CONFLICT (sheet_id, question_id) DO UPDATE SET
       position = EXCLUDED.position, co_code = EXCLUDED.co_code,
       marks_awarded = EXCLUDED.marks_awarded, max_marks = EXCLUDED.max_marks,
       feedback = EXCLUDED.feedback, confidence = EXCLUDED.confidence,
       illegible = EXCLUDED.illegible, source = 'AI', ai_marks = NULL`,
    [
      input.sheetId,
      input.results.map((r) => r.questionId),
      input.results.map((r) => r.position),
      input.results.map((r) => r.coCode),
      input.results.map((r) => r.marksAwarded),
      input.results.map((r) => r.maxMarks),
      input.results.map((r) => r.feedback),
      input.results.map((r) => r.confidence),
      input.results.map((r) => r.illegible),
    ],
  );
  return true;
}

/** PROCESSING → QUEUED (waiting for a delayed retry) or FAILED, recording why. */
export async function releaseSheet(
  db: Db,
  sheetId: string,
  status: 'QUEUED' | 'FAILED',
  error: string,
): Promise<void> {
  await db.query(
    `UPDATE sheets SET status = $2, last_error = $3 WHERE id = $1 AND status = 'PROCESSING'`,
    [sheetId, status, error.slice(0, 1000)],
  );
}

// ── Results and review events ────────────────────────────────────────────────

export async function findResults(db: Db, sheetId: string): Promise<SheetQuestionResult[]> {
  const { rows } = await db.query<{
    question_id: string;
    position: number;
    co_code: string;
    marks_awarded: string;
    max_marks: string;
    feedback: string;
    confidence: string;
    illegible: boolean;
    source: ResultSource;
    ai_marks: string | null;
  }>(
    `SELECT question_id, position, co_code, marks_awarded, max_marks, feedback, confidence,
            illegible, source, ai_marks
     FROM sheet_results WHERE sheet_id = $1 ORDER BY position`,
    [sheetId],
  );
  return rows.map((r) => ({
    questionId: r.question_id,
    position: r.position,
    coCode: r.co_code,
    marksAwarded: Number(r.marks_awarded),
    maxMarks: Number(r.max_marks),
    feedback: r.feedback,
    confidence: Number(r.confidence),
    illegible: r.illegible,
    source: r.source,
    aiMarks: toNumber(r.ai_marks),
  }));
}

/** Faculty override of one question. The first override keeps the AI's original mark. */
export async function overrideResult(
  db: Db,
  input: {
    sheetId: string;
    questionId: string;
    marksAwarded: number;
    feedback?: string | undefined;
  },
): Promise<void> {
  await db.query(
    `UPDATE sheet_results SET
       ai_marks = CASE WHEN source = 'AI' THEN marks_awarded ELSE ai_marks END,
       marks_awarded = $3,
       feedback = COALESCE($4, feedback),
       source = 'FACULTY'
     WHERE sheet_id = $1 AND question_id = $2`,
    [input.sheetId, input.questionId, input.marksAwarded, input.feedback ?? null],
  );
}

/** Recomputes the sheet total from its per-question rows (never trusted from elsewhere). */
export async function recomputeTotal(db: Db, sheetId: string): Promise<void> {
  await db.query(
    `UPDATE sheets SET total_marks =
       (SELECT COALESCE(sum(marks_awarded), 0) FROM sheet_results WHERE sheet_id = $1)
     WHERE id = $1`,
    [sheetId],
  );
}

export async function insertReviewEvent(
  db: Db,
  event: { sheetIds: string[]; action: ReviewEvent['action']; actorId: string; details: unknown },
): Promise<void> {
  if (event.sheetIds.length === 0) return;
  await db.query(
    `INSERT INTO review_events (sheet_id, action, actor_id, details)
     SELECT id, $2::text, $3::uuid, $4::jsonb FROM unnest($1::uuid[]) AS t(id)`,
    [event.sheetIds, event.action, event.actorId, JSON.stringify(event.details ?? {})],
  );
}

export async function findReviewEvents(db: Db, sheetId: string): Promise<ReviewEvent[]> {
  const { rows } = await db.query<{
    id: string;
    action: ReviewEvent['action'];
    actor_id: string;
    details: unknown;
    created_at: Date;
  }>(
    'SELECT id, action, actor_id, details, created_at FROM review_events WHERE sheet_id = $1 ORDER BY created_at, id',
    [sheetId],
  );
  return rows.map((r) => ({
    id: r.id,
    action: r.action,
    actorId: r.actor_id,
    details: r.details,
    createdAt: r.created_at.toISOString(),
  }));
}
