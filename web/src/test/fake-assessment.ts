import type {
  ModerationAction,
  PaperDetail,
  PaperStatus,
  PublicUser,
  Question,
} from '@yoursarthi/contracts';
import { HttpResponse } from 'msw';
import { http } from 'msw/http';
import { apiUrl, fail, ok } from './msw';

const now = () => new Date().toISOString();

/**
 * A small in-memory Assessment Service for page tests. It mirrors the real service's rules that
 * the UI depends on (editable states, four-eyes moderation, required comments), not every check.
 */
export function createFakeAssessment(options: { currentUser: () => PublicUser }) {
  const state = {
    questions: [] as Question[],
    papers: [] as PaperDetail[],
    requests: [] as { method: string; path: string; body: unknown }[],
  };
  let serial = 0;
  const nextId = () => `00000000-0000-4000-8000-${String(++serial).padStart(12, '0')}`;

  function addQuestion(fields: Partial<Question> = {}): Question {
    const q: Question = {
      id: nextId(),
      courseCode: 'CS816',
      coCode: 'CO1',
      text: 'What is a readiness probe?',
      maxMarks: 4,
      bloomLevel: 'L2',
      difficulty: 'EASY',
      modelAnswer: 'A check that gates traffic.',
      rubric: [],
      createdBy: options.currentUser().id,
      createdAt: now(),
      updatedAt: now(),
      ...fields,
    };
    state.questions.unshift(q);
    return q;
  }

  function addPaper(fields: Partial<PaperDetail> = {}): PaperDetail {
    const paper: PaperDetail = {
      id: nextId(),
      title: 'DevOps mid-term',
      courseCode: 'CS816',
      instructions: '',
      durationMinutes: 90,
      status: 'DRAFT',
      questionCount: 0,
      totalMarks: 0,
      createdBy: options.currentUser().id,
      createdAt: now(),
      updatedAt: now(),
      submittedAt: null,
      decidedAt: null,
      decidedBy: null,
      questions: [],
      events: [
        {
          id: nextId(),
          action: 'CREATE',
          fromStatus: null,
          toStatus: 'DRAFT',
          actorId: options.currentUser().id,
          comment: null,
          createdAt: now(),
        },
      ],
      ...fields,
    };
    paper.questionCount = paper.questions.length;
    paper.totalMarks = paper.questions.reduce((t, q) => t + q.maxMarks, 0);
    state.papers.unshift(paper);
    return paper;
  }

  const findPaper = (id: unknown) => state.papers.find((p) => p.id === id);
  const record = async (request: Request) => {
    const url = new URL(request.url);
    const body: unknown =
      request.method === 'GET' || request.method === 'DELETE'
        ? null
        : await request.json().catch(() => null);
    state.requests.push({ method: request.method, path: url.pathname + url.search, body });
    return body;
  };

  const transitions: Record<
    string,
    {
      from: PaperStatus[];
      to: PaperStatus;
      action: ModerationAction;
      moderator: boolean;
      comment: boolean;
    }
  > = {
    submit: {
      from: ['DRAFT', 'CHANGES_REQUESTED'],
      to: 'SUBMITTED',
      action: 'SUBMIT',
      moderator: false,
      comment: false,
    },
    approve: {
      from: ['SUBMITTED'],
      to: 'APPROVED',
      action: 'APPROVE',
      moderator: true,
      comment: false,
    },
    'request-changes': {
      from: ['SUBMITTED'],
      to: 'CHANGES_REQUESTED',
      action: 'REQUEST_CHANGES',
      moderator: true,
      comment: true,
    },
    reject: {
      from: ['SUBMITTED'],
      to: 'REJECTED',
      action: 'REJECT',
      moderator: true,
      comment: true,
    },
  };

  const handlers = [
    http.get(apiUrl('/assessment/questions'), async ({ request }) => {
      await record(request);
      const params = new URL(request.url).searchParams;
      const course = params.get('courseCode');
      const list = state.questions.filter((q) => !course || q.courseCode === course);
      return ok({
        questions: list,
        pagination: { page: 1, pageSize: 20, total: list.length, totalPages: 1 },
      });
    }),
    http.post(apiUrl('/assessment/questions'), async ({ request }) => {
      const body = (await record(request)) as Omit<
        Question,
        'id' | 'createdBy' | 'createdAt' | 'updatedAt'
      >;
      const sum = body.rubric.reduce((t, c) => t + c.marks, 0);
      if (body.rubric.length > 0 && sum !== body.maxMarks) {
        return HttpResponse.json(
          {
            success: false,
            error: {
              code: 'VALIDATION_ERROR',
              message: 'Request validation failed',
              details: [
                {
                  path: 'rubric',
                  message: `criteria add up to ${sum} marks but the question is worth ${body.maxMarks}`,
                },
              ],
            },
          },
          { status: 400 },
        );
      }
      return HttpResponse.json(
        { success: true, data: { question: addQuestion(body) } },
        { status: 201 },
      );
    }),
    http.get(apiUrl('/assessment/questions/:id'), ({ params }) => {
      const q = state.questions.find((x) => x.id === params.id);
      return q ? ok({ question: q }) : fail(404, 'NOT_FOUND');
    }),

    http.get(apiUrl('/assessment/papers'), async ({ request }) => {
      await record(request);
      const params = new URL(request.url).searchParams;
      const me = options.currentUser().id;
      let list = state.papers;
      if (params.get('awaitingMyReview') === 'true')
        list = list.filter((p) => p.status === 'SUBMITTED' && p.createdBy !== me);
      if (params.get('mine') === 'true') list = list.filter((p) => p.createdBy === me);
      const status = params.get('status');
      if (status) list = list.filter((p) => p.status === status);
      const summaries = list.map(({ questions: _q, events: _e, ...summary }) => summary);
      return ok({
        papers: summaries,
        pagination: { page: 1, pageSize: 20, total: list.length, totalPages: 1 },
      });
    }),
    http.post(apiUrl('/assessment/papers'), async ({ request }) => {
      const body = (await record(request)) as {
        title: string;
        courseCode: string;
        durationMinutes: number | null;
      };
      return HttpResponse.json({ success: true, data: { paper: addPaper(body) } }, { status: 201 });
    }),
    http.get(apiUrl('/assessment/papers/:id'), ({ params }) => {
      const paper = findPaper(params.id);
      return paper ? ok({ paper }) : fail(404, 'NOT_FOUND');
    }),
    http.put(apiUrl('/assessment/papers/:id/questions'), async ({ request, params }) => {
      const body = (await record(request)) as { questionIds: string[] };
      const paper = findPaper(params.id);
      if (!paper) return fail(404, 'NOT_FOUND');
      paper.questions = body.questionIds.map((id, i) => {
        const q = state.questions.find((x) => x.id === id);
        if (!q) throw new Error(`unknown question ${id}`);
        return {
          questionId: q.id,
          position: i + 1,
          text: q.text,
          maxMarks: q.maxMarks,
          coCode: q.coCode,
          bloomLevel: q.bloomLevel,
          difficulty: q.difficulty,
          modelAnswer: q.modelAnswer,
          rubric: q.rubric,
        };
      });
      paper.questionCount = paper.questions.length;
      paper.totalMarks = paper.questions.reduce((t, q) => t + q.maxMarks, 0);
      return ok({ paper });
    }),
    http.post(apiUrl('/assessment/papers/:id/:action'), async ({ request, params }) => {
      const body = ((await record(request)) ?? {}) as { comment?: string };
      const paper = findPaper(params.id);
      const rule = transitions[String(params.action)];
      if (!paper || !rule) return fail(404, 'NOT_FOUND');
      const me = options.currentUser().id;
      if (rule.moderator && paper.createdBy === me) return fail(403, 'FORBIDDEN');
      if (!rule.from.includes(paper.status))
        return fail(409, 'INVALID_STATE_TRANSITION', `Cannot do that to a ${paper.status} paper`);
      if (rule.comment && !body.comment) return fail(400, 'VALIDATION_ERROR');
      paper.events.push({
        id: nextId(),
        action: rule.action,
        fromStatus: paper.status,
        toStatus: rule.to,
        actorId: me,
        comment: body.comment ?? null,
        createdAt: now(),
      });
      paper.status = rule.to;
      return ok({ paper });
    }),
  ];

  return { state, handlers, addQuestion, addPaper };
}
