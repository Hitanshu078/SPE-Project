import { ErrorCode, PaperStatus, Role, type ModerationAction } from '@yoursarthi/contracts';
import { AppError } from '@yoursarthi/common';

/** Who is acting, from the verified access token. */
export interface Actor {
  id: string;
  role: Role;
}

/** The moderation-relevant facts of a paper. */
export interface PaperState {
  status: PaperStatus;
  createdBy: string;
  questionCount: number;
}

export type WorkflowAction = Exclude<ModerationAction, 'CREATE'>;

interface TransitionRule {
  from: readonly PaperStatus[];
  to: PaperStatus;
  /** "author": the paper's creator (or an ADMIN). "moderator": anyone allowed to moderate it. */
  by: 'author' | 'moderator';
  commentRequired: boolean;
}

/**
 * The moderation state machine. Any action/state pair not listed here is illegal.
 * Kept as data so the rules can be read (and tested) in one place.
 */
export const TRANSITIONS: Readonly<Record<WorkflowAction, TransitionRule>> = {
  SUBMIT: {
    from: [PaperStatus.DRAFT, PaperStatus.CHANGES_REQUESTED],
    to: PaperStatus.SUBMITTED,
    by: 'author',
    commentRequired: false,
  },
  APPROVE: {
    from: [PaperStatus.SUBMITTED],
    to: PaperStatus.APPROVED,
    by: 'moderator',
    commentRequired: false,
  },
  REQUEST_CHANGES: {
    from: [PaperStatus.SUBMITTED],
    to: PaperStatus.CHANGES_REQUESTED,
    by: 'moderator',
    commentRequired: true,
  },
  REJECT: {
    from: [PaperStatus.SUBMITTED],
    to: PaperStatus.REJECTED,
    by: 'moderator',
    commentRequired: true,
  },
};

/** Statuses in which the paper's details and questions may change. */
export const EDITABLE_STATUSES: readonly PaperStatus[] = [
  PaperStatus.DRAFT,
  PaperStatus.CHANGES_REQUESTED,
];

/** The author, or an administrator acting on their behalf. */
export function isAuthorOrAdmin(actor: Actor, paper: Pick<PaperState, 'createdBy'>): boolean {
  return actor.role === Role.ADMIN || actor.id === paper.createdBy;
}

/**
 * Four-eyes principle: staff (ADMIN or FACULTY) may moderate any paper except their own. Even an
 * administrator cannot approve a paper they wrote.
 */
export function canModerate(actor: Actor, paper: Pick<PaperState, 'createdBy'>): boolean {
  return (actor.role === Role.ADMIN || actor.role === Role.FACULTY) && actor.id !== paper.createdBy;
}

export function canEdit(actor: Actor, paper: PaperState): boolean {
  return isAuthorOrAdmin(actor, paper) && EDITABLE_STATUSES.includes(paper.status);
}

/** Throws the right 403/409 unless `actor` may edit `paper` right now. */
export function assertCanEdit(actor: Actor, paper: PaperState): void {
  if (!isAuthorOrAdmin(actor, paper)) {
    throw new AppError(403, ErrorCode.FORBIDDEN, 'Only the paper’s author can change it');
  }
  if (!EDITABLE_STATUSES.includes(paper.status)) {
    throw new AppError(
      409,
      ErrorCode.INVALID_STATE_TRANSITION,
      `A ${paper.status} paper cannot be edited`,
    );
  }
}

/**
 * Checks that `actor` may perform `action` on `paper` with `comment`, and returns the target
 * status. Permission is checked before state, so a caller with no rights learns nothing about it.
 */
export function planTransition(
  action: WorkflowAction,
  actor: Actor,
  paper: PaperState,
  comment: string | undefined,
): PaperStatus {
  const rule = TRANSITIONS[action];

  if (rule.by === 'author' && !isAuthorOrAdmin(actor, paper)) {
    throw new AppError(403, ErrorCode.FORBIDDEN, 'Only the paper’s author can submit it');
  }
  if (rule.by === 'moderator' && !canModerate(actor, paper)) {
    throw new AppError(
      403,
      ErrorCode.FORBIDDEN,
      actor.id === paper.createdBy
        ? 'You cannot moderate a paper you created'
        : 'You do not have permission to moderate papers',
    );
  }
  if (!rule.from.includes(paper.status)) {
    throw new AppError(
      409,
      ErrorCode.INVALID_STATE_TRANSITION,
      `Cannot ${action.toLowerCase().replace('_', ' ')} a ${paper.status} paper`,
      { details: { status: paper.status, allowedFrom: rule.from } },
    );
  }
  if (action === 'SUBMIT' && paper.questionCount === 0) {
    throw new AppError(
      409,
      ErrorCode.INVALID_STATE_TRANSITION,
      'Add at least one question before submitting the paper',
    );
  }
  if (rule.commentRequired && !comment?.trim()) {
    throw new AppError(400, ErrorCode.VALIDATION_ERROR, 'A comment is required', {
      details: [{ path: 'comment', message: 'is required for this action' }],
    });
  }
  return rule.to;
}
