import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { buildTestApp, createTestPool, resetDatabase } from '../helpers/app.js';
import { testUser, tokenFor, type TestUser } from '../helpers/tokens.js';

const pool = createTestPool();
const app = buildTestApp(pool);
const API = '/api/v1/assessment';

afterAll(async () => {
  await pool.end();
});
beforeEach(async () => {
  await resetDatabase(pool);
});

const code = (res: request.Response) => (res.body as { error?: { code?: string } }).error?.code;

const sampleQuestion = (overrides: Record<string, unknown> = {}) => ({
  courseCode: 'CS816',
  coCode: 'CO1',
  text: 'What does a readiness probe protect against?',
  maxMarks: 4,
  bloomLevel: 'L2',
  difficulty: 'EASY',
  modelAnswer: 'Traffic reaching a pod before its dependencies are reachable.',
  rubric: [
    { criterion: 'Mentions traffic routing', marks: 2 },
    { criterion: 'Mentions dependencies', marks: 2 },
  ],
  ...overrides,
});

async function createQuestion(user: TestUser, overrides: Record<string, unknown> = {}) {
  const res = await request(app)
    .post(`${API}/questions`)
    .set(user.auth)
    .send(sampleQuestion(overrides))
    .expect(201);
  return (res.body as { data: { question: { id: string } } }).data.question;
}

interface PaperBody {
  id: string;
  status: string;
  totalMarks: number;
  questionCount: number;
  questions: { questionId: string; position: number; text: string }[];
  events: { action: string; comment: string | null }[];
}
const paperOf = (res: request.Response) => (res.body as { data: { paper: PaperBody } }).data.paper;

async function createPaper(user: TestUser, questionIds: string[] = []) {
  const res = await request(app)
    .post(`${API}/papers`)
    .set(user.auth)
    .send({ title: 'DevOps mid-term', courseCode: 'CS816' })
    .expect(201);
  const paper = paperOf(res);
  if (questionIds.length > 0) {
    await request(app)
      .put(`${API}/papers/${paper.id}/questions`)
      .set(user.auth)
      .send({ questionIds })
      .expect(200);
  }
  return paper;
}

describe('access control', () => {
  it('requires a token', async () => {
    expect(code(await request(app).get(`${API}/questions`).expect(401))).toBe('UNAUTHENTICATED');
  });

  it('is closed to students (questions contain model answers)', async () => {
    const student = await testUser('STUDENT');
    expect(code(await request(app).get(`${API}/questions`).set(student.auth).expect(403))).toBe(
      'FORBIDDEN',
    );
    await request(app).get(`${API}/papers`).set(student.auth).expect(403);
  });

  it('rejects expired tokens with TOKEN_EXPIRED', async () => {
    const faculty = await testUser('FACULTY');
    const expired = await tokenFor({ id: faculty.id, role: 'FACULTY' }, '-1h');
    const res = await request(app)
      .get(`${API}/questions`)
      .set({ Authorization: `Bearer ${expired}` })
      .expect(401);
    expect(code(res)).toBe('TOKEN_EXPIRED');
  });

  it('answers 404 for malformed ids instead of a database error', async () => {
    const faculty = await testUser('FACULTY');
    await request(app).get(`${API}/questions/not-a-uuid`).set(faculty.auth).expect(404);
    await request(app).get(`${API}/papers/123`).set(faculty.auth).expect(404);
  });
});

describe('question bank', () => {
  it('creates, reads, updates and deletes a question', async () => {
    const faculty = await testUser('FACULTY');
    const created = await createQuestion(faculty);

    const read = await request(app)
      .get(`${API}/questions/${created.id}`)
      .set(faculty.auth)
      .expect(200);
    expect(read.body).toMatchObject({
      data: { question: { courseCode: 'CS816', maxMarks: 4, createdBy: faculty.id } },
    });

    const updated = await request(app)
      .put(`${API}/questions/${created.id}`)
      .set(faculty.auth)
      .send(sampleQuestion({ maxMarks: 2, rubric: [] }))
      .expect(200);
    expect(updated.body).toMatchObject({ data: { question: { maxMarks: 2, rubric: [] } } });

    await request(app).delete(`${API}/questions/${created.id}`).set(faculty.auth).expect(200);
    await request(app).get(`${API}/questions/${created.id}`).set(faculty.auth).expect(404);
  });

  it('only lets the author or an admin change a question', async () => {
    const author = await testUser('FACULTY');
    const other = await testUser('FACULTY');
    const admin = await testUser('ADMIN');
    const q = await createQuestion(author);

    await request(app)
      .put(`${API}/questions/${q.id}`)
      .set(other.auth)
      .send(sampleQuestion())
      .expect(403);
    await request(app).delete(`${API}/questions/${q.id}`).set(other.auth).expect(403);
    await request(app)
      .put(`${API}/questions/${q.id}`)
      .set(admin.auth)
      .send(sampleQuestion())
      .expect(200);
  });

  it('validates the body strictly and reports field paths', async () => {
    const faculty = await testUser('FACULTY');
    const res = await request(app)
      .post(`${API}/questions`)
      .set(faculty.auth)
      .send(sampleQuestion({ maxMarks: 3.3, createdBy: faculty.id }))
      .expect(400);
    const paths = (res.body as { error: { details: { path: string }[] } }).error.details.map(
      (d) => d.path,
    );
    expect(paths).toEqual(expect.arrayContaining(['maxMarks', 'createdBy']));
  });

  it('filters, searches and pages the list', async () => {
    const faculty = await testUser('FACULTY');
    const other = await testUser('FACULTY');
    await createQuestion(faculty, { coCode: 'CO1', text: 'Explain 100% CPU throttling' });
    await createQuestion(faculty, { coCode: 'CO2', bloomLevel: 'L4' });
    await createQuestion(other, { coCode: 'CO2', courseCode: 'CS700' });

    const list = (query: string) =>
      request(app).get(`${API}/questions?${query}`).set(faculty.auth).expect(200);
    const total = (res: request.Response) =>
      (res.body as { data: { pagination: { total: number } } }).data.pagination.total;

    expect(total(await list('courseCode=cs816'))).toBe(2);
    expect(total(await list('coCode=CO2'))).toBe(2);
    expect(total(await list('bloomLevel=L4'))).toBe(1);
    expect(total(await list('mine=true'))).toBe(2);
    expect(total(await list('search=100%25'))).toBe(1); // literal "%" is not a wildcard
    expect(total(await list('search=nothing-matches'))).toBe(0);

    const paged = await list('pageSize=2&page=2');
    expect(paged.body).toMatchObject({
      data: { pagination: { page: 2, pageSize: 2, total: 3, totalPages: 2 } },
    });
  });

  it('refuses to delete a question used in a paper', async () => {
    const faculty = await testUser('FACULTY');
    const q = await createQuestion(faculty);
    await createPaper(faculty, [q.id]);
    const res = await request(app).delete(`${API}/questions/${q.id}`).set(faculty.auth).expect(409);
    expect(code(res)).toBe('RESOURCE_IN_USE');
  });
});

describe('question papers', () => {
  it('builds a paper from questions, in order, with totals', async () => {
    const faculty = await testUser('FACULTY');
    const q1 = await createQuestion(faculty, { maxMarks: 4 });
    const q2 = await createQuestion(faculty, { maxMarks: 2.5, rubric: [] });
    const paper = await createPaper(faculty, [q2.id, q1.id]);

    const res = await request(app).get(`${API}/papers/${paper.id}`).set(faculty.auth).expect(200);
    const detail = paperOf(res);
    expect(detail).toMatchObject({ status: 'DRAFT', questionCount: 2, totalMarks: 6.5 });
    expect(detail.questions.map((q) => [q.questionId, q.position])).toEqual([
      [q2.id, 1],
      [q1.id, 2],
    ]);
    expect(detail.events.map((e) => e.action)).toEqual(['CREATE']);
  });

  it('only accepts existing questions of the same course', async () => {
    const faculty = await testUser('FACULTY');
    const other = await createQuestion(faculty, { courseCode: 'CS700' });
    const paper = await createPaper(faculty);

    const res = await request(app)
      .put(`${API}/papers/${paper.id}/questions`)
      .set(faculty.auth)
      .send({ questionIds: [other.id, '7b3c1f0e-8a7d-4e57-9c39-3f1f7a1b2c3d'] })
      .expect(400);
    expect((res.body as { error: { details: unknown } }).error.details).toEqual([
      { path: 'questionIds.0', message: 'belongs to course CS700, not CS816' },
      { path: 'questionIds.1', message: 'question does not exist' },
    ]);
  });

  it('runs the full moderation workflow with an audit trail', async () => {
    const author = await testUser('FACULTY');
    const moderator = await testUser('FACULTY');
    const q = await createQuestion(author);
    const paper = await createPaper(author, [q.id]);
    const act = (user: TestUser, action: string, comment?: string) =>
      request(app)
        .post(`${API}/papers/${paper.id}/${action}`)
        .set(user.auth)
        .send(comment === undefined ? {} : { comment });

    expect(paperOf(await act(author, 'submit').expect(200)).status).toBe('SUBMITTED');

    // Under review: neither the paper nor its questions can change.
    await request(app)
      .patch(`${API}/papers/${paper.id}`)
      .set(author.auth)
      .send({ title: 'x' })
      .expect(409);
    const frozen = await request(app)
      .put(`${API}/questions/${q.id}`)
      .set(author.auth)
      .send(sampleQuestion({ text: 'Edited while under review' }))
      .expect(409);
    expect(code(frozen)).toBe('RESOURCE_IN_USE');

    // Four-eyes: the author cannot approve; a comment is needed to send it back.
    expect((await act(author, 'approve').expect(403)).body).toMatchObject({
      error: { code: 'FORBIDDEN' },
    });
    await act(moderator, 'request-changes').expect(400);
    expect(
      paperOf(await act(moderator, 'request-changes', 'Add a rubric for Q1').expect(200)).status,
    ).toBe('CHANGES_REQUESTED');

    await request(app)
      .patch(`${API}/papers/${paper.id}`)
      .set(author.auth)
      .send({ title: 'DevOps mid-term v2' })
      .expect(200);
    await act(author, 'submit').expect(200);
    const approved = paperOf(await act(moderator, 'approve', 'Good to go').expect(200));
    expect(approved.status).toBe('APPROVED');
    expect(approved.events.map((e) => e.action)).toEqual([
      'CREATE',
      'SUBMIT',
      'REQUEST_CHANGES',
      'SUBMIT',
      'APPROVE',
    ]);
    expect(approved.events[2]?.comment).toBe('Add a rubric for Q1');

    // Final: no more transitions.
    expect(code(await act(moderator, 'reject', 'too late').expect(409))).toBe(
      'INVALID_STATE_TRANSITION',
    );
  });

  it('freezes an approved paper into a snapshot that later edits do not change', async () => {
    const author = await testUser('FACULTY');
    const admin = await testUser('ADMIN');
    const q = await createQuestion(author, { text: 'Original wording' });
    const paper = await createPaper(author, [q.id]);

    await request(app).get(`${API}/papers/${paper.id}/snapshot`).set(admin.auth).expect(409);

    await request(app)
      .post(`${API}/papers/${paper.id}/submit`)
      .set(author.auth)
      .send({})
      .expect(200);
    await request(app)
      .post(`${API}/papers/${paper.id}/approve`)
      .set(admin.auth)
      .send({})
      .expect(200);

    // Editing the question after approval is allowed, and does not touch the snapshot.
    await request(app)
      .put(`${API}/questions/${q.id}`)
      .set(author.auth)
      .send(sampleQuestion({ text: 'Reworded later' }))
      .expect(200);

    const snap = await request(app)
      .get(`${API}/papers/${paper.id}/snapshot`)
      .set(author.auth)
      .expect(200);
    expect(snap.body).toMatchObject({
      data: {
        snapshot: {
          paperId: paper.id,
          courseCode: 'CS816',
          totalMarks: 4,
          approvedBy: admin.id,
          questions: [
            { questionId: q.id, position: 1, text: 'Original wording', maxMarks: 4, coCode: 'CO1' },
          ],
        },
      },
    });
    const detail = paperOf(await request(app).get(`${API}/papers/${paper.id}`).set(author.auth));
    expect(detail.questions[0]?.text).toBe('Original wording');
  });

  it('refuses to submit an empty paper and deletes only unsubmitted drafts', async () => {
    const author = await testUser('FACULTY');
    const paper = await createPaper(author);
    const empty = await request(app)
      .post(`${API}/papers/${paper.id}/submit`)
      .set(author.auth)
      .send({})
      .expect(409);
    expect(code(empty)).toBe('INVALID_STATE_TRANSITION');

    await request(app).delete(`${API}/papers/${paper.id}`).set(author.auth).expect(200);
    await request(app).get(`${API}/papers/${paper.id}`).set(author.auth).expect(404);
  });

  it('serves a moderation inbox without your own papers', async () => {
    const a = await testUser('FACULTY');
    const b = await testUser('FACULTY');
    const qa = await createQuestion(a);
    const qb = await createQuestion(b);
    const pa = await createPaper(a, [qa.id]);
    const pb = await createPaper(b, [qb.id]);
    await createPaper(a); // a draft: never in anyone's inbox
    for (const [user, p] of [
      [a, pa],
      [b, pb],
    ] as const) {
      await request(app).post(`${API}/papers/${p.id}/submit`).set(user.auth).send({}).expect(200);
    }

    const inbox = await request(app)
      .get(`${API}/papers?awaitingMyReview=true`)
      .set(a.auth)
      .expect(200);
    const ids = (inbox.body as { data: { papers: { id: string }[] } }).data.papers.map((p) => p.id);
    expect(ids).toEqual([pb.id]);

    const mine = await request(app).get(`${API}/papers?mine=true`).set(a.auth).expect(200);
    expect((mine.body as { data: { pagination: { total: number } } }).data.pagination.total).toBe(
      2,
    );
  });

  it('lets exactly one of two concurrent decisions win', async () => {
    const author = await testUser('FACULTY');
    const m1 = await testUser('FACULTY');
    const m2 = await testUser('ADMIN');
    const q = await createQuestion(author);
    const paper = await createPaper(author, [q.id]);
    await request(app)
      .post(`${API}/papers/${paper.id}/submit`)
      .set(author.auth)
      .send({})
      .expect(200);

    const [r1, r2] = await Promise.all([
      request(app).post(`${API}/papers/${paper.id}/approve`).set(m1.auth).send({}),
      request(app).post(`${API}/papers/${paper.id}/reject`).set(m2.auth).send({ comment: 'No' }),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([200, 409]);
  });
});

describe('health', () => {
  it('reports ready when PostgreSQL is reachable', async () => {
    const res = await request(app).get('/health/ready').expect(200);
    expect(res.body).toMatchObject({ data: { status: 'ready', checks: { database: 'up' } } });
  });

  it('serves Prometheus metrics', async () => {
    const res = await request(app).get('/metrics').expect(200);
    expect(res.text).toContain('http_requests_total');
  });
});
