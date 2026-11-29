import {
  ErrorCode,
  PaperStatus,
  Role,
  type Pagination,
  type Question,
} from '@yoursarthi/contracts';
import { AppError, isForeignKeyViolation, withTransaction, type Pool } from '@yoursarthi/common';
import type { Actor } from '../domain/moderation.js';
import {
  deleteQuestion,
  findQuestion,
  insertQuestion,
  listQuestions,
  paperStatusesUsingQuestion,
  updateQuestion,
} from '../repositories/questions.repository.js';
import type { ListQuestionsQuery, QuestionInput } from '../validators/assessment.validators.js';

export interface QuestionsService {
  create(actor: Actor, input: QuestionInput): Promise<Question>;
  get(id: string): Promise<Question>;
  update(actor: Actor, id: string, input: QuestionInput): Promise<Question>;
  remove(actor: Actor, id: string): Promise<void>;
  list(
    actor: Actor,
    query: ListQuestionsQuery,
  ): Promise<{ questions: Question[]; pagination: Pagination }>;
}

const notFound = () => new AppError(404, ErrorCode.NOT_FOUND, 'Question not found');

function assertOwner(actor: Actor, question: Question): void {
  if (actor.role !== Role.ADMIN && actor.id !== question.createdBy) {
    throw new AppError(403, ErrorCode.FORBIDDEN, 'Only the question’s author can change it');
  }
}

export function createQuestionsService(deps: { pool: Pool }): QuestionsService {
  const { pool } = deps;

  return {
    create: (actor, input) => insertQuestion(pool, input, actor.id),

    async get(id) {
      const question = await findQuestion(pool, id);
      if (!question) throw notFound();
      return question;
    },

    update(actor, id, input) {
      return withTransaction(pool, async (tx) => {
        // Row lock: a paper submission that includes this question waits for us (or we for it).
        const existing = await findQuestion(tx, id, { forUpdate: true });
        if (!existing) throw notFound();
        assertOwner(actor, existing);

        const statuses = await paperStatusesUsingQuestion(tx, id);
        // A moderator must review exactly what was submitted, so questions of a paper under
        // review are frozen until the moderator decides.
        if (statuses.includes(PaperStatus.SUBMITTED)) {
          throw new AppError(
            409,
            ErrorCode.RESOURCE_IN_USE,
            'This question is part of a paper awaiting moderation and cannot be edited now',
          );
        }
        if (input.courseCode !== existing.courseCode && statuses.length > 0) {
          throw new AppError(
            409,
            ErrorCode.RESOURCE_IN_USE,
            'The course of a question that is used in a paper cannot be changed',
          );
        }

        const updated = await updateQuestion(tx, id, input);
        if (!updated) throw notFound();
        return updated;
      });
    },

    async remove(actor, id) {
      const existing = await findQuestion(pool, id);
      if (!existing) throw notFound();
      assertOwner(actor, existing);
      try {
        await deleteQuestion(pool, id);
      } catch (error) {
        if (isForeignKeyViolation(error)) {
          throw new AppError(
            409,
            ErrorCode.RESOURCE_IN_USE,
            'This question is used in a paper. Remove it from every paper first.',
            { cause: error },
          );
        }
        throw error;
      }
    },

    async list(actor, query) {
      const { questions, total } = await listQuestions(pool, { ...query, callerId: actor.id });
      return {
        questions,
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
