import { randomUUID } from 'node:crypto';
import { AppError } from '@yoursarthi/common';
import { PaperStatus, type Role } from '@yoursarthi/contracts';
import { describe, expect, it } from 'vitest';
import {
  canEdit,
  canModerate,
  planTransition,
  TRANSITIONS,
  type PaperState,
  type WorkflowAction,
} from '../../src/domain/moderation.js';

const author = { id: randomUUID(), role: 'FACULTY' as Role };
const colleague = { id: randomUUID(), role: 'FACULTY' as Role };
const admin = { id: randomUUID(), role: 'ADMIN' as Role };
const student = { id: randomUUID(), role: 'STUDENT' as Role };

const paper = (status: PaperStatus, questionCount = 3): PaperState => ({
  status,
  createdBy: author.id,
  questionCount,
});

function errorOf(fn: () => unknown): AppError {
  try {
    fn();
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  throw new Error('expected an AppError');
}

describe('moderation state machine', () => {
  it.each([
    ['SUBMIT', PaperStatus.DRAFT, author, PaperStatus.SUBMITTED],
    ['SUBMIT', PaperStatus.CHANGES_REQUESTED, author, PaperStatus.SUBMITTED],
    ['SUBMIT', PaperStatus.DRAFT, admin, PaperStatus.SUBMITTED],
    ['APPROVE', PaperStatus.SUBMITTED, colleague, PaperStatus.APPROVED],
    ['APPROVE', PaperStatus.SUBMITTED, admin, PaperStatus.APPROVED],
    ['REQUEST_CHANGES', PaperStatus.SUBMITTED, colleague, PaperStatus.CHANGES_REQUESTED],
    ['REJECT', PaperStatus.SUBMITTED, admin, PaperStatus.REJECTED],
  ] as const)('%s from %s by %o goes to %s', (action, from, actor, to) => {
    expect(planTransition(action, actor, paper(from), 'looks fine')).toBe(to);
  });

  // Every (action, status) pair that is not in the table must be refused with 409.
  const allStatuses = Object.values(PaperStatus);
  const illegal = (Object.keys(TRANSITIONS) as WorkflowAction[]).flatMap((action) =>
    allStatuses
      .filter((status) => !TRANSITIONS[action].from.includes(status))
      .map((status) => [action, status] as const),
  );

  it.each(illegal)('refuses %s from %s with 409 INVALID_STATE_TRANSITION', (action, status) => {
    const actor = TRANSITIONS[action].by === 'author' ? author : colleague;
    const error = errorOf(() => planTransition(action, actor, paper(status), 'comment'));
    expect(error.status).toBe(409);
    expect(error.code).toBe('INVALID_STATE_TRANSITION');
  });

  it('approved and rejected papers are final', () => {
    for (const action of Object.keys(TRANSITIONS) as WorkflowAction[]) {
      expect(TRANSITIONS[action].from).not.toContain(PaperStatus.APPROVED);
      expect(TRANSITIONS[action].from).not.toContain(PaperStatus.REJECTED);
    }
  });

  it('refuses to submit an empty paper', () => {
    const error = errorOf(() =>
      planTransition('SUBMIT', author, paper(PaperStatus.DRAFT, 0), undefined),
    );
    expect(error.code).toBe('INVALID_STATE_TRANSITION');
  });

  it.each(['REQUEST_CHANGES', 'REJECT'] as const)('%s requires a comment', (action) => {
    for (const comment of [undefined, '', '   ']) {
      const error = errorOf(() =>
        planTransition(action, colleague, paper(PaperStatus.SUBMITTED), comment),
      );
      expect(error.status).toBe(400);
      expect(error.code).toBe('VALIDATION_ERROR');
    }
  });

  it('approving does not need a comment', () => {
    expect(planTransition('APPROVE', colleague, paper(PaperStatus.SUBMITTED), undefined)).toBe(
      PaperStatus.APPROVED,
    );
  });
});

describe('four-eyes principle', () => {
  const authorAsAdmin: { id: string; role: Role } = { ...author, role: 'ADMIN' };
  it.each([author, authorAsAdmin])('nobody moderates their own paper (%o)', (actor) => {
    expect(canModerate(actor, paper(PaperStatus.SUBMITTED))).toBe(false);
    const error = errorOf(() =>
      planTransition('APPROVE', actor, paper(PaperStatus.SUBMITTED), undefined),
    );
    expect(error.status).toBe(403);
    expect(error.message).toMatch(/you created/);
  });

  it('students never moderate', () => {
    expect(canModerate(student, paper(PaperStatus.SUBMITTED))).toBe(false);
  });

  it('checks permission before state, so outsiders learn nothing about the paper', () => {
    const error = errorOf(() =>
      planTransition('SUBMIT', colleague, paper(PaperStatus.APPROVED), undefined),
    );
    expect(error.status).toBe(403);
  });
});

describe('canEdit', () => {
  it.each([
    [PaperStatus.DRAFT, true],
    [PaperStatus.CHANGES_REQUESTED, true],
    [PaperStatus.SUBMITTED, false],
    [PaperStatus.APPROVED, false],
    [PaperStatus.REJECTED, false],
  ] as const)('author may edit a %s paper: %s', (status, expected) => {
    expect(canEdit(author, paper(status))).toBe(expected);
  });

  it('admins may edit, other faculty may not', () => {
    expect(canEdit(admin, paper(PaperStatus.DRAFT))).toBe(true);
    expect(canEdit(colleague, paper(PaperStatus.DRAFT))).toBe(false);
  });
});
