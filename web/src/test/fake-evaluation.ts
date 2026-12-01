import type {
  Batch,
  BatchRubric,
  EvaluationProgressEvent,
  PublicUser,
  Sheet,
  SheetCounts,
  SheetDetail,
  SheetStatus,
} from '@yoursarthi/contracts';
import { HttpResponse } from 'msw';
import { http } from 'msw/http';
import type { ProgressConnector } from '../pages/evaluation/progress';
import { apiUrl, fail, ok } from './msw';

const now = () => new Date().toISOString();
const STATUSES: SheetStatus[] = [
  'UPLOADED',
  'QUEUED',
  'PROCESSING',
  'EVALUATED',
  'NEEDS_REVIEW',
  'FAILED',
  'APPROVED',
  'REJECTED',
];

/** In-memory Evaluation Service for page tests (mirrors the rules the UI relies on). */
export function createFakeEvaluation(options: { currentUser: () => PublicUser }) {
  const state = {
    batches: [] as Omit<Batch, 'counts'>[],
    sheets: [] as SheetDetail[],
    rubrics: new Map<string, BatchRubric>(),
    requests: [] as { method: string; path: string; body: unknown }[],
  };
  let serial = 0;
  const nextId = () => `10000000-0000-4000-8000-${String(++serial).padStart(12, '0')}`;

  const counts = (batchId: string): SheetCounts => {
    const c = { total: 0 } as SheetCounts;
    for (const s of STATUSES) c[s] = 0;
    for (const sheet of state.sheets.filter((x) => x.batchId === batchId)) {
      c[sheet.status]++;
      c.total++;
    }
    return c;
  };
  const withCounts = (b: Omit<Batch, 'counts'>): Batch => ({ ...b, counts: counts(b.id) });
  const toSheet = ({ results: _r, events: _e, ...sheet }: SheetDetail): Sheet => sheet;

  function addBatch(fields: Partial<Batch> = {}) {
    const batch: Omit<Batch, 'counts'> = {
      id: nextId(),
      paperId: '20000000-0000-4000-8000-000000000001',
      title: 'DevOps mid-term',
      courseCode: 'CS816',
      totalMarks: 10,
      questionCount: 2,
      status: 'OPEN',
      rubricStatus: 'READY',
      rubricError: null,
      createdBy: options.currentUser().id,
      createdAt: now(),
      updatedAt: now(),
      ...fields,
    };
    state.batches.unshift(batch);
    state.rubrics.set(batch.id, {
      batchId: batch.id,
      status: batch.rubricStatus,
      error: batch.rubricError,
      generatedBy: 'mock:mock-evaluator-v1',
      updatedAt: now(),
      locked: false,
      questions: [
        {
          questionId: '30000000-0000-4000-8000-000000000001',
          position: 1,
          text: 'What is a readiness probe?',
          maxMarks: 4,
          modelAnswer: 'A check that decides whether a pod receives traffic.',
          source: 'PAPER',
          criteria: [{ criterion: 'Correct definition', marks: 4 }],
        },
        {
          questionId: '30000000-0000-4000-8000-000000000002',
          position: 2,
          text: 'Compare blue-green and canary deployments.',
          maxMarks: 6,
          modelAnswer: 'Blue-green switches all traffic at once; canary shifts it gradually.',
          source: 'AI',
          criteria: [
            { criterion: 'Explains blue-green', marks: 3 },
            { criterion: 'Explains canary', marks: 3 },
          ],
        },
      ],
    });
    return batch;
  }

  /** Sets a batch's rubric status (the batch and its rubric stay in step, as on the server). */
  function setRubricStatus(
    batchId: string,
    status: Batch['rubricStatus'],
    error: string | null = null,
  ) {
    const batch = state.batches.find((b) => b.id === batchId);
    const rubric = state.rubrics.get(batchId);
    if (batch) Object.assign(batch, { rubricStatus: status, rubricError: error });
    if (rubric) Object.assign(rubric, { status, error });
  }

  const rubricOf = (batchId: string): BatchRubric | undefined => {
    const rubric = state.rubrics.get(batchId);
    if (!rubric) return undefined;
    const locked = state.sheets.some((s) => s.batchId === batchId && s.status !== 'UPLOADED');
    return { ...rubric, locked };
  };

  function addSheet(batchId: string, fields: Partial<SheetDetail> = {}): SheetDetail {
    const sheet: SheetDetail = {
      id: nextId(),
      batchId,
      rollNo: '21CS001',
      originalFilename: '21CS001.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 1000,
      status: 'UPLOADED',
      attempts: 0,
      lastError: null,
      totalMarks: null,
      maxMarks: 10,
      minConfidence: null,
      evaluatedBy: null,
      createdAt: now(),
      updatedAt: now(),
      evaluatedAt: null,
      reviewedAt: null,
      reviewedBy: null,
      results: [],
      events: [],
      ...fields,
    };
    state.sheets.push(sheet);
    return sheet;
  }

  const touch = (sheet: SheetDetail) => {
    sheet.updatedAt = new Date(Date.now() + ++serial).toISOString();
    sheet.totalMarks =
      sheet.results.length > 0
        ? sheet.results.reduce((t, r) => t + r.marksAwarded, 0)
        : sheet.totalMarks;
  };

  const record = async (request: Request, read: 'json' | 'form' | 'none' = 'json') => {
    const url = new URL(request.url);
    let body: unknown = null;
    if (read === 'json') body = await request.json().catch(() => null);
    if (read === 'form') {
      const form = await request.formData();
      body = form.getAll('files').map((f) => (typeof f === 'string' ? f : f.name));
    }
    state.requests.push({ method: request.method, path: url.pathname, body });
    return body;
  };

  const findSheet = (id: unknown) => state.sheets.find((s) => s.id === id);

  const handlers = [
    http.get(apiUrl('/evaluations/batches'), () => {
      const list = state.batches.map(withCounts);
      return ok({
        batches: list,
        pagination: { page: 1, pageSize: 20, total: list.length, totalPages: 1 },
      });
    }),
    http.post(apiUrl('/evaluations/batches'), async ({ request }) => {
      const body = (await record(request)) as { paperId: string; title?: string };
      const batch = addBatch({ paperId: body.paperId, title: body.title ?? 'From paper' });
      return HttpResponse.json(
        { success: true, data: { batch: withCounts(batch) } },
        { status: 201 },
      );
    }),
    http.get(apiUrl('/evaluations/batches/:id'), ({ params }) => {
      const batch = state.batches.find((b) => b.id === params.id);
      return batch ? ok({ batch: withCounts(batch) }) : fail(404, 'NOT_FOUND');
    }),
    http.get(apiUrl('/evaluations/batches/:id/sheets'), ({ params, request }) => {
      const status = new URL(request.url).searchParams.get('status');
      const list = state.sheets
        .filter((s) => s.batchId === params.id && (!status || s.status === status))
        .map(toSheet);
      return ok({
        sheets: list,
        pagination: { page: 1, pageSize: 50, total: list.length, totalPages: 1 },
      });
    }),
    http.post(apiUrl('/evaluations/batches/:id/sheets'), async ({ request, params }) => {
      const names = (await record(request, 'form')) as string[];
      const accepted: Sheet[] = [];
      const rejected: { filename: string; reason: string }[] = [];
      for (const name of names) {
        const rollNo = name.replace(/\.[^.]+$/, '').toUpperCase();
        if (!/^[A-Z0-9][A-Z0-9._-]*$/.test(rollNo)) {
          rejected.push({ filename: name, reason: 'Name the file after the roll number' });
        } else {
          accepted.push(toSheet(addSheet(String(params.id), { rollNo, originalFilename: name })));
        }
      }
      return HttpResponse.json({ success: true, data: { accepted, rejected } }, { status: 201 });
    }),
    http.get(apiUrl('/evaluations/batches/:id/rubric'), ({ params }) => {
      const rubric = rubricOf(String(params.id));
      return rubric ? ok({ rubric }) : fail(404, 'NOT_FOUND');
    }),
    http.post(apiUrl('/evaluations/batches/:id/rubric/generate'), async ({ request, params }) => {
      await record(request);
      const rubric = rubricOf(String(params.id));
      if (!rubric) return fail(404, 'NOT_FOUND');
      if (rubric.locked) return fail(409, 'RUBRIC_LOCKED');
      setRubricStatus(String(params.id), 'GENERATING');
      return HttpResponse.json(
        { success: true, data: { rubric: rubricOf(String(params.id)) } },
        { status: 202 },
      );
    }),
    http.put(apiUrl('/evaluations/batches/:id/rubric'), async ({ request, params }) => {
      const body = (await record(request)) as {
        questions: { questionId: string; criteria: { criterion: string; marks: number }[] }[];
      };
      const rubric = state.rubrics.get(String(params.id));
      if (!rubric) return fail(404, 'NOT_FOUND');
      if (rubricOf(String(params.id))?.locked) return fail(409, 'RUBRIC_LOCKED');
      for (const change of body.questions) {
        const q = rubric.questions.find((x) => x.questionId === change.questionId);
        const total = change.criteria.reduce((t, c) => t + c.marks, 0);
        if (q?.maxMarks !== total) return fail(400, 'VALIDATION_ERROR');
        q.criteria = change.criteria;
        q.source = 'FACULTY';
      }
      setRubricStatus(String(params.id), 'READY');
      return ok({ rubric: rubricOf(String(params.id)) });
    }),
    http.post(apiUrl('/evaluations/batches/:id/start'), async ({ request, params }) => {
      await record(request, 'none');
      if (state.batches.find((b) => b.id === params.id)?.rubricStatus !== 'READY') {
        return fail(409, 'RUBRIC_NOT_READY');
      }
      const uploaded = state.sheets.filter(
        (s) => s.batchId === params.id && s.status === 'UPLOADED',
      );
      for (const s of uploaded) s.status = 'QUEUED';
      return HttpResponse.json(
        { success: true, data: { queued: uploaded.length } },
        { status: 202 },
      );
    }),
    http.post(apiUrl('/evaluations/batches/:id/approve-all'), async ({ request, params }) => {
      await record(request, 'none');
      const done = state.sheets.filter((s) => s.batchId === params.id && s.status === 'EVALUATED');
      for (const s of done) s.status = 'APPROVED';
      return ok({ approved: done.length });
    }),
    http.get(apiUrl('/evaluations/sheets/:id'), ({ params }) => {
      const sheet = findSheet(params.id);
      return sheet ? ok({ sheet }) : fail(404, 'NOT_FOUND');
    }),
    http.get(
      apiUrl('/evaluations/sheets/:id/file'),
      () => new HttpResponse('%PDF-1.7 fake', { headers: { 'Content-Type': 'application/pdf' } }),
    ),
    http.patch(apiUrl('/evaluations/sheets/:id/results'), async ({ request, params }) => {
      const body = (await record(request)) as {
        results: { questionId: string; marksAwarded: number; feedback?: string }[];
      };
      const sheet = findSheet(params.id);
      if (!sheet) return fail(404, 'NOT_FOUND');
      for (const change of body.results) {
        const r = sheet.results.find((x) => x.questionId === change.questionId);
        if (!r) return fail(400, 'VALIDATION_ERROR');
        if (r.source === 'AI') r.aiMarks = r.marksAwarded;
        r.marksAwarded = change.marksAwarded;
        if (change.feedback) r.feedback = change.feedback;
        r.source = 'FACULTY';
      }
      sheet.events.push({
        id: nextId(),
        action: 'OVERRIDE',
        actorId: options.currentUser().id,
        details: {},
        createdAt: now(),
      });
      touch(sheet);
      return ok({ sheet });
    }),
    http.post(apiUrl('/evaluations/sheets/:id/:action'), async ({ request, params }) => {
      const body = (await record(request)) as { comment?: string } | null;
      const sheet = findSheet(params.id);
      if (!sheet) return fail(404, 'NOT_FOUND');
      const action = String(params.action);
      const reviewable = sheet.status === 'EVALUATED' || sheet.status === 'NEEDS_REVIEW';
      if (action === 'approve' || action === 'reject') {
        if (!reviewable) return fail(409, 'INVALID_STATE_TRANSITION');
        if (action === 'reject' && !body?.comment) return fail(400, 'VALIDATION_ERROR');
        sheet.status = action === 'approve' ? 'APPROVED' : 'REJECTED';
        sheet.events.push({
          id: nextId(),
          action: action === 'approve' ? 'APPROVE' : 'REJECT',
          actorId: options.currentUser().id,
          details: { comment: body?.comment },
          createdAt: now(),
        });
      } else if (action === 'retry') {
        sheet.status = 'QUEUED';
        sheet.results = [];
        sheet.totalMarks = null;
      } else {
        return fail(404, 'NOT_FOUND');
      }
      touch(sheet);
      return ok({ sheet });
    }),
  ];

  return { state, handlers, addBatch, addSheet, setRubricStatus };
}

/** A progress connector that tests drive by hand (no sockets). */
export function createFakeProgress() {
  const listeners = new Set<(e: EvaluationProgressEvent) => void>();
  const connector: ProgressConnector = ({ onEvent, onStatus }) => {
    listeners.add(onEvent);
    queueMicrotask(() => {
      onStatus(true);
    });
    return {
      close: () => {
        listeners.delete(onEvent);
      },
    };
  };
  return {
    connector,
    emit: (event: EvaluationProgressEvent) => {
      for (const listener of listeners) listener(event);
    },
  };
}
