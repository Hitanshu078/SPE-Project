import type {
  BatchRubric,
  EvaluationJobMessage,
  PaperSnapshot,
  RubricJobMessage,
} from '@yoursarthi/contracts';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockProvider, MOCK_MARKERS } from '../../src/llm/mock.js';
import type { EvaluationRequest, LlmProvider } from '../../src/llm/provider.js';
import { createEvaluationMetrics } from '../../src/metrics.js';
import { Topology } from '../../src/queue/topology.js';
import { processJob, type ProcessJobDependencies } from '../../src/worker/process-job.js';
import { processRubricJob } from '../../src/worker/process-rubric-job.js';
import { buildTestContext, createTestPool, resetDatabase, testLogger } from '../helpers/app.js';
import { PAPER_ID, pdf, Q1, Q2, Q3, snapshot } from '../helpers/fixtures.js';
import { testUser, type TestUser } from '../helpers/tokens.js';

/** Rubric-first grading: generate → review/edit → grade every sheet against the same rubric. */

const pool = createTestPool();
const API = '/api/v1/evaluations';
let ctx: ReturnType<typeof buildTestContext>;
let faculty: TestUser;

afterAll(async () => {
  await pool.end();
});
beforeEach(async () => {
  await resetDatabase(pool);
  ctx = buildTestContext(pool);
  faculty = await testUser('FACULTY');
});

const app = () => ctx.app;
const code = (res: request.Response) => (res.body as { error?: { code?: string } }).error?.code;
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- typed accessor for response bodies
const data = <T>(res: request.Response) => (res.body as { data: T }).data;
const instantMock = () => createMockProvider({ latencyMinMs: 0, latencyMaxMs: 0, failureRate: 0 });

function workerDeps(llm: LlmProvider = instantMock()): ProcessJobDependencies {
  return {
    pool,
    store: ctx.store,
    llm,
    publisher: ctx.publisher,
    logger: testLogger,
    metrics: createEvaluationMetrics('evaluation-worker'),
    maxAttempts: 3,
    minConfidence: 0.6,
  };
}

async function createBatch(body: Record<string, unknown> = {}) {
  const res = await request(app())
    .post(`${API}/batches`)
    .set(faculty.auth)
    .send({ paperId: PAPER_ID, ...body })
    .expect(201);
  return data<{ batch: { id: string; rubricStatus: string; rubricError: string | null } }>(res)
    .batch;
}

/** Publishes the outbox and returns the jobs on eval.jobs, by kind. */
async function publishedJobs() {
  await ctx.relay.flush();
  const jobs = ctx.publisher.messages
    .filter((m) => m.target === Topology.jobsExchange)
    .map((m) => m.payload as RubricJobMessage | EvaluationJobMessage);
  return {
    rubric: jobs.filter((j): j is RubricJobMessage => j.kind === 'rubric'),
    sheets: jobs.filter((j): j is EvaluationJobMessage => j.kind !== 'rubric'),
  };
}

async function getRubric(batchId: string): Promise<BatchRubric> {
  const res = await request(app()).get(`${API}/batches/${batchId}/rubric`).set(faculty.auth);
  expect(res.status).toBe(200);
  return data<{ rubric: BatchRubric }>(res).rubric;
}

const sum = (criteria: { marks: number }[]) => criteria.reduce((t, c) => t + c.marks, 0);
/** The single job published, failing the test clearly if there is none. */
function only<T>(items: T[]): T {
  const [item] = items;
  if (item === undefined) throw new Error('expected a published job');
  return item;
}

describe('generation', () => {
  it('queues a rubric job for the questions the paper rubric does not cover, and blocks start', async () => {
    const batch = await createBatch();
    expect(batch).toMatchObject({ rubricStatus: 'GENERATING', rubricError: null });

    const { rubric } = await publishedJobs();
    expect(rubric).toHaveLength(1);
    expect(rubric[0]).toMatchObject({ kind: 'rubric', batchId: batch.id, scope: 'missing' });

    await request(app())
      .post(`${API}/batches/${batch.id}/sheets`)
      .set(faculty.auth)
      .attach('files', pdf(), '21CS001.pdf')
      .expect(201);
    const start = await request(app())
      .post(`${API}/batches/${batch.id}/start`)
      .set(faculty.auth)
      .expect(409);
    expect(code(start)).toBe('RUBRIC_NOT_READY');
  });

  it('the worker writes valid criteria, keeping the moderated rubric of the paper', async () => {
    const batch = await createBatch();
    const { rubric: jobs } = await publishedJobs();
    await expect(processRubricJob(workerDeps(), only(jobs))).resolves.toBe('ack');

    const rubric = await getRubric(batch.id);
    expect(rubric).toMatchObject({
      status: 'READY',
      error: null,
      locked: false,
      generatedBy: 'mock:mock-evaluator-v1',
    });
    expect(rubric.questions.map((q) => q.source)).toEqual(['PAPER', 'AI', 'AI']);
    expect(rubric.questions[0]?.criteria).toEqual(snapshot.questions[0]?.rubric);
    for (const q of rubric.questions) expect(sum(q.criteria)).toBe(q.maxMarks);

    // A duplicate delivery of the same job finds nothing to claim.
    await expect(processRubricJob(workerDeps(), only(jobs))).resolves.toBe('ack');
  });

  it('grades every sheet against the generated rubric', async () => {
    const batch = await createBatch();
    const { rubric: jobs } = await publishedJobs();
    await processRubricJob(workerDeps(), only(jobs));
    const rubric = await getRubric(batch.id);

    await request(app())
      .post(`${API}/batches/${batch.id}/sheets`)
      .set(faculty.auth)
      .attach('files', pdf(), '21CS001.pdf')
      .expect(201);
    await request(app()).post(`${API}/batches/${batch.id}/start`).set(faculty.auth).expect(202);
    const { sheets } = await publishedJobs();

    const mock = instantMock();
    const seen: PaperSnapshot[] = [];
    const spy: LlmProvider = {
      ...mock,
      evaluate: (req: EvaluationRequest) => {
        seen.push(req.snapshot);
        return mock.evaluate(req);
      },
    };
    await processJob(workerDeps(spy), only(sheets), { redelivered: false });
    expect(seen[0]?.questions.map((q) => q.rubric)).toEqual(
      rubric.questions.map((q) => q.criteria),
    );

    // Grading has started: the rubric is frozen.
    expect((await getRubric(batch.id)).locked).toBe(true);
    const put = await request(app())
      .put(`${API}/batches/${batch.id}/rubric`)
      .set(faculty.auth)
      .send({ questions: [{ questionId: Q2, criteria: [{ criterion: 'All', marks: 6 }] }] })
      .expect(409);
    expect(code(put)).toBe('RUBRIC_LOCKED');
    await request(app())
      .post(`${API}/batches/${batch.id}/rubric/generate`)
      .set(faculty.auth)
      .send({})
      .expect(409);
  });

  it('retries transient failures through the retry queue, then fails and dead-letters', async () => {
    ctx.assessment.snapshots.set(PAPER_ID, {
      ...snapshot,
      instructions: `Answer all. ${MOCK_MARKERS.transient}`,
    });
    const batch = await createBatch();
    const { rubric: jobs } = await publishedJobs();
    let job = only(jobs);

    for (let attempt = 1; attempt < 3; attempt++) {
      await expect(processRubricJob(workerDeps(), job)).resolves.toBe('ack');
      const retry = ctx.publisher.messages.find(
        (m) =>
          m.target === Topology.retryQueue &&
          (m.payload as RubricJobMessage).attempt === attempt + 1,
      );
      expect(retry).toBeDefined();
      job = retry?.payload as RubricJobMessage;
      expect((await getRubric(batch.id)).status).toBe('GENERATING');
    }
    await expect(processRubricJob(workerDeps(), job)).resolves.toBe('dead-letter');
    const rubric = await getRubric(batch.id);
    expect(rubric.status).toBe('FAILED');
    expect(rubric.error).toMatch(/Failed after 3 attempts/);
  });

  it('repairs an inconsistent rubric once', async () => {
    ctx.assessment.snapshots.set(PAPER_ID, { ...snapshot, instructions: MOCK_MARKERS.invalid });
    const batch = await createBatch();
    const llm = instantMock();
    const generate = vi.spyOn(llm, 'generateRubric');
    const { rubric: jobs } = await publishedJobs();
    await processRubricJob(workerDeps(llm), only(jobs));
    expect(generate).toHaveBeenCalledTimes(2);
    expect((await getRubric(batch.id)).status).toBe('READY');
  });

  it('is ready at once when the paper covers every question, or when generation is off', async () => {
    const covered: PaperSnapshot = {
      ...snapshot,
      questions: snapshot.questions.map((q) => ({
        ...q,
        rubric: [{ criterion: 'Complete answer', marks: q.maxMarks }],
      })),
    };
    ctx.assessment.snapshots.set(PAPER_ID, covered);
    expect((await createBatch()).rubricStatus).toBe('READY');
    ctx.assessment.snapshots.set(PAPER_ID, snapshot);
    expect((await createBatch({ generateRubric: false })).rubricStatus).toBe('READY');
    expect((await publishedJobs()).rubric).toHaveLength(0);
  });
});

describe('faculty edits', () => {
  it('validates criteria against the paper and saves them as FACULTY', async () => {
    const batch = await createBatch({ generateRubric: false });

    const bad = await request(app())
      .put(`${API}/batches/${batch.id}/rubric`)
      .set(faculty.auth)
      .send({ questions: [{ questionId: Q2, criteria: [{ criterion: 'Half', marks: 3 }] }] })
      .expect(400);
    expect(JSON.stringify(bad.body)).toContain('add up to 3 marks instead of 6');

    const res = await request(app())
      .put(`${API}/batches/${batch.id}/rubric`)
      .set(faculty.auth)
      .send({
        questions: [
          {
            questionId: Q3,
            criteria: [
              { criterion: ' Pipeline stages ', marks: 6 },
              { criterion: 'Rollback', marks: 4 },
            ],
          },
        ],
      })
      .expect(200);
    const rubric = data<{ rubric: BatchRubric }>(res).rubric;
    expect(rubric.questions.map((q) => q.source)).toEqual(['PAPER', 'NONE', 'FACULTY']);
    expect(rubric.questions[2]?.criteria[0]?.criterion).toBe('Pipeline stages');
  });

  it('an edit supersedes a generation still in flight; regenerating "all" rewrites everything', async () => {
    const batch = await createBatch();
    const { rubric: first } = await publishedJobs();
    await request(app())
      .put(`${API}/batches/${batch.id}/rubric`)
      .set(faculty.auth)
      .send({ questions: [{ questionId: Q1, criteria: [{ criterion: 'Mine', marks: 4 }] }] })
      .expect(200);
    await processRubricJob(workerDeps(), only(first)); // superseded: skipped
    expect((await getRubric(batch.id)).questions.map((q) => q.source)).toEqual([
      'FACULTY',
      'NONE',
      'NONE',
    ]);

    ctx.publisher.messages.length = 0;
    const res = await request(app())
      .post(`${API}/batches/${batch.id}/rubric/generate`)
      .set(faculty.auth)
      .send({ scope: 'all' })
      .expect(202);
    expect(data<{ rubric: BatchRubric }>(res).rubric.status).toBe('GENERATING');
    const { rubric: second } = await publishedJobs();
    expect(second[0]?.scope).toBe('all');
    await processRubricJob(workerDeps(), only(second));
    expect((await getRubric(batch.id)).questions.map((q) => q.source)).toEqual(['AI', 'AI', 'AI']);
  });

  it("hides other people's batches", async () => {
    const batch = await createBatch({ generateRubric: false });
    const other = await testUser('FACULTY');
    await request(app()).get(`${API}/batches/${batch.id}/rubric`).set(other.auth).expect(404);
    await request(app())
      .put(`${API}/batches/${batch.id}/rubric`)
      .set(other.auth)
      .send({ questions: [{ questionId: Q3, criteria: [{ criterion: 'x', marks: 10 }] }] })
      .expect(404);
  });
});
