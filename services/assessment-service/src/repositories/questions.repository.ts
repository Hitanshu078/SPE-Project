import type { BloomLevel, Difficulty, Question, RubricCriterion } from '@yoursarthi/contracts';
import type { Db } from '@yoursarthi/common';
import type { ListQuestionsQuery, QuestionInput } from '../validators/assessment.validators.js';

export interface QuestionRow {
  id: string;
  course_code: string;
  co_code: string;
  text: string;
  max_marks: string;
  bloom_level: BloomLevel;
  difficulty: Difficulty;
  model_answer: string;
  rubric: RubricCriterion[];
  created_by: string;
  created_at: Date;
  updated_at: Date;
}

export const QUESTION_COLUMNS =
  'q.id, q.course_code, q.co_code, q.text, q.max_marks, q.bloom_level, q.difficulty, ' +
  'q.model_answer, q.rubric, q.created_by, q.created_at, q.updated_at';

export function toQuestion(row: QuestionRow): Question {
  return {
    id: row.id,
    courseCode: row.course_code,
    coCode: row.co_code,
    text: row.text,
    maxMarks: Number(row.max_marks),
    bloomLevel: row.bloom_level,
    difficulty: row.difficulty,
    modelAnswer: row.model_answer,
    rubric: row.rubric,
    createdBy: row.created_by,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export async function insertQuestion(
  db: Db,
  input: QuestionInput,
  createdBy: string,
): Promise<Question> {
  const { rows } = await db.query<QuestionRow>(
    `INSERT INTO questions AS q
       (course_code, co_code, text, max_marks, bloom_level, difficulty, model_answer, rubric, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)
     RETURNING ${QUESTION_COLUMNS}`,
    [
      input.courseCode,
      input.coCode,
      input.text,
      input.maxMarks,
      input.bloomLevel,
      input.difficulty,
      input.modelAnswer,
      JSON.stringify(input.rubric),
      createdBy,
    ],
  );
  const [row] = rows;
  if (!row) throw new Error('INSERT ... RETURNING returned no row');
  return toQuestion(row);
}

export async function updateQuestion(
  db: Db,
  id: string,
  input: QuestionInput,
): Promise<Question | null> {
  const { rows } = await db.query<QuestionRow>(
    `UPDATE questions AS q
     SET course_code = $2, co_code = $3, text = $4, max_marks = $5, bloom_level = $6,
         difficulty = $7, model_answer = $8, rubric = $9::jsonb
     WHERE id = $1
     RETURNING ${QUESTION_COLUMNS}`,
    [
      id,
      input.courseCode,
      input.coCode,
      input.text,
      input.maxMarks,
      input.bloomLevel,
      input.difficulty,
      input.modelAnswer,
      JSON.stringify(input.rubric),
    ],
  );
  return rows[0] ? toQuestion(rows[0]) : null;
}

/** `forUpdate` locks the row, so a concurrent paper submission cannot race an edit. */
export async function findQuestion(
  db: Db,
  id: string,
  options: { forUpdate?: boolean } = {},
): Promise<Question | null> {
  const { rows } = await db.query<QuestionRow>(
    `SELECT ${QUESTION_COLUMNS} FROM questions q WHERE q.id = $1${options.forUpdate ? ' FOR UPDATE' : ''}`,
    [id],
  );
  return rows[0] ? toQuestion(rows[0]) : null;
}

export async function findQuestionsByIds(db: Db, ids: string[]): Promise<Question[]> {
  if (ids.length === 0) return [];
  const { rows } = await db.query<QuestionRow>(
    `SELECT ${QUESTION_COLUMNS} FROM questions q WHERE q.id = ANY($1::uuid[])`,
    [ids],
  );
  return rows.map(toQuestion);
}

export async function deleteQuestion(db: Db, id: string): Promise<boolean> {
  const { rowCount } = await db.query('DELETE FROM questions WHERE id = $1', [id]);
  return rowCount === 1;
}

/** Statuses of the papers that use a question (one entry per paper). */
export async function paperStatusesUsingQuestion(db: Db, questionId: string): Promise<string[]> {
  const { rows } = await db.query<{ status: string }>(
    `SELECT p.status FROM paper_questions pq JOIN papers p ON p.id = pq.paper_id
     WHERE pq.question_id = $1`,
    [questionId],
  );
  return rows.map((r) => r.status);
}

/** Escapes LIKE wildcards so a search for "50%" matches the text "50%", not "50anything". */
function likePattern(search: string): string {
  return `%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

export async function listQuestions(
  db: Db,
  query: ListQuestionsQuery & { callerId: string },
): Promise<{ questions: Question[]; total: number }> {
  const params = [
    query.courseCode ?? null,
    query.coCode ?? null,
    query.bloomLevel ?? null,
    query.difficulty ?? null,
    query.search ? likePattern(query.search) : null,
    query.mine === true ? query.callerId : null,
  ];
  const where = `WHERE ($1::text IS NULL OR q.course_code = $1)
      AND ($2::text IS NULL OR q.co_code = $2)
      AND ($3::text IS NULL OR q.bloom_level = $3)
      AND ($4::text IS NULL OR q.difficulty = $4)
      AND ($5::text IS NULL OR q.text ILIKE $5)
      AND ($6::uuid IS NULL OR q.created_by = $6)`;

  const { rows } = await db.query<QuestionRow & { total: number }>(
    `SELECT ${QUESTION_COLUMNS}, count(*) OVER ()::int AS total
     FROM questions q ${where}
     ORDER BY q.created_at DESC, q.id DESC
     LIMIT $7 OFFSET $8`,
    [...params, query.pageSize, (query.page - 1) * query.pageSize],
  );
  if (rows.length > 0) return { questions: rows.map(toQuestion), total: rows[0]?.total ?? 0 };

  // Past the last page the window count is unavailable; count separately so `total` stays right.
  const { rows: countRows } = await db.query<{ total: number }>(
    `SELECT count(*)::int AS total FROM questions q ${where}`,
    params,
  );
  return { questions: [], total: countRows[0]?.total ?? 0 };
}
