import {
  EVALUATION_RESULT_APPROVED,
  type EvaluationJobMessage,
  type EvaluationResultApprovedEvent,
} from '@yoursarthi/contracts';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createMockProvider, MOCK_MARKERS } from '../../src/llm/mock.js';
import type { LlmProvider } from '../../src/llm/provider.js';
import { createEvaluationMetrics } from '../../src/metrics.js';
import { Topology } from '../../src/queue/topology.js';
import { processJob, type ProcessJobDependencies } from '../../src/worker/process-job.js';
import { buildTestContext, createTestPool, resetDatabase, testLogger } from '../helpers/app.js';
import { PAPER_ID, pdf, png, Q1, Q2, snapshot } from '../helpers/fixtures.js';
import { testUser, type TestUser } from '../helpers/tokens.js';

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

/**
 * Creates a batch. The sheet-flow tests skip rubric generation (the batch is READY at once);
 * the rubric tests below pass `generateRubric: true` (the default of the API).
 */
async function createBatch(
  user = faculty,
  body: Record<string, unknown> = { generateRubric: false },
) {
  const res = await request(app())
    .post(`${API}/batches`)
    .set(user.auth)
    .send({ paperId: PAPER_ID, ...body })
    .expect(201);
  return data<{
    batch: { id: string; totalMarks: number; rubricStatus: string; rubricError: string | null };
  }>(res).batch;
}
const app = () => ctx.app;

function upload(
  batchId: string,
  files: [name: string, content: Buffer][],
  user = faculty,
): request.Test {
  let req = request(app()).post(`${API}/batches/${batchId}/sheets`).set(user.auth);
  for (const [name, content] of files) req = req.attach('files', content, name);
  return req;
}

/** Uploads sheets, starts the batch, publishes the outbox; returns the job messages. */
async function queueSheets(
  batchId: string,
  files: [string, Buffer][],
): Promise<EvaluationJobMessage[]> {
  await upload(batchId, files).expect(201);
  await request(app()).post(`${API}/batches/${batchId}/start`).set(faculty.auth).expect(202);
  await ctx.relay.flush();
  return ctx.publisher.messages
    .filter((m) => m.target === Topology.jobsExchange)
    .map((m) => m.payload as EvaluationJobMessage);
}

async function sheetRow(sheetId: string) {
  const { rows } = await pool.query<{
    status: string;
    attempts: number;
    total_marks: string | null;
    last_error: string | null;
  }>('SELECT status, attempts, total_marks, last_error FROM sheets WHERE id = $1', [sheetId]);
  return rows[0];
}

describe('access control', () => {
  it('requires staff', async () => {
    await request(app()).get(`${API}/batches`).expect(401);
    const student = await testUser('STUDENT');
    expect(code(await request(app()).get(`${API}/batches`).set(student.auth).expect(403))).toBe(
      'FORBIDDEN',
    );
  });

  it('hides other faculty members’ batches (404) but shows them to admins', async () => {
    const batch = await createBatch();
    const other = await testUser('FACULTY');
    const admin = await testUser('ADMIN');
    await request(app()).get(`${API}/batches/${batch.id}`).set(other.auth).expect(404);
    await request(app()).get(`${API}/batches/${batch.id}`).set(admin.auth).expect(200);
    const list = await request(app()).get(`${API}/batches`).set(other.auth).expect(200);
    expect(data<{ batches: unknown[] }>(list).batches).toHaveLength(0);
  });
});

describe('batches and uploads', () => {
  it('snapshots the approved paper and forwards the caller’s token', async () => {
    const batch = await createBatch();
    expect(batch).toMatchObject({ totalMarks: 20 });
    expect(ctx.assessment.tokens).toEqual([faculty.token]);
  });

  it('refuses papers that are not approved', async () => {
    const res = await request(app())
      .post(`${API}/batches`)
      .set(faculty.auth)
      .send({ paperId: '7b3c1f0e-8a7d-4e57-9c39-3f1f7a1b2c3d' })
      .expect(409);
    expect(code(res)).toBe('PAPER_NOT_APPROVED');
  });

  it('accepts valid sheets and explains every rejected file', async () => {
    const batch = await createBatch();
    const res = await upload(batch.id, [
      ['21CS001.pdf', pdf()],
      ['21cs002.png', png()],
      ['21CS001.png', png()], // same roll number twice in one upload
      ['bad name!.pdf', pdf()],
      ['21CS003.pdf', Buffer.from('<html>not a pdf</html>')],
    ]).expect(201);
    const body = data<{
      accepted: { rollNo: string; mimeType: string }[];
      rejected: { filename: string }[];
    }>(res);
    expect(body.accepted.map((s) => [s.rollNo, s.mimeType])).toEqual([
      ['21CS001', 'application/pdf'],
      ['21CS002', 'image/png'],
    ]);
    expect(body.rejected.map((r) => r.filename)).toEqual([
      '21CS001.png',
      'bad name!.pdf',
      '21CS003.pdf',
    ]);
    expect(ctx.store.objects.size).toBe(2);
    expect(JSON.stringify(body)).not.toContain('batches/'); // storage keys stay internal

    const again = await upload(batch.id, [['21CS001.pdf', pdf()]]).expect(400);
    expect(code(again)).toBe('VALIDATION_ERROR');
  });

  it('requires multipart uploads', async () => {
    const batch = await createBatch();
    const res = await request(app())
      .post(`${API}/batches/${batch.id}/sheets`)
      .set(faculty.auth)
      .send({})
      .expect(415);
    expect(code(res)).toBe('UNSUPPORTED_MEDIA_TYPE');
  });

  it('enqueues through the outbox, so a broker outage delays jobs but loses none', async () => {
    const batch = await createBatch();
    await upload(batch.id, [
      ['A1.pdf', pdf()],
      ['A2.pdf', pdf()],
    ]).expect(201);

    ctx.publisher.connected = false;
    const start = await request(app())
      .post(`${API}/batches/${batch.id}/start`)
      .set(faculty.auth)
      .expect(202);
    expect(data<{ queued: number }>(start).queued).toBe(2);
    expect(await ctx.relay.flush()).toBe(0);
    expect(ctx.publisher.messages).toHaveLength(0);

    ctx.publisher.connected = true;
    expect(await ctx.relay.flush()).toBe(2);
    const jobs = ctx.publisher.messages.map((m) => m.payload as EvaluationJobMessage);
    expect(jobs.map((j) => j.attempt)).toEqual([1, 1]);
    expect(await ctx.relay.flush()).toBe(0); // published exactly once

    // Starting again queues nothing new.
    const again = await request(app())
      .post(`${API}/batches/${batch.id}/start`)
      .set(faculty.auth)
      .expect(202);
    expect(data<{ queued: number }>(again).queued).toBe(0);
  });

  it('reports the broker as down without failing readiness', async () => {
    ctx.publisher.connected = false;
    const res = await request(app()).get('/health/ready').expect(200);
    expect(res.body).toMatchObject({ data: { checks: { database: 'up', broker: 'down' } } });
  });
});

describe('worker', () => {
  it('evaluates a sheet, stores per-question marks and recomputes the total', async () => {
    const batch = await createBatch();
    const [job] = await queueSheets(batch.id, [['21CS001.pdf', pdf()]]);
    if (!job) throw new Error('no job');

    expect(await processJob(workerDeps(), job, { redelivered: false })).toBe('ack');
    const row = await sheetRow(job.sheetId);
    expect(row?.status).toBe('EVALUATED');

    const detail = data<{
      sheet: {
        totalMarks: number;
        results: { marksAwarded: number; source: string }[];
        evaluatedBy: string;
      };
    }>(
      await request(app()).get(`${API}/sheets/${job.sheetId}`).set(faculty.auth).expect(200),
    ).sheet;
    expect(detail.results).toHaveLength(3);
    expect(detail.totalMarks).toBe(detail.results.reduce((t, r) => t + r.marksAwarded, 0));
    expect(detail.evaluatedBy).toBe('mock:mock-evaluator-v1');
    const progress = ctx.publisher.messages.filter((m) => m.target === Topology.progressExchange);
    expect(progress.map((m) => (m.payload as { status: string }).status)).toEqual([
      'PROCESSING',
      'EVALUATED',
    ]);
  });

  it('is idempotent: a duplicate delivery is skipped and creates no duplicate rows', async () => {
    const batch = await createBatch();
    const [job] = await queueSheets(batch.id, [['21CS001.pdf', pdf()]]);
    if (!job) throw new Error('no job');
    await processJob(workerDeps(), job, { redelivered: false });
    expect(await processJob(workerDeps(), job, { redelivered: true })).toBe('ack');
    const { rows } = await pool.query(
      'SELECT count(*)::int AS n FROM sheet_results WHERE sheet_id = $1',
      [job.sheetId],
    );
    expect(rows[0]).toEqual({ n: 3 });
  });

  it('reclaims a sheet left PROCESSING by a crashed worker when the message is redelivered', async () => {
    const batch = await createBatch();
    const [job] = await queueSheets(batch.id, [['21CS001.pdf', pdf()]]);
    if (!job) throw new Error('no job');
    await pool.query(`UPDATE sheets SET status = 'PROCESSING', attempts = 1 WHERE id = $1`, [
      job.sheetId,
    ]);

    expect(await processJob(workerDeps(), { ...job }, { redelivered: false })).toBe('ack'); // not ours
    expect((await sheetRow(job.sheetId))?.status).toBe('PROCESSING');
    await processJob(workerDeps(), job, { redelivered: true });
    expect(await sheetRow(job.sheetId)).toMatchObject({ status: 'EVALUATED', attempts: 2 });
  });

  it('retries transient failures through the retry queue, then dead-letters after 3 attempts', async () => {
    const batch = await createBatch();
    const [job] = await queueSheets(batch.id, [['POISON.pdf', pdf(MOCK_MARKERS.transient)]]);
    if (!job) throw new Error('no job');

    let current = job;
    for (const attempt of [1, 2]) {
      expect(await processJob(workerDeps(), current, { redelivered: false })).toBe('ack');
      expect(await sheetRow(job.sheetId)).toMatchObject({ status: 'QUEUED', attempts: attempt });
      const retry = ctx.publisher.messages.filter((m) => m.target === Topology.retryQueue).at(-1);
      current = retry?.payload as EvaluationJobMessage;
      expect(current.attempt).toBe(attempt + 1);
    }
    expect(await processJob(workerDeps(), current, { redelivered: false })).toBe('dead-letter');
    const final = await sheetRow(job.sheetId);
    expect(final?.status).toBe('FAILED');
    expect(final?.last_error).toMatch(/Failed after 3 attempts/);
  });

  it('fails permanently for a missing file, without retries', async () => {
    const batch = await createBatch();
    const [job] = await queueSheets(batch.id, [['21CS001.pdf', pdf()]]);
    if (!job) throw new Error('no job');
    ctx.store.objects.clear();
    expect(await processJob(workerDeps(), job, { redelivered: false })).toBe('ack');
    expect(await sheetRow(job.sheetId)).toMatchObject({
      status: 'FAILED',
      last_error: 'the uploaded file is missing',
    });
    expect(ctx.publisher.messages.some((m) => m.target === Topology.retryQueue)).toBe(false);
  });

  it('asks the model to repair invalid output, and uses the repaired result', async () => {
    const batch = await createBatch();
    const [job] = await queueSheets(batch.id, [['21CS001.pdf', pdf(MOCK_MARKERS.invalid)]]);
    if (!job) throw new Error('no job');
    const deps = workerDeps();
    await processJob(deps, job, { redelivered: false });
    expect((await sheetRow(job.sheetId))?.status).toBe('EVALUATED');
    const failures = await deps.metrics.registry.getSingleMetricAsString(
      'evaluation_validation_failures_total',
    );
    expect(failures).toContain('reason="marks_out_of_range"');
  });

  it('sends illegible sheets to faculty review', async () => {
    const batch = await createBatch();
    const [job] = await queueSheets(batch.id, [['21CS001.pdf', pdf(MOCK_MARKERS.illegible)]]);
    if (!job) throw new Error('no job');
    await processJob(workerDeps(), job, { redelivered: false });
    const row = await sheetRow(job.sheetId);
    expect(row?.status).toBe('NEEDS_REVIEW');
    expect(row?.last_error).toMatch(/illegible/);
  });
});

describe('faculty review', () => {
  async function evaluated(files: [string, Buffer][] = [['21CS001.pdf', pdf()]]) {
    const batch = await createBatch();
    const jobs = await queueSheets(batch.id, files);
    for (const job of jobs) await processJob(workerDeps(), job, { redelivered: false });
    return { batch, sheetIds: jobs.map((j) => j.sheetId) };
  }

  it('overrides marks with an audit trail, keeping the AI’s original mark', async () => {
    const {
      sheetIds: [sheetId],
    } = await evaluated();
    const res = await request(app())
      .patch(`${API}/sheets/${sheetId}/results`)
      .set(faculty.auth)
      .send({
        results: [
          { questionId: Q1, marksAwarded: 4, feedback: 'Full marks on review.' },
          { questionId: Q2, marksAwarded: 0 },
        ],
      })
      .expect(200);
    const sheet = data<{
      sheet: {
        totalMarks: number;
        results: {
          questionId: string;
          marksAwarded: number;
          source: string;
          aiMarks: number | null;
          feedback: string;
        }[];
        events: { action: string }[];
      };
    }>(res).sheet;
    const q1 = sheet.results.find((r) => r.questionId === Q1);
    expect(q1).toMatchObject({
      marksAwarded: 4,
      source: 'FACULTY',
      feedback: 'Full marks on review.',
    });
    expect(q1?.aiMarks).not.toBeNull();
    expect(sheet.totalMarks).toBe(sheet.results.reduce((t, r) => t + r.marksAwarded, 0));
    expect(sheet.events.map((e) => e.action)).toEqual(['OVERRIDE']);
  });

  it('rejects marks above the question maximum or off the 0.5 grid', async () => {
    const {
      sheetIds: [sheetId],
    } = await evaluated();
    await request(app())
      .patch(`${API}/sheets/${sheetId}/results`)
      .set(faculty.auth)
      .send({ results: [{ questionId: Q1, marksAwarded: 5 }] })
      .expect(400);
    await request(app())
      .patch(`${API}/sheets/${sheetId}/results`)
      .set(faculty.auth)
      .send({ results: [{ questionId: Q1, marksAwarded: 1.3 }] })
      .expect(400);
  });

  it('approving publishes evaluation.result.approved through the outbox and closes the batch', async () => {
    const {
      batch,
      sheetIds: [sheetId],
    } = await evaluated();
    await request(app()).post(`${API}/sheets/${sheetId}/approve`).set(faculty.auth).expect(200);
    await ctx.relay.flush();

    const event = ctx.publisher.messages.find((m) => m.routingKey === EVALUATION_RESULT_APPROVED);
    const payload = event?.payload as EvaluationResultApprovedEvent;
    expect(event?.target).toBe(Topology.domainExchange);
    expect(payload).toMatchObject({
      sheetId,
      batchId: batch.id,
      paperId: PAPER_ID,
      rollNo: '21CS001',
      maxMarks: 20,
    });
    expect(payload.questions.map((q) => q.coCode)).toEqual(['CO1', 'CO2', 'CO3']);

    const b = data<{ batch: { status: string } }>(
      await request(app()).get(`${API}/batches/${batch.id}`).set(faculty.auth),
    );
    expect(b.batch.status).toBe('CLOSED');
    expect(
      code(
        await request(app()).post(`${API}/sheets/${sheetId}/approve`).set(faculty.auth).expect(409),
      ),
    ).toBe('INVALID_STATE_TRANSITION');
  });

  it('approve-all approves only clean AI results, not sheets needing review', async () => {
    const { batch } = await evaluated([
      ['A1.pdf', pdf()],
      ['A2.pdf', pdf()],
      ['A3.pdf', pdf(MOCK_MARKERS.illegible)],
    ]);
    const res = await request(app())
      .post(`${API}/batches/${batch.id}/approve-all`)
      .set(faculty.auth)
      .expect(200);
    expect(data<{ approved: number }>(res).approved).toBe(2);
    const b = data<{ batch: { status: string; counts: Record<string, number> } }>(
      await request(app()).get(`${API}/batches/${batch.id}`).set(faculty.auth),
    ).batch;
    expect(b.counts).toMatchObject({ APPROVED: 2, NEEDS_REVIEW: 1, total: 3 });
    expect(b.status).toBe('OPEN');
  });

  it('retry clears the old results and re-queues the sheet', async () => {
    const {
      sheetIds: [sheetId],
    } = await evaluated();
    ctx.publisher.messages.length = 0;
    await request(app()).post(`${API}/sheets/${sheetId}/retry`).set(faculty.auth).expect(202);
    await ctx.relay.flush();
    expect(await sheetRow(sheetId ?? '')).toMatchObject({
      status: 'QUEUED',
      attempts: 0,
      total_marks: null,
    });
    const { rows } = await pool.query(
      'SELECT count(*)::int AS n FROM sheet_results WHERE sheet_id = $1',
      [sheetId],
    );
    expect(rows[0]).toEqual({ n: 0 });
    expect(ctx.publisher.messages.filter((m) => m.target === Topology.jobsExchange)).toHaveLength(
      1,
    );
  });

  it('streams the original file back to the reviewer, safely', async () => {
    const {
      sheetIds: [sheetId],
    } = await evaluated();
    const res = await request(app())
      .get(`${API}/sheets/${sheetId}/file`)
      .set(faculty.auth)
      .expect(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-disposition']).toBe('inline; filename="21CS001.pdf"');
  });

  it('deletes only sheets that are not in progress or approved', async () => {
    const batch = await createBatch();
    const res = await upload(batch.id, [['Z9.pdf', pdf()]]).expect(201);
    const [sheet] = data<{ accepted: { id: string }[] }>(res).accepted;
    await request(app())
      .delete(`${API}/sheets/${sheet?.id ?? ''}`)
      .set(faculty.auth)
      .expect(200);
    expect(ctx.store.objects.size).toBe(0);
    await request(app())
      .get(`${API}/sheets/${sheet?.id ?? ''}`)
      .set(faculty.auth)
      .expect(404);
  });
});

it('keeps the snapshot it was created with', async () => {
  const batch = await createBatch();
  ctx.assessment.snapshots.set(PAPER_ID, { ...snapshot, title: 'Edited later', totalMarks: 99 });
  const res = await request(app()).get(`${API}/batches/${batch.id}`).set(faculty.auth).expect(200);
  expect(data<{ batch: { title: string; totalMarks: number } }>(res).batch).toMatchObject({
    title: 'DevOps mid-term',
    totalMarks: 20,
  });
});
