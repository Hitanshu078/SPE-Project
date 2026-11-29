import type {
  ModerationAction,
  ModerationEvent,
  PaperQuestion,
  PaperSnapshot,
  PaperStatus,
  PaperSummary,
} from '@yoursarthi/contracts';
import type { Db } from '@yoursarthi/common';
import type { CreatePaperInput, UpdatePaperInput } from '../validators/assessment.validators.js';
import { QUESTION_COLUMNS, toQuestion, type QuestionRow } from './questions.repository.js';

interface PaperRow {
  id: string;
  title: string;
  course_code: string;
  instructions: string;
  duration_minutes: number | null;
  status: PaperStatus;
  created_by: string;
  created_at: Date;
  updated_at: Date;
  submitted_at: Date | null;
  decided_at: Date | null;
  decided_by: string | null;
  question_count: number;
  total_marks: string;
}

/**
 * Paper columns plus question count and total marks. For an approved paper both come from the
 * frozen snapshot, so they never drift if a question is edited later.
 */
const PAPER_SELECT = `
  SELECT p.id, p.title, p.course_code, p.instructions, p.duration_minutes, p.status,
         p.created_by, p.created_at, p.updated_at, p.submitted_at, p.decided_at, p.decided_by,
         CASE WHEN p.snapshot IS NOT NULL THEN jsonb_array_length(p.snapshot->'questions')
              ELSE (SELECT count(*) FROM paper_questions pq WHERE pq.paper_id = p.id) END::int
           AS question_count,
         CASE WHEN p.snapshot IS NOT NULL THEN (p.snapshot->>'totalMarks')::numeric
              ELSE COALESCE((SELECT sum(q.max_marks) FROM paper_questions pq
                             JOIN questions q ON q.id = pq.question_id
                             WHERE pq.paper_id = p.id), 0) END
           AS total_marks
  FROM papers p`;

const iso = (d: Date | null) => (d ? d.toISOString() : null);

function toPaperSummary(row: PaperRow): PaperSummary {
  return {
    id: row.id,
    title: row.title,
    courseCode: row.course_code,
    instructions: row.instructions,
    durationMinutes: row.duration_minutes,
    status: row.status,
    questionCount: row.question_count,
    totalMarks: Number(row.total_marks),
    createdBy: row.created_by,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    submittedAt: iso(row.submitted_at),
    decidedAt: iso(row.decided_at),
    decidedBy: row.decided_by,
  };
}

export async function insertPaper(
  db: Db,
  input: CreatePaperInput,
  createdBy: string,
): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO papers (title, course_code, instructions, duration_minutes, created_by)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [input.title, input.courseCode, input.instructions, input.durationMinutes, createdBy],
  );
  const id = rows[0]?.id;
  if (!id) throw new Error('INSERT ... RETURNING returned no row');
  return id;
}

/** `forUpdate` locks the paper row for the rest of the transaction (serialises workflow actions). */
export async function findPaper(
  db: Db,
  id: string,
  options: { forUpdate?: boolean } = {},
): Promise<PaperSummary | null> {
  const { rows } = await db.query<PaperRow>(
    `${PAPER_SELECT} WHERE p.id = $1${options.forUpdate ? ' FOR UPDATE OF p' : ''}`,
    [id],
  );
  return rows[0] ? toPaperSummary(rows[0]) : null;
}

export async function updatePaperFields(
  db: Db,
  id: string,
  input: UpdatePaperInput,
): Promise<void> {
  // COALESCE keeps fields that were not sent; duration uses a flag because null is a valid value.
  await db.query(
    `UPDATE papers SET
       title = COALESCE($2, title),
       instructions = COALESCE($3, instructions),
       duration_minutes = CASE WHEN $4::boolean THEN $5::int ELSE duration_minutes END
     WHERE id = $1`,
    [
      id,
      input.title ?? null,
      input.instructions ?? null,
      input.durationMinutes !== undefined,
      input.durationMinutes ?? null,
    ],
  );
}

export async function deletePaper(db: Db, id: string): Promise<void> {
  await db.query('DELETE FROM papers WHERE id = $1', [id]);
}

/** Replaces the paper's questions with `questionIds`, in that order (positions 1..n). */
export async function replacePaperQuestions(
  db: Db,
  paperId: string,
  questionIds: string[],
): Promise<void> {
  await db.query('DELETE FROM paper_questions WHERE paper_id = $1', [paperId]);
  if (questionIds.length === 0) return;
  await db.query(
    `INSERT INTO paper_questions (paper_id, question_id, position)
     SELECT $1::uuid, id, ord::int FROM unnest($2::uuid[]) WITH ORDINALITY AS t(id, ord)`,
    [paperId, questionIds],
  );
  // Touch the paper so updated_at reflects the change.
  await db.query('UPDATE papers SET updated_at = now() WHERE id = $1', [paperId]);
}

/**
 * The live (not snapshotted) questions of a paper, in order. `lock` takes a share lock on the
 * question rows, so a concurrent edit of one of them waits until this transaction ends.
 */
export async function findPaperQuestions(
  db: Db,
  paperId: string,
  options: { lock?: boolean } = {},
): Promise<PaperQuestion[]> {
  const { rows } = await db.query<QuestionRow & { position: number }>(
    `SELECT ${QUESTION_COLUMNS}, pq.position
     FROM paper_questions pq JOIN questions q ON q.id = pq.question_id
     WHERE pq.paper_id = $1
     ORDER BY pq.position${options.lock ? ' FOR SHARE OF q' : ''}`,
    [paperId],
  );
  return rows.map((row) => {
    const q = toQuestion(row);
    return {
      questionId: q.id,
      position: row.position,
      text: q.text,
      maxMarks: q.maxMarks,
      coCode: q.coCode,
      bloomLevel: q.bloomLevel,
      difficulty: q.difficulty,
      modelAnswer: q.modelAnswer,
      rubric: q.rubric,
    };
  });
}

export async function findSnapshot(db: Db, paperId: string): Promise<PaperSnapshot | null> {
  const { rows } = await db.query<{ snapshot: PaperSnapshot | null }>(
    'SELECT snapshot FROM papers WHERE id = $1',
    [paperId],
  );
  return rows[0]?.snapshot ?? null;
}

export interface StatusChange {
  paperId: string;
  from: PaperStatus;
  to: PaperStatus;
  actorId: string;
  /** Moderator decisions set decided_at/by; a submission sets submitted_at. */
  kind: 'submission' | 'decision';
  snapshot?: PaperSnapshot;
}

/**
 * Moves the paper from `from` to `to`. The WHERE clause re-checks the current status, so if two
 * requests race, exactly one wins and the other sees `false`.
 */
export async function changeStatus(db: Db, change: StatusChange): Promise<boolean> {
  const { rowCount } = await db.query(
    `UPDATE papers SET
       status = $3,
       snapshot = $4::jsonb,
       submitted_at = CASE WHEN $5 = 'submission' THEN now() ELSE submitted_at END,
       decided_at   = CASE WHEN $5 = 'decision' THEN now() ELSE NULL END,
       decided_by   = CASE WHEN $5 = 'decision' THEN $6::uuid ELSE NULL END
     WHERE id = $1 AND status = $2`,
    [
      change.paperId,
      change.from,
      change.to,
      change.snapshot ? JSON.stringify(change.snapshot) : null,
      change.kind,
      change.actorId,
    ],
  );
  return rowCount === 1;
}

export async function insertModerationEvent(
  db: Db,
  event: {
    paperId: string;
    action: ModerationAction;
    from: PaperStatus | null;
    to: PaperStatus;
    actorId: string;
    comment: string | null;
  },
): Promise<void> {
  await db.query(
    `INSERT INTO moderation_events (paper_id, action, from_status, to_status, actor_id, comment)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [event.paperId, event.action, event.from, event.to, event.actorId, event.comment],
  );
}

export async function findModerationEvents(db: Db, paperId: string): Promise<ModerationEvent[]> {
  const { rows } = await db.query<{
    id: string;
    action: ModerationAction;
    from_status: PaperStatus | null;
    to_status: PaperStatus;
    actor_id: string;
    comment: string | null;
    created_at: Date;
  }>(
    `SELECT id, action, from_status, to_status, actor_id, comment, created_at
     FROM moderation_events WHERE paper_id = $1 ORDER BY created_at, id`,
    [paperId],
  );
  return rows.map((r) => ({
    id: r.id,
    action: r.action,
    fromStatus: r.from_status,
    toStatus: r.to_status,
    actorId: r.actor_id,
    comment: r.comment,
    createdAt: r.created_at.toISOString(),
  }));
}

export interface ListPapersFilter {
  page: number;
  pageSize: number;
  status?: PaperStatus | undefined;
  courseCode?: string | undefined;
  createdBy?: string | undefined;
  /** Exclude papers by this user (the moderation inbox never shows your own papers). */
  notCreatedBy?: string | undefined;
}

export async function listPapers(
  db: Db,
  filter: ListPapersFilter,
): Promise<{ papers: PaperSummary[]; total: number }> {
  const params = [
    filter.status ?? null,
    filter.courseCode ?? null,
    filter.createdBy ?? null,
    filter.notCreatedBy ?? null,
  ];
  const where = `WHERE ($1::text IS NULL OR p.status = $1)
      AND ($2::text IS NULL OR p.course_code = $2)
      AND ($3::uuid IS NULL OR p.created_by = $3)
      AND ($4::uuid IS NULL OR p.created_by <> $4)`;

  const [{ rows }, { rows: countRows }] = await Promise.all([
    db.query<PaperRow>(
      `${PAPER_SELECT} ${where} ORDER BY p.updated_at DESC, p.id DESC LIMIT $5 OFFSET $6`,
      [...params, filter.pageSize, (filter.page - 1) * filter.pageSize],
    ),
    db.query<{ total: number }>(`SELECT count(*)::int AS total FROM papers p ${where}`, params),
  ]);
  return { papers: rows.map(toPaperSummary), total: countRows[0]?.total ?? 0 };
}
