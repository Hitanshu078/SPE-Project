import { mkdtempSync } from 'node:fs';
import { unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import {
  AppError,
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
import { ErrorCode, Role, SheetStatus } from '@yoursarthi/contracts';
import { Router, type Request, type RequestHandler } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { MAX_CRITERIA, MAX_CRITERION_LENGTH } from '../domain/rubric.js';
import type { Actor, EvaluationService, UploadedFile } from '../services/evaluation.service.js';

export interface EvaluationRouterDependencies {
  accessTokenVerifier: AccessTokenVerifier;
  evaluation: EvaluationService;
  uploads: { maxFileBytes: number; maxFiles: number };
}

const BEARER = /^Bearer\s+(.+)$/i;

/** The verified caller, plus their raw token to forward to the Assessment Service. */
const actorOf = (req: Request): Actor => {
  const { sub, role } = requireAuth(req);
  const token = BEARER.exec(req.headers.authorization ?? '')?.[1] ?? '';
  return { id: sub, role, token };
};

const pageQuery = {
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
};
const listBatchesQuery = z.strictObject(pageQuery);
const listSheetsQuery = z.strictObject({
  ...pageQuery,
  status: z.enum(Object.values(SheetStatus) as [SheetStatus, ...SheetStatus[]]).optional(),
});
const createBatchBody = z.strictObject({
  paperId: z.uuid({ error: 'must be a paper id' }),
  title: z.string().trim().min(1).max(200).optional(),
  /** Default true: the AI writes criteria for questions the paper's rubric does not cover. */
  generateRubric: z.boolean().optional(),
});
const generateRubricBody = z.strictObject({
  scope: z.enum(['missing', 'all']).default('missing'),
});
const updateRubricBody = z.strictObject({
  questions: z
    .array(
      z.strictObject({
        questionId: z.uuid(),
        // Totals, grid and count are checked against the paper in the service.
        criteria: z
          .array(
            z.strictObject({
              criterion: z.string().trim().min(1, 'is required').max(MAX_CRITERION_LENGTH),
              marks: z.number({ error: 'must be a number' }),
            }),
          )
          .min(1, 'add at least one criterion')
          .max(MAX_CRITERIA),
      }),
    )
    .min(1, 'change at least one question')
    .max(100)
    .refine(
      (q) => new Set(q.map((x) => x.questionId)).size === q.length,
      'each question at most once',
    ),
});
const marks = z
  .number({ error: 'must be a number' })
  .min(0, 'must be at least 0')
  .refine((n) => Number.isInteger(n * 2), 'must be a multiple of 0.5');
const overrideBody = z.strictObject({
  results: z
    .array(
      z.strictObject({
        questionId: z.uuid(),
        marksAwarded: marks,
        feedback: z.string().trim().min(1).max(1000).optional(),
      }),
    )
    .min(1, 'change at least one question')
    .max(100)
    .refine(
      (r) => new Set(r.map((x) => x.questionId)).size === r.length,
      'each question at most once',
    ),
});
const rejectBody = z.strictObject({ comment: z.string().trim().min(1, 'is required').max(2000) });

/**
 * Multipart upload to a private temp directory (never held in memory: a class's scans can be
 * hundreds of MB). Files are streamed on to object storage and the temp copies always deleted.
 */
function uploadMiddleware(limits: { maxFileBytes: number; maxFiles: number }): RequestHandler {
  const dir = mkdtempSync(join(tmpdir(), 'ys-uploads-'));
  const upload = multer({
    storage: multer.diskStorage({ destination: dir }),
    limits: {
      fileSize: limits.maxFileBytes,
      files: limits.maxFiles,
      fields: 5,
      parts: limits.maxFiles + 5,
    },
  }).array('files', limits.maxFiles);

  return (req, res, next) => {
    if (!req.is('multipart/form-data')) {
      next(
        new AppError(
          415,
          ErrorCode.UNSUPPORTED_MEDIA_TYPE,
          'Upload files as multipart/form-data in the "files" field',
        ),
      );
      return;
    }
    const cleanup = () => {
      for (const file of (req.files as Express.Multer.File[] | undefined) ?? []) {
        void unlink(file.path).catch(() => undefined);
      }
    };
    res.on('close', cleanup);
    upload(req, res, (error: unknown) => {
      if (error instanceof multer.MulterError) {
        const tooLarge = error.code === 'LIMIT_FILE_SIZE';
        next(
          new AppError(
            tooLarge ? 413 : 400,
            tooLarge ? ErrorCode.PAYLOAD_TOO_LARGE : ErrorCode.BAD_REQUEST,
            tooLarge
              ? `Each file must be at most ${Math.round(limits.maxFileBytes / 1024 / 1024)} MB`
              : error.code === 'LIMIT_FILE_COUNT' || error.code === 'LIMIT_UNEXPECTED_FILE'
                ? `Upload at most ${limits.maxFiles} files at a time, in the "files" field`
                : 'The upload could not be processed',
            { cause: error },
          ),
        );
        return;
      }
      next(error);
    });
  };
}

/** Versioned API, mounted at /api/v1/evaluations. Staff only. */
export function createEvaluationRouter(deps: EvaluationRouterDependencies): Router {
  const { evaluation } = deps;
  const router = Router();

  router.use(noStore);
  router.use(authenticate(deps.accessTokenVerifier));
  router.use(authorizeRoles(Role.ADMIN, Role.FACULTY));

  // ── Batches ────────────────────────────────────────────────────────────────

  router.get('/batches', validateQuery(listBatchesQuery), async (req, res) => {
    const { page, pageSize } = validatedQuery(res, listBatchesQuery);
    sendSuccess(res, 200, await evaluation.listBatches(actorOf(req), page, pageSize));
  });

  router.post('/batches', validateBody(createBatchBody), async (req, res) => {
    const batch = await evaluation.createBatch(
      actorOf(req),
      validatedBody(req.body, createBatchBody),
    );
    sendSuccess(res, 201, { batch }, 'Batch created');
  });

  router.get('/batches/:id', async (req, res) => {
    sendSuccess(res, 200, {
      batch: await evaluation.getBatch(actorOf(req), uuidParam(req.params.id, 'Batch')),
    });
  });

  router.post('/batches/:id/sheets', uploadMiddleware(deps.uploads), async (req, res) => {
    const files = ((req.files as Express.Multer.File[] | undefined) ?? []).map(
      (f): UploadedFile => ({ originalname: f.originalname, path: f.path, size: f.size }),
    );
    if (files.length === 0) {
      throw new AppError(
        400,
        ErrorCode.BAD_REQUEST,
        'Attach at least one file in the "files" field',
      );
    }
    const result = await evaluation.uploadSheets(
      actorOf(req),
      uuidParam(req.params.id, 'Batch'),
      files,
    );
    sendSuccess(
      res,
      201,
      result,
      `${result.accepted.length} sheet(s) uploaded${result.rejected.length ? `, ${result.rejected.length} rejected` : ''}`,
    );
  });

  router.get('/batches/:id/sheets', validateQuery(listSheetsQuery), async (req, res) => {
    sendSuccess(
      res,
      200,
      await evaluation.listSheets(
        actorOf(req),
        uuidParam(req.params.id, 'Batch'),
        validatedQuery(res, listSheetsQuery),
      ),
    );
  });

  router.post('/batches/:id/start', async (req, res) => {
    const result = await evaluation.startBatch(actorOf(req), uuidParam(req.params.id, 'Batch'));
    sendSuccess(res, 202, result, `${result.queued} sheet(s) queued for evaluation`);
  });

  // ── Rubric (generated before grading; editable until grading starts) ─────────

  router.get('/batches/:id/rubric', async (req, res) => {
    sendSuccess(res, 200, {
      rubric: await evaluation.getRubric(actorOf(req), uuidParam(req.params.id, 'Batch')),
    });
  });

  router.post(
    '/batches/:id/rubric/generate',
    validateBody(generateRubricBody),
    async (req, res) => {
      const { scope } = validatedBody(req.body, generateRubricBody);
      const rubric = await evaluation.generateRubric(
        actorOf(req),
        uuidParam(req.params.id, 'Batch'),
        scope,
      );
      sendSuccess(res, 202, { rubric }, 'Rubric generation queued');
    },
  );

  router.put('/batches/:id/rubric', validateBody(updateRubricBody), async (req, res) => {
    const rubric = await evaluation.updateRubric(
      actorOf(req),
      uuidParam(req.params.id, 'Batch'),
      validatedBody(req.body, updateRubricBody).questions,
    );
    sendSuccess(res, 200, { rubric }, 'Rubric saved');
  });

  router.post('/batches/:id/approve-all', async (req, res) => {
    const result = await evaluation.approveAll(actorOf(req), uuidParam(req.params.id, 'Batch'));
    sendSuccess(res, 200, result, `${result.approved} sheet(s) approved`);
  });

  // ── Sheets and review ──────────────────────────────────────────────────────

  router.get('/sheets/:id', async (req, res) => {
    sendSuccess(res, 200, {
      sheet: await evaluation.getSheet(actorOf(req), uuidParam(req.params.id, 'Sheet')),
    });
  });

  router.get('/sheets/:id/file', async (req, res) => {
    const file = await evaluation.getSheetFile(actorOf(req), uuidParam(req.params.id, 'Sheet'));
    res.status(200).set({
      'Content-Type': file.mimeType,
      'Content-Disposition': `inline; filename="${file.filename}"`,
      // Uploaded content: never let the browser sniff it into something executable.
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      ...(file.contentLength !== undefined && { 'Content-Length': String(file.contentLength) }),
    });
    await pipeline(file.body, res);
  });

  router.patch('/sheets/:id/results', validateBody(overrideBody), async (req, res) => {
    const sheet = await evaluation.overrideMarks(
      actorOf(req),
      uuidParam(req.params.id, 'Sheet'),
      validatedBody(req.body, overrideBody).results,
    );
    sendSuccess(res, 200, { sheet }, 'Marks updated');
  });

  router.post('/sheets/:id/approve', async (req, res) => {
    const sheet = await evaluation.approveSheet(actorOf(req), uuidParam(req.params.id, 'Sheet'));
    sendSuccess(res, 200, { sheet }, 'Sheet approved');
  });

  router.post('/sheets/:id/reject', validateBody(rejectBody), async (req, res) => {
    const sheet = await evaluation.rejectSheet(
      actorOf(req),
      uuidParam(req.params.id, 'Sheet'),
      validatedBody(req.body, rejectBody).comment,
    );
    sendSuccess(res, 200, { sheet }, 'Sheet rejected');
  });

  router.post('/sheets/:id/retry', async (req, res) => {
    const sheet = await evaluation.retrySheet(actorOf(req), uuidParam(req.params.id, 'Sheet'));
    sendSuccess(res, 202, { sheet }, 'Sheet queued for re-evaluation');
  });

  router.delete('/sheets/:id', async (req, res) => {
    await evaluation.deleteSheet(actorOf(req), uuidParam(req.params.id, 'Sheet'));
    sendSuccess(res, 200, null, 'Sheet deleted');
  });

  return router;
}
