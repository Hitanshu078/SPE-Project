import { BloomLevel, Difficulty, PaperStatus } from '@yoursarthi/contracts';
import { z } from 'zod';

export const MAX_PAGE_SIZE = 100;
export const MAX_QUESTIONS_PER_PAPER = 100;

const noControlChars = /^[^\p{Cc}]*$/u;
/** Like noControlChars, but allows line breaks and tabs in long text. */
const noControlCharsExceptWhitespace = /^(?:[^\p{Cc}]|[\n\r\t])*$/u;

const text = (max: number) =>
  z
    .string({ error: 'is required' })
    .trim()
    .max(max, `must be at most ${max} characters`)
    .regex(noControlCharsExceptWhitespace, 'must not contain control characters');

const requiredText = (max: number) => text(max).min(1, 'must not be empty');

export const courseCodeSchema = z
  .string({ error: 'is required' })
  .trim()
  .toUpperCase()
  .regex(
    /^[A-Z0-9][A-Z0-9_-]{1,19}$/,
    'must be 2-20 letters, digits, "-" or "_" (for example CS816)',
  );

export const coCodeSchema = z
  .string({ error: 'is required' })
  .trim()
  .toUpperCase()
  .regex(/^CO[0-9]{1,2}$/, 'must look like CO1 … CO99');

/** Marks: steps of 0.5, so "half a mark" is expressible but floating-point noise is not. */
const marks = (min: number, max: number) =>
  z
    .number({ error: 'must be a number' })
    .min(min, `must be at least ${min}`)
    .max(max, `must be at most ${max}`)
    .refine((n) => Number.isInteger(n * 2), 'must be a multiple of 0.5');

const rubricCriterionSchema = z.strictObject({
  criterion: requiredText(300).regex(noControlChars, 'must be a single line'),
  marks: marks(0, 100),
});

/** Body of POST /questions and PUT /questions/:id (a full replacement). */
export const questionInputSchema = z
  .strictObject({
    courseCode: courseCodeSchema,
    coCode: coCodeSchema,
    text: requiredText(5000),
    maxMarks: marks(0.5, 100),
    bloomLevel: z.enum(Object.values(BloomLevel) as [BloomLevel, ...BloomLevel[]]),
    difficulty: z.enum(Object.values(Difficulty) as [Difficulty, ...Difficulty[]]),
    modelAnswer: text(10_000).default(''),
    rubric: z.array(rubricCriterionSchema).max(20, 'must have at most 20 criteria').default([]),
  })
  .superRefine((q, ctx) => {
    if (q.rubric.length === 0) return;
    const sum = q.rubric.reduce((total, c) => total + c.marks, 0);
    if (sum !== q.maxMarks) {
      ctx.addIssue({
        code: 'custom',
        path: ['rubric'],
        message: `criteria add up to ${sum} marks but the question is worth ${q.maxMarks}`,
      });
    }
  });

export type QuestionInput = z.infer<typeof questionInputSchema>;

const booleanQuery = z.enum(['true', 'false']).transform((v) => v === 'true');

const pagination = {
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(20),
};

/** Query of GET /questions. Strict: unknown parameters are rejected, not ignored. */
export const listQuestionsQuerySchema = z.strictObject({
  ...pagination,
  courseCode: courseCodeSchema.optional(),
  coCode: coCodeSchema.optional(),
  bloomLevel: z.enum(Object.values(BloomLevel) as [BloomLevel, ...BloomLevel[]]).optional(),
  difficulty: z.enum(Object.values(Difficulty) as [Difficulty, ...Difficulty[]]).optional(),
  search: z.string().trim().min(1).max(100).optional(),
  mine: booleanQuery.optional(),
});

export type ListQuestionsQuery = z.infer<typeof listQuestionsQuerySchema>;

const durationMinutes = z
  .number({ error: 'must be a number' })
  .int('must be a whole number')
  .min(1, 'must be at least 1')
  .max(600, 'must be at most 600')
  .nullable();

/** Body of POST /papers. */
export const createPaperSchema = z.strictObject({
  title: requiredText(200).regex(noControlChars, 'must be a single line'),
  courseCode: courseCodeSchema,
  instructions: text(5000).default(''),
  durationMinutes: durationMinutes.default(null),
});

export type CreatePaperInput = z.infer<typeof createPaperSchema>;

/** Body of PATCH /papers/:id. The course is fixed once a paper exists (its questions depend on it). */
export const updatePaperSchema = z
  .strictObject({
    title: requiredText(200).regex(noControlChars, 'must be a single line').optional(),
    instructions: text(5000).optional(),
    durationMinutes: durationMinutes.optional(),
  })
  .refine((body) => Object.keys(body).length > 0, 'provide at least one field to change');

export type UpdatePaperInput = z.infer<typeof updatePaperSchema>;

/** Body of PUT /papers/:id/questions: the complete, ordered list of question ids. */
export const setPaperQuestionsSchema = z.strictObject({
  questionIds: z
    .array(z.uuid({ error: 'must be a question id' }))
    .max(MAX_QUESTIONS_PER_PAPER, `a paper can have at most ${MAX_QUESTIONS_PER_PAPER} questions`)
    .refine((ids) => new Set(ids).size === ids.length, 'must not contain the same question twice'),
});

/** Body of the moderation actions. Whether the comment is required depends on the action. */
export const moderationSchema = z.strictObject({
  comment: text(2000).optional(),
});

/** Query of GET /papers. */
export const listPapersQuerySchema = z.strictObject({
  ...pagination,
  status: z.enum(Object.values(PaperStatus) as [PaperStatus, ...PaperStatus[]]).optional(),
  courseCode: courseCodeSchema.optional(),
  mine: booleanQuery.optional(),
  /** Submitted papers the caller may moderate (i.e. written by someone else). */
  awaitingMyReview: booleanQuery.optional(),
});

export type ListPapersQuery = z.infer<typeof listPapersQuerySchema>;
