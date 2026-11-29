import {
  ErrorCode,
  ModerationAction,
  PaperStatus,
  type Pagination,
  type PaperDetail,
  type PaperSnapshot,
  type PaperSummary,
} from '@yoursarthi/contracts';
import { AppError, validationError, withTransaction, type Db, type Pool } from '@yoursarthi/common';
import {
  assertCanEdit,
  isAuthorOrAdmin,
  planTransition,
  type Actor,
  type WorkflowAction,
} from '../domain/moderation.js';
import {
  changeStatus,
  deletePaper,
  findModerationEvents,
  findPaper,
  findPaperQuestions,
  findSnapshot,
  insertModerationEvent,
  insertPaper,
  listPapers,
  replacePaperQuestions,
  updatePaperFields,
} from '../repositories/papers.repository.js';
import { findQuestionsByIds } from '../repositories/questions.repository.js';
import type {
  CreatePaperInput,
  ListPapersQuery,
  UpdatePaperInput,
} from '../validators/assessment.validators.js';

export interface PapersService {
  create(actor: Actor, input: CreatePaperInput): Promise<PaperDetail>;
  get(id: string): Promise<PaperDetail>;
  update(actor: Actor, id: string, input: UpdatePaperInput): Promise<PaperDetail>;
  setQuestions(actor: Actor, id: string, questionIds: string[]): Promise<PaperDetail>;
  remove(actor: Actor, id: string): Promise<void>;
  transition(
    action: WorkflowAction,
    actor: Actor,
    id: string,
    comment: string | undefined,
  ): Promise<PaperDetail>;
  snapshot(id: string): Promise<PaperSnapshot>;
  list(
    actor: Actor,
    query: ListPapersQuery,
  ): Promise<{ papers: PaperSummary[]; pagination: Pagination }>;
}

const notFound = () => new AppError(404, ErrorCode.NOT_FOUND, 'Paper not found');

/** Lowest common denominator of the marks: 0.5 steps, so sums stay exact with one decimal. */
const sumMarks = (marks: number[]) => Math.round(marks.reduce((a, b) => a + b, 0) * 10) / 10;

async function lockPaper(db: Db, id: string): Promise<PaperSummary> {
  const paper = await findPaper(db, id, { forUpdate: true });
  if (!paper) throw notFound();
  return paper;
}

async function loadDetail(db: Db, id: string): Promise<PaperDetail> {
  const paper = await findPaper(db, id);
  if (!paper) throw notFound();
  const snapshot = paper.status === PaperStatus.APPROVED ? await findSnapshot(db, id) : null;
  const [questions, events] = await Promise.all([
    snapshot ? Promise.resolve(snapshot.questions) : findPaperQuestions(db, id),
    findModerationEvents(db, id),
  ]);
  return { ...paper, questions, events };
}

export function createPapersService(deps: { pool: Pool }): PapersService {
  const { pool } = deps;

  return {
    async create(actor, input) {
      const id = await withTransaction(pool, async (tx) => {
        const paperId = await insertPaper(tx, input, actor.id);
        await insertModerationEvent(tx, {
          paperId,
          action: ModerationAction.CREATE,
          from: null,
          to: PaperStatus.DRAFT,
          actorId: actor.id,
          comment: null,
        });
        return paperId;
      });
      return loadDetail(pool, id);
    },

    get: (id) => loadDetail(pool, id),

    async update(actor, id, input) {
      await withTransaction(pool, async (tx) => {
        const paper = await lockPaper(tx, id);
        assertCanEdit(actor, paper);
        await updatePaperFields(tx, id, input);
      });
      return loadDetail(pool, id);
    },

    async setQuestions(actor, id, questionIds) {
      await withTransaction(pool, async (tx) => {
        const paper = await lockPaper(tx, id);
        assertCanEdit(actor, paper);

        const found = new Map((await findQuestionsByIds(tx, questionIds)).map((q) => [q.id, q]));
        const issues = questionIds.flatMap((qid, i) => {
          const question = found.get(qid);
          if (!question) return [{ path: `questionIds.${i}`, message: 'question does not exist' }];
          if (question.courseCode !== paper.courseCode) {
            return [
              {
                path: `questionIds.${i}`,
                message: `belongs to course ${question.courseCode}, not ${paper.courseCode}`,
              },
            ];
          }
          return [];
        });
        if (issues.length > 0) throw validationError('Some questions cannot be used', issues);

        await replacePaperQuestions(tx, id, questionIds);
      });
      return loadDetail(pool, id);
    },

    async remove(actor, id) {
      await withTransaction(pool, async (tx) => {
        const paper = await lockPaper(tx, id);
        if (!isAuthorOrAdmin(actor, paper)) {
          throw new AppError(403, ErrorCode.FORBIDDEN, 'Only the paper’s author can delete it');
        }
        // Once submitted, a paper is part of the moderation record and is kept.
        if (paper.status !== PaperStatus.DRAFT || paper.submittedAt !== null) {
          throw new AppError(
            409,
            ErrorCode.INVALID_STATE_TRANSITION,
            'Only drafts that were never submitted can be deleted',
          );
        }
        await deletePaper(tx, id);
      });
    },

    async transition(action, actor, id, comment) {
      await withTransaction(pool, async (tx) => {
        // The paper row lock serialises all workflow actions on this paper; the share lock on
        // its questions stops them being edited while we freeze them.
        const paper = await lockPaper(tx, id);
        const questions = await findPaperQuestions(tx, id, { lock: true });
        const to = planTransition(
          action,
          actor,
          { ...paper, questionCount: questions.length },
          comment,
        );

        const snapshot: PaperSnapshot | undefined =
          to === PaperStatus.APPROVED
            ? {
                paperId: paper.id,
                title: paper.title,
                courseCode: paper.courseCode,
                instructions: paper.instructions,
                totalMarks: sumMarks(questions.map((q) => q.maxMarks)),
                approvedAt: new Date().toISOString(),
                approvedBy: actor.id,
                questions,
              }
            : undefined;

        const changed = await changeStatus(tx, {
          paperId: id,
          from: paper.status,
          to,
          actorId: actor.id,
          kind: action === 'SUBMIT' ? 'submission' : 'decision',
          ...(snapshot && { snapshot }),
        });
        // Cannot happen while we hold the row lock; guards against future refactors.
        if (!changed) throw new Error('paper status changed despite the row lock');

        await insertModerationEvent(tx, {
          paperId: id,
          action,
          from: paper.status,
          to,
          actorId: actor.id,
          comment: comment?.trim() ? comment.trim() : null,
        });
      });
      return loadDetail(pool, id);
    },

    async snapshot(id) {
      const paper = await findPaper(pool, id);
      if (!paper) throw notFound();
      const snapshot = paper.status === PaperStatus.APPROVED ? await findSnapshot(pool, id) : null;
      if (!snapshot) {
        throw new AppError(
          409,
          ErrorCode.PAPER_NOT_APPROVED,
          'Only approved papers can be used for evaluation',
          { details: { status: paper.status } },
        );
      }
      return snapshot;
    },

    async list(actor, query) {
      const reviewInbox = query.awaitingMyReview === true;
      const { papers, total } = await listPapers(pool, {
        page: query.page,
        pageSize: query.pageSize,
        status: reviewInbox ? PaperStatus.SUBMITTED : query.status,
        courseCode: query.courseCode,
        createdBy: query.mine === true ? actor.id : undefined,
        // Four-eyes: your own papers never appear in your review inbox.
        notCreatedBy: reviewInbox ? actor.id : undefined,
      });
      return {
        papers,
        pagination: {
          page: query.page,
          pageSize: query.pageSize,
          total,
          totalPages: Math.ceil(total / query.pageSize),
        },
      };
    },
  };
}
