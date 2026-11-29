import {
  authenticate,
  authorizeRoles,
  noStore,
  requireAuth,
  sendSuccess,
  uuidParam,
  validateBody,
  validatedBody,
  validatedQuery,
  validateQuery,
  type AccessTokenVerifier,
} from '@yoursarthi/common';
import { Role } from '@yoursarthi/contracts';
import { Router, type Request } from 'express';
import type { Actor, WorkflowAction } from '../domain/moderation.js';
import type { PapersService } from '../services/papers.service.js';
import type { QuestionsService } from '../services/questions.service.js';
import {
  createPaperSchema,
  listPapersQuerySchema,
  listQuestionsQuerySchema,
  moderationSchema,
  questionInputSchema,
  setPaperQuestionsSchema,
  updatePaperSchema,
} from '../validators/assessment.validators.js';

export interface AssessmentRouterDependencies {
  accessTokenVerifier: AccessTokenVerifier;
  questionsService: QuestionsService;
  papersService: PapersService;
}

const actorOf = (req: Request): Actor => {
  const { sub, role } = requireAuth(req);
  return { id: sub, role };
};

/**
 * Versioned API, mounted at /api/v1/assessment. Everything is staff-only: questions carry model
 * answers and rubrics, which students must never see.
 */
export function createAssessmentRouter(deps: AssessmentRouterDependencies): Router {
  const { questionsService: questions, papersService: papers } = deps;
  const router = Router();

  router.use(noStore);
  router.use(authenticate(deps.accessTokenVerifier));
  router.use(authorizeRoles(Role.ADMIN, Role.FACULTY));

  // ── Question bank ──────────────────────────────────────────────────────────

  router.get('/questions', validateQuery(listQuestionsQuerySchema), async (req, res) => {
    sendSuccess(
      res,
      200,
      await questions.list(actorOf(req), validatedQuery(res, listQuestionsQuerySchema)),
    );
  });

  router.post('/questions', validateBody(questionInputSchema), async (req, res) => {
    const question = await questions.create(
      actorOf(req),
      validatedBody(req.body, questionInputSchema),
    );
    sendSuccess(res, 201, { question }, 'Question created');
  });

  router.get('/questions/:id', async (req, res) => {
    sendSuccess(res, 200, { question: await questions.get(uuidParam(req.params.id, 'Question')) });
  });

  router.put('/questions/:id', validateBody(questionInputSchema), async (req, res) => {
    const question = await questions.update(
      actorOf(req),
      uuidParam(req.params.id, 'Question'),
      validatedBody(req.body, questionInputSchema),
    );
    sendSuccess(res, 200, { question }, 'Question updated');
  });

  router.delete('/questions/:id', async (req, res) => {
    await questions.remove(actorOf(req), uuidParam(req.params.id, 'Question'));
    sendSuccess(res, 200, null, 'Question deleted');
  });

  // ── Question papers ────────────────────────────────────────────────────────

  router.get('/papers', validateQuery(listPapersQuerySchema), async (req, res) => {
    sendSuccess(
      res,
      200,
      await papers.list(actorOf(req), validatedQuery(res, listPapersQuerySchema)),
    );
  });

  router.post('/papers', validateBody(createPaperSchema), async (req, res) => {
    const paper = await papers.create(actorOf(req), validatedBody(req.body, createPaperSchema));
    sendSuccess(res, 201, { paper }, 'Paper created');
  });

  router.get('/papers/:id', async (req, res) => {
    sendSuccess(res, 200, { paper: await papers.get(uuidParam(req.params.id, 'Paper')) });
  });

  router.patch('/papers/:id', validateBody(updatePaperSchema), async (req, res) => {
    const paper = await papers.update(
      actorOf(req),
      uuidParam(req.params.id, 'Paper'),
      validatedBody(req.body, updatePaperSchema),
    );
    sendSuccess(res, 200, { paper }, 'Paper updated');
  });

  router.delete('/papers/:id', async (req, res) => {
    await papers.remove(actorOf(req), uuidParam(req.params.id, 'Paper'));
    sendSuccess(res, 200, null, 'Paper deleted');
  });

  router.put('/papers/:id/questions', validateBody(setPaperQuestionsSchema), async (req, res) => {
    const paper = await papers.setQuestions(
      actorOf(req),
      uuidParam(req.params.id, 'Paper'),
      validatedBody(req.body, setPaperQuestionsSchema).questionIds,
    );
    sendSuccess(res, 200, { paper }, 'Paper questions updated');
  });

  /** The immutable content of an approved paper; used by the Evaluation Service. */
  router.get('/papers/:id/snapshot', async (req, res) => {
    sendSuccess(res, 200, { snapshot: await papers.snapshot(uuidParam(req.params.id, 'Paper')) });
  });

  // ── Moderation workflow ────────────────────────────────────────────────────

  const workflow: [path: string, action: WorkflowAction, message: string][] = [
    ['submit', 'SUBMIT', 'Paper submitted for moderation'],
    ['approve', 'APPROVE', 'Paper approved'],
    ['request-changes', 'REQUEST_CHANGES', 'Changes requested'],
    ['reject', 'REJECT', 'Paper rejected'],
  ];
  for (const [path, action, message] of workflow) {
    router.post(`/papers/:id/${path}`, validateBody(moderationSchema), async (req, res) => {
      const paper = await papers.transition(
        action,
        actorOf(req),
        uuidParam(req.params.id, 'Paper'),
        validatedBody(req.body, moderationSchema).comment,
      );
      sendSuccess(res, 200, { paper }, message);
    });
  }

  return router;
}
