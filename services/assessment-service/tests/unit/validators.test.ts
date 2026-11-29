import { describe, expect, it } from 'vitest';
import { ConfigError } from '@yoursarthi/common';
import { parseConfig } from '../../src/config/env.js';
import {
  createPaperSchema,
  listQuestionsQuerySchema,
  questionInputSchema,
  setPaperQuestionsSchema,
} from '../../src/validators/assessment.validators.js';
import { validEnv } from '../helpers/app.js';

const question = {
  courseCode: 'cs816',
  coCode: 'co2',
  text: 'Explain blue-green deployment.',
  maxMarks: 5,
  bloomLevel: 'L2',
  difficulty: 'MEDIUM',
  modelAnswer: 'Two identical environments; switch traffic at once.',
  rubric: [
    { criterion: 'Defines both environments', marks: 2 },
    { criterion: 'Explains the switch and rollback', marks: 3 },
  ],
};

describe('questionInputSchema', () => {
  it('accepts a valid question and normalises codes to upper case', () => {
    const parsed = questionInputSchema.parse(question);
    expect(parsed).toMatchObject({ courseCode: 'CS816', coCode: 'CO2', maxMarks: 5 });
  });

  it('defaults the model answer and rubric', () => {
    const { modelAnswer: _m, rubric: _r, ...minimal } = question;
    expect(questionInputSchema.parse(minimal)).toMatchObject({ modelAnswer: '', rubric: [] });
  });

  it.each([
    [{ maxMarks: 0 }, 'maxMarks'],
    [{ maxMarks: 2.25 }, 'maxMarks'],
    [{ maxMarks: 101 }, 'maxMarks'],
    [{ coCode: 'PO1' }, 'coCode'],
    [{ courseCode: 'c' }, 'courseCode'],
    [{ bloomLevel: 'L7' }, 'bloomLevel'],
    [{ difficulty: 'EXTREME' }, 'difficulty'],
    [{ text: '   ' }, 'text'],
    [{ rubric: [{ criterion: 'Only part', marks: 2 }] }, 'rubric'],
    [{ createdBy: 'someone-else' }, ''],
  ])('rejects %o', (patch, path) => {
    const result = questionInputSchema.safeParse({ ...question, ...patch });
    expect(result.success).toBe(false);
    if (path) expect(result.error?.issues.map((i) => i.path.join('.'))).toContain(path);
  });

  it('explains a rubric that does not add up', () => {
    const result = questionInputSchema.safeParse({
      ...question,
      rubric: [{ criterion: 'A', marks: 1 }],
    });
    expect(result.error?.issues[0]?.message).toBe(
      'criteria add up to 1 marks but the question is worth 5',
    );
  });
});

describe('list and paper schemas', () => {
  it('coerces paging and booleans in the question list query', () => {
    expect(listQuestionsQuerySchema.parse({ page: '2', mine: 'true' })).toMatchObject({
      page: 2,
      pageSize: 20,
      mine: true,
    });
    expect(listQuestionsQuerySchema.safeParse({ sort: 'text' }).success).toBe(false);
    expect(listQuestionsQuerySchema.safeParse({ mine: 'yes' }).success).toBe(false);
  });

  it('defaults a new paper’s optional fields', () => {
    expect(createPaperSchema.parse({ title: 'Mid-term', courseCode: 'cs816' })).toEqual({
      title: 'Mid-term',
      courseCode: 'CS816',
      instructions: '',
      durationMinutes: null,
    });
  });

  it('rejects duplicate question ids in a paper', () => {
    const id = '7b3c1f0e-8a7d-4e57-9c39-3f1f7a1b2c3d';
    expect(setPaperQuestionsSchema.safeParse({ questionIds: [id, id] }).success).toBe(false);
    expect(setPaperQuestionsSchema.safeParse({ questionIds: ['not-a-uuid'] }).success).toBe(false);
  });
});

describe('parseConfig', () => {
  it('parses a valid environment', () => {
    const config = parseConfig(validEnv({ PORT: '5002' }));
    expect(config.port).toBe(5002);
    expect(config.auth.jwksUrl.href).toBe('http://localhost:4001/.well-known/jwks.json');
  });

  it.each(['JWT_ISSUER', 'IDENTITY_JWKS_URL', 'DATABASE_URL'])('requires %s', (key) => {
    expect(() => parseConfig(validEnv({ [key]: undefined }))).toThrow(ConfigError);
  });

  it('rejects a JWKS URL that is not HTTP(S)', () => {
    expect(() => parseConfig(validEnv({ IDENTITY_JWKS_URL: 'file:///etc/keys' }))).toThrow(
      /IDENTITY_JWKS_URL/,
    );
  });
});
