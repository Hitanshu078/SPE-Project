import { createReadStream } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import {
  BatchStatus,
  ErrorCode,
  Role,
  RubricSource,
  RubricStatus,
  SheetStatus,
  type Batch,
  type BatchRubric,
  type RubricCriterion,
  type RubricScope,
  type EvaluationResultApprovedEvent,
  type Pagination,
  type Sheet,
  type SheetDetail,
} from '@yoursarthi/contracts';
import {
  AppError,
  isUniqueViolation,
  validationError,
  withTransaction,
  type Db,
  type Logger,
  type Pool,
} from '@yoursarthi/common';
import type { AssessmentClient } from '../clients/assessment-client.js';
import type { RosterProvider } from '../clients/roster.js';
import {
  criteriaProblems,
  effectiveRubric,
  mergeRubric,
  rubricTargets,
  type StoredRubricEntry,
} from '../domain/rubric.js';
import { rollNoFromFilename, sniffMimeType, SUPPORTED_TYPES } from '../domain/uploads.js';
import {
  enqueueOutbox,
  jobMessage,
  resultApprovedMessage,
  rubricJobMessage,
  type OutboxRelay,
} from '../queue/outbox.js';
import {
  closeBatchIfFinished,
  deleteSheetRow,
  existingRollNos,
  findBatch,
  findBatchRubric,
  findBatchSnapshot,
  findResults,
  findReviewEvents,
  findSheet,
  insertBatch,
  insertReviewEvent,
  insertSheet,
  listBatches,
  listSheets,
  overrideResult,
  recomputeTotal,
  requestRubricGeneration,
  saveFacultyRubric,
  setBatchStatus,
  toPublicSheet,
  transitionSheets,
  type SheetRecord,
} from '../repositories/evaluation.repository.js';
import { sheetObjectKey, type ObjectStore, type StoredObject } from '../storage/object-store.js';

export interface Actor {
  id: string;
  role: Role;
  /** The caller's bearer token, forwarded to the Assessment Service. */
  token: string;
}

export interface UploadedFile {
  originalname: string;
  path: string;
  size: number;
}

export interface UploadResult {
  accepted: Sheet[];
  rejected: { filename: string; reason: string }[];
}

const REVIEWABLE: SheetStatus[] = [SheetStatus.EVALUATED, SheetStatus.NEEDS_REVIEW];
const RETRYABLE: SheetStatus[] = [
  SheetStatus.FAILED,
  SheetStatus.NEEDS_REVIEW,
  SheetStatus.EVALUATED,
  SheetStatus.REJECTED,
];
const DELETABLE: SheetStatus[] = [SheetStatus.UPLOADED, SheetStatus.FAILED, SheetStatus.REJECTED];

const notFound = (what: string) => new AppError(404, ErrorCode.NOT_FOUND, `${what} not found`);
const invalidState = (message: string, status?: SheetStatus) =>
  new AppError(409, ErrorCode.INVALID_STATE_TRANSITION, message, {
    ...(status && { details: { status } }),
  });
const paginate = (page: number, pageSize: number, total: number): Pagination => ({
  page,
  pageSize,
  total,
  totalPages: Math.ceil(total / pageSize),
});

/**
 * Batches belong to the faculty member who created them; administrators see everything. Someone
 * else's batch answers 404, so its existence is not revealed.
 */
function canAccess(actor: Pick<Actor, 'id' | 'role'>, ownerId: string): boolean {
  return actor.role === Role.ADMIN || actor.id === ownerId;
}

export interface EvaluationService {
  /**
   * Creates a batch for an approved paper. Unless `generateRubric` is false, the AI is asked (via
   * the job queue) to write criteria for every question the paper's rubric does not cover.
   */
  createBatch(
    actor: Actor,
    input: { paperId: string; title?: string | undefined; generateRubric?: boolean | undefined },
  ): Promise<Batch>;
  listBatches(
    actor: Actor,
    page: number,
    pageSize: number,
  ): Promise<{ batches: Batch[]; pagination: Pagination }>;
  getBatch(actor: Actor, batchId: string): Promise<Batch>;
  canAccessBatch(actor: Pick<Actor, 'id' | 'role'>, batchId: string): Promise<boolean>;
  uploadSheets(actor: Actor, batchId: string, files: UploadedFile[]): Promise<UploadResult>;
  startBatch(actor: Actor, batchId: string): Promise<{ queued: number }>;
  getRubric(actor: Actor, batchId: string): Promise<BatchRubric>;
  /** Asks the AI to (re)write criteria: only for uncovered questions, or for all of them. */
  generateRubric(actor: Actor, batchId: string, scope: RubricScope): Promise<BatchRubric>;
  /** Faculty-written criteria for some questions; the rest keep what they have. */
  updateRubric(
    actor: Actor,
    batchId: string,
    questions: { questionId: string; criteria: RubricCriterion[] }[],
  ): Promise<BatchRubric>;
  approveAll(actor: Actor, batchId: string): Promise<{ approved: number }>;
  listSheets(
    actor: Actor,
    batchId: string,
    query: { status?: SheetStatus | undefined; page: number; pageSize: number },
  ): Promise<{ sheets: Sheet[]; pagination: Pagination }>;
  getSheet(actor: Actor, sheetId: string): Promise<SheetDetail>;
  getSheetFile(
    actor: Actor,
    sheetId: string,
  ): Promise<StoredObject & { filename: string; mimeType: string }>;
  overrideMarks(
    actor: Actor,
    sheetId: string,
    changes: { questionId: string; marksAwarded: number; feedback?: string | undefined }[],
  ): Promise<SheetDetail>;
  approveSheet(actor: Actor, sheetId: string): Promise<SheetDetail>;
  rejectSheet(actor: Actor, sheetId: string, comment: string): Promise<SheetDetail>;
  retrySheet(actor: Actor, sheetId: string): Promise<SheetDetail>;
  deleteSheet(actor: Actor, sheetId: string): Promise<void>;
}

export interface EvaluationServiceDependencies {
  pool: Pool;
  store: ObjectStore;
  assessment: AssessmentClient;
  roster: RosterProvider;
  relay: OutboxRelay;
  logger: Logger;
}

export function createEvaluationService(deps: EvaluationServiceDependencies): EvaluationService {
  const { pool, store, relay, logger } = deps;

  async function batchFor(
    db: Db,
    actor: Actor,
    batchId: string,
    forUpdate = false,
  ): Promise<Batch> {
    const batch = await findBatch(db, batchId, { forUpdate });
    if (!batch || !canAccess(actor, batch.createdBy)) throw notFound('Batch');
    return batch;
  }

  async function sheetFor(db: Db, actor: Actor, sheetId: string, forUpdate = false) {
    const sheet = await findSheet(db, sheetId, { forUpdate });
    if (!sheet || !canAccess(actor, sheet.batchOwner)) throw notFound('Sheet');
    return sheet;
  }

  async function detail(db: Db, sheet: SheetRecord): Promise<SheetDetail> {
    const [results, events] = await Promise.all([
      findResults(db, sheet.id),
      findReviewEvents(db, sheet.id),
    ]);
    return { ...toPublicSheet(sheet), results, events };
  }

  async function freshDetail(actor: Actor, sheetId: string): Promise<SheetDetail> {
    return detail(pool, await sheetFor(pool, actor, sheetId));
  }

  /**
   * Records the approval and writes one `evaluation.result.approved` event per sheet into the
   * outbox, in the approving transaction. (Queries run one after another: a transaction is a
   * single connection, and pg does not allow concurrent queries on one client.)
   */
  async function approveInTx(tx: Db, actor: Actor, sheets: SheetRecord[]): Promise<void> {
    if (sheets.length === 0) return;
    await insertReviewEvent(tx, {
      sheetIds: sheets.map((s) => s.id),
      action: 'APPROVE',
      actorId: actor.id,
      details: {},
    });

    const batchId = sheets[0]?.batchId ?? '';
    const snapshot = await findBatchSnapshot(tx, batchId);
    if (!snapshot) throw new Error(`batch ${batchId} has no snapshot`);

    const events: EvaluationResultApprovedEvent[] = [];
    for (const sheet of sheets) {
      const results = await findResults(tx, sheet.id);
      events.push({
        eventId: randomUUID(),
        sheetId: sheet.id,
        batchId: sheet.batchId,
        paperId: snapshot.paperId,
        courseCode: snapshot.courseCode,
        rollNo: sheet.rollNo,
        totalMarks: results.reduce((total, r) => total + r.marksAwarded, 0),
        maxMarks: sheet.maxMarks,
        questions: results.map((r) => ({
          questionId: r.questionId,
          coCode: r.coCode,
          marksAwarded: r.marksAwarded,
          maxMarks: r.maxMarks,
        })),
        approvedAt: new Date().toISOString(),
        approvedBy: actor.id,
      });
    }
    await enqueueOutbox(tx, events.map(resultApprovedMessage));
  }

  /** The rubric of a batch the actor may see, optionally locked for an update. */
  async function rubricFor(db: Db, actor: Actor, batchId: string, forUpdate = false) {
    const record = await findBatchRubric(db, batchId, { forUpdate });
    if (!record || !canAccess(actor, record.createdBy)) throw notFound('Batch');
    return record;
  }

  async function publicRubric(actor: Actor, batchId: string): Promise<BatchRubric> {
    const r = await rubricFor(pool, actor, batchId);
    return {
      batchId: r.batchId,
      status: r.status,
      error: r.error,
      generatedBy: r.generatedBy,
      updatedAt: r.updatedAt,
      locked: r.locked,
      questions: effectiveRubric(r.snapshot, r.stored),
    };
  }

  const rubricLocked = () =>
    new AppError(
      409,
      ErrorCode.RUBRIC_LOCKED,
      'Grading has started, so the rubric can no longer change (every sheet must be graded the same way)',
    );

  async function readHead(path: string): Promise<Buffer> {
    const handle = await open(path, 'r');
    try {
      const head = Buffer.alloc(16);
      const { bytesRead } = await handle.read(head, 0, 16, 0);
      return head.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
  }

  return {
    async createBatch(actor, input) {
      const snapshot = await deps.assessment.getSnapshot(input.paperId, actor.token);
      // Generate only if some question has no moderated rubric (the paper's criteria are kept).
      const rubricJobId =
        input.generateRubric !== false && rubricTargets(snapshot, [], 'missing').length > 0
          ? randomUUID()
          : null;
      const id = await withTransaction(pool, async (tx) => {
        const batchId = await insertBatch(tx, {
          title: input.title ?? snapshot.title,
          snapshot,
          createdBy: actor.id,
          rubricJobId,
        });
        if (rubricJobId) {
          await enqueueOutbox(tx, [rubricJobMessage(batchId, rubricJobId, 'missing')]);
        }
        return batchId;
      });
      if (rubricJobId) relay.kick();
      const batch = await findBatch(pool, id);
      if (!batch) throw new Error('batch vanished after insert');
      return batch;
    },

    async listBatches(actor, page, pageSize) {
      const { batches, total } = await listBatches(pool, {
        createdBy: actor.role === Role.ADMIN ? undefined : actor.id,
        page,
        pageSize,
      });
      return { batches, pagination: paginate(page, pageSize, total) };
    },

    getBatch: (actor, batchId) => batchFor(pool, actor, batchId),

    async canAccessBatch(actor, batchId) {
      const batch = await findBatch(pool, batchId);
      return batch !== null && canAccess(actor, batch.createdBy);
    },

    async uploadSheets(actor, batchId, files) {
      const batch = await batchFor(pool, actor, batchId);
      if (batch.status !== BatchStatus.OPEN) {
        throw new AppError(
          409,
          ErrorCode.INVALID_STATE_TRANSITION,
          'This batch is closed; create a new batch',
        );
      }

      const rejected: UploadResult['rejected'] = [];
      const candidates: { file: UploadedFile; rollNo: string }[] = [];
      const seen = new Set<string>();
      for (const file of files) {
        const rollNo = rollNoFromFilename(file.originalname);
        if (!rollNo) {
          rejected.push({
            filename: file.originalname,
            reason:
              'Name the file after the roll number, e.g. 21CS1042.pdf (letters, digits, ".", "_", "-")',
          });
        } else if (seen.has(rollNo)) {
          rejected.push({
            filename: file.originalname,
            reason: `Another file in this upload is also for ${rollNo}`,
          });
        } else {
          seen.add(rollNo);
          candidates.push({ file, rollNo });
        }
      }

      const [existing, unknown] = await Promise.all([
        existingRollNos(
          pool,
          batchId,
          candidates.map((c) => c.rollNo),
        ),
        deps.roster.findUnknown(
          batch.courseCode,
          candidates.map((c) => c.rollNo),
        ),
      ]);
      const unknownSet = new Set(unknown);

      const accepted: Sheet[] = [];
      for (const { file, rollNo } of candidates) {
        if (existing.has(rollNo)) {
          rejected.push({
            filename: file.originalname,
            reason: `A sheet for ${rollNo} is already in this batch`,
          });
          continue;
        }
        if (unknownSet.has(rollNo)) {
          rejected.push({
            filename: file.originalname,
            reason: `${rollNo} is not enrolled in ${batch.courseCode}`,
          });
          continue;
        }
        const mimeType = sniffMimeType(await readHead(file.path));
        if (!mimeType) {
          rejected.push({
            filename: file.originalname,
            reason: 'Only PDF, PNG, JPEG and WebP files are accepted',
          });
          continue;
        }

        const sheetId = randomUUID();
        const objectKey = sheetObjectKey(batchId, sheetId, SUPPORTED_TYPES[mimeType]);
        const { size } = await stat(file.path);
        await store.put(objectKey, createReadStream(file.path), mimeType, size);
        try {
          const sheet = await insertSheet(pool, {
            id: sheetId,
            batchId,
            rollNo,
            originalFilename: file.originalname.slice(0, 255),
            objectKey,
            mimeType,
            sizeBytes: size,
            maxMarks: batch.totalMarks,
          });
          accepted.push(toPublicSheet(sheet));
        } catch (error) {
          // Do not leave an orphaned object behind.
          await store.delete(objectKey).catch((e: unknown) => {
            logger.warn({ err: e, objectKey }, 'could not delete orphaned upload');
          });
          if (isUniqueViolation(error, 'sheets_batch_roll_no_unique')) {
            rejected.push({
              filename: file.originalname,
              reason: `A sheet for ${rollNo} is already in this batch`,
            });
            continue;
          }
          throw error;
        }
      }

      if (accepted.length === 0) {
        throw validationError(
          'No files were accepted',
          rejected.map((r) => ({ path: r.filename, message: r.reason })),
        );
      }
      return { accepted, rejected };
    },

    async startBatch(actor, batchId) {
      const queued = await withTransaction(pool, async (tx) => {
        const batch = await batchFor(tx, actor, batchId, true);
        // Rubric first: every sheet of a batch must be graded against the same, finished rubric.
        if (batch.rubricStatus !== RubricStatus.READY) {
          throw new AppError(
            409,
            ErrorCode.RUBRIC_NOT_READY,
            batch.rubricStatus === RubricStatus.GENERATING
              ? 'The rubric is still being generated; start the evaluation once it is ready'
              : 'Rubric generation failed; generate it again or write it by hand first',
            { details: { rubricStatus: batch.rubricStatus } },
          );
        }
        const sheets = await transitionSheets(
          tx,
          { batchId },
          [SheetStatus.UPLOADED],
          SheetStatus.QUEUED,
          {
            resetAttempts: true,
          },
        );
        await enqueueOutbox(tx, sheets.map(jobMessage));
        return sheets.length;
      });
      if (queued > 0) relay.kick();
      return { queued };
    },

    getRubric: (actor, batchId) => publicRubric(actor, batchId),

    async generateRubric(actor, batchId, scope) {
      const jobId = randomUUID();
      await withTransaction(pool, async (tx) => {
        const rubric = await rubricFor(tx, actor, batchId, true);
        if (rubric.locked) throw rubricLocked();
        // "all" starts again from the paper: earlier AI and faculty criteria are rewritten.
        await requestRubricGeneration(tx, batchId, jobId);
        await enqueueOutbox(tx, [rubricJobMessage(batchId, jobId, scope)]);
      });
      relay.kick();
      return publicRubric(actor, batchId);
    },

    async updateRubric(actor, batchId, questions) {
      await withTransaction(pool, async (tx) => {
        const rubric = await rubricFor(tx, actor, batchId, true);
        if (rubric.locked) throw rubricLocked();
        const byId = new Map(rubric.snapshot.questions.map((q) => [q.questionId, q]));
        const issues = questions.flatMap((q, i) => {
          const question = byId.get(q.questionId);
          if (!question) {
            return [
              { path: `questions.${i}.questionId`, message: 'is not a question of this paper' },
            ];
          }
          return criteriaProblems(q.criteria, question.maxMarks).map((message) => ({
            path: `questions.${i}.criteria`,
            message: `question ${question.position} ${message}`,
          }));
        });
        if (issues.length > 0) throw validationError('Some criteria are invalid', issues);

        const updates: StoredRubricEntry[] = questions.map((q) => ({
          questionId: q.questionId,
          source: RubricSource.FACULTY,
          criteria: q.criteria,
        }));
        await saveFacultyRubric(tx, batchId, mergeRubric(rubric.snapshot, rubric.stored, updates));
      });
      return publicRubric(actor, batchId);
    },

    async approveAll(actor, batchId) {
      const approved = await withTransaction(pool, async (tx) => {
        await batchFor(tx, actor, batchId, true);
        // Only clean AI results. NEEDS_REVIEW sheets must be looked at one by one.
        const sheets = await transitionSheets(
          tx,
          { batchId },
          [SheetStatus.EVALUATED],
          SheetStatus.APPROVED,
          {
            reviewedBy: actor.id,
          },
        );
        await approveInTx(tx, actor, sheets);
        await closeBatchIfFinished(tx, batchId);
        return sheets.length;
      });
      if (approved > 0) relay.kick();
      return { approved };
    },

    async listSheets(actor, batchId, query) {
      await batchFor(pool, actor, batchId);
      const { sheets, total } = await listSheets(pool, { batchId, ...query });
      return {
        sheets: sheets.map(toPublicSheet),
        pagination: paginate(query.page, query.pageSize, total),
      };
    },

    getSheet: (actor, sheetId) => freshDetail(actor, sheetId),

    async getSheetFile(actor, sheetId) {
      const sheet = await sheetFor(pool, actor, sheetId);
      const object = await store.getStream(sheet.objectKey);
      return {
        ...object,
        filename: `${sheet.rollNo}.${SUPPORTED_TYPES[sheet.mimeType as keyof typeof SUPPORTED_TYPES]}`,
        mimeType: sheet.mimeType,
      };
    },

    async overrideMarks(actor, sheetId, changes) {
      await withTransaction(pool, async (tx) => {
        const sheet = await sheetFor(tx, actor, sheetId, true);
        if (!REVIEWABLE.includes(sheet.status)) {
          throw invalidState(
            `Marks can only be changed on evaluated sheets (this one is ${sheet.status})`,
            sheet.status,
          );
        }
        const current = new Map((await findResults(tx, sheetId)).map((r) => [r.questionId, r]));
        const issues = changes.flatMap((c, i) => {
          const result = current.get(c.questionId);
          if (!result)
            return [
              { path: `results.${i}.questionId`, message: 'is not a question of this paper' },
            ];
          if (c.marksAwarded > result.maxMarks) {
            return [
              { path: `results.${i}.marksAwarded`, message: `must be at most ${result.maxMarks}` },
            ];
          }
          return [];
        });
        if (issues.length > 0) throw validationError('Some marks are invalid', issues);

        for (const change of changes) {
          await overrideResult(tx, { sheetId, ...change });
        }
        await recomputeTotal(tx, sheetId);
        await insertReviewEvent(tx, {
          sheetIds: [sheetId],
          action: 'OVERRIDE',
          actorId: actor.id,
          details: {
            changes: changes.map((c) => ({
              questionId: c.questionId,
              from: current.get(c.questionId)?.marksAwarded,
              to: c.marksAwarded,
            })),
          },
        });
      });
      return freshDetail(actor, sheetId);
    },

    async approveSheet(actor, sheetId) {
      await withTransaction(pool, async (tx) => {
        const sheet = await sheetFor(tx, actor, sheetId, true);
        const [moved] = await transitionSheets(
          tx,
          { ids: [sheetId] },
          REVIEWABLE,
          SheetStatus.APPROVED,
          {
            reviewedBy: actor.id,
          },
        );
        if (!moved)
          throw invalidState(
            `Only evaluated sheets can be approved (this one is ${sheet.status})`,
            sheet.status,
          );
        await approveInTx(tx, actor, [moved]);
        await closeBatchIfFinished(tx, sheet.batchId);
      });
      relay.kick();
      return freshDetail(actor, sheetId);
    },

    async rejectSheet(actor, sheetId, comment) {
      await withTransaction(pool, async (tx) => {
        const sheet = await sheetFor(tx, actor, sheetId, true);
        const [moved] = await transitionSheets(
          tx,
          { ids: [sheetId] },
          REVIEWABLE,
          SheetStatus.REJECTED,
          {
            reviewedBy: actor.id,
          },
        );
        if (!moved)
          throw invalidState(
            `Only evaluated sheets can be rejected (this one is ${sheet.status})`,
            sheet.status,
          );
        await insertReviewEvent(tx, {
          sheetIds: [sheetId],
          action: 'REJECT',
          actorId: actor.id,
          details: { comment },
        });
        await closeBatchIfFinished(tx, sheet.batchId);
      });
      return freshDetail(actor, sheetId);
    },

    async retrySheet(actor, sheetId) {
      await withTransaction(pool, async (tx) => {
        const sheet = await sheetFor(tx, actor, sheetId, true);
        const [moved] = await transitionSheets(
          tx,
          { ids: [sheetId] },
          RETRYABLE,
          SheetStatus.QUEUED,
          {
            resetAttempts: true,
            clearResults: true,
          },
        );
        if (!moved)
          throw invalidState(`A ${sheet.status} sheet cannot be re-evaluated`, sheet.status);
        await insertReviewEvent(tx, {
          sheetIds: [sheetId],
          action: 'RETRY',
          actorId: actor.id,
          details: { previousStatus: sheet.status },
        });
        // A retried sheet re-opens a finished batch.
        await setBatchStatus(tx, sheet.batchId, BatchStatus.OPEN);
        await enqueueOutbox(tx, [jobMessage(moved)]);
      });
      relay.kick();
      return freshDetail(actor, sheetId);
    },

    async deleteSheet(actor, sheetId) {
      const objectKey = await withTransaction(pool, async (tx) => {
        const sheet = await sheetFor(tx, actor, sheetId, true);
        if (!DELETABLE.includes(sheet.status)) {
          throw invalidState(`A ${sheet.status} sheet cannot be deleted`, sheet.status);
        }
        await deleteSheetRow(tx, sheetId);
        return sheet.objectKey;
      });
      await store.delete(objectKey).catch((error: unknown) => {
        logger.warn({ err: error, objectKey }, 'could not delete sheet file from storage');
      });
    },
  };
}
