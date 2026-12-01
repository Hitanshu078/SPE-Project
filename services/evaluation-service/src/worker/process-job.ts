import {
  SheetStatus,
  type EvaluationJobMessage,
  type EvaluationProgressEvent,
} from '@yoursarthi/contracts';
import { withTransaction, type Logger, type Pool } from '@yoursarthi/common';
import { buildOutcome, findIssues } from '../domain/ai-output.js';
import {
  PermanentError,
  TransientError,
  type LlmProvider,
  type LlmResponse,
} from '../llm/provider.js';
import type { EvaluationMetrics } from '../metrics.js';
import type { MessagePublisher } from '../queue/broker.js';
import { Topology } from '../queue/topology.js';
import {
  claimSheet,
  currentStatus,
  findBatchSnapshot,
  releaseSheet,
  saveEvaluation,
  type SheetRecord,
} from '../repositories/evaluation.repository.js';
import { ObjectNotFoundError, type ObjectStore } from '../storage/object-store.js';

/** What the consumer should do with the message once the handler returns. */
export type JobDisposition = 'ack' | 'dead-letter';

export interface ProcessJobDependencies {
  pool: Pool;
  store: ObjectStore;
  llm: LlmProvider;
  publisher: MessagePublisher;
  logger: Logger;
  metrics: EvaluationMetrics;
  maxAttempts: number;
  minConfidence: number;
}

export interface JobContext {
  /** RabbitMQ's redelivered flag: the previous consumer died or nacked without requeue=false. */
  redelivered: boolean;
}

/** Best effort: progress is a UI nicety, so a failed publish never fails the job. */
async function publishProgress(
  deps: ProcessJobDependencies,
  sheet: Pick<SheetRecord, 'id' | 'batchId' | 'rollNo'>,
  status: SheetStatus,
  totalMarks: number | null = null,
): Promise<void> {
  const event: EvaluationProgressEvent = {
    batchId: sheet.batchId,
    sheetId: sheet.id,
    rollNo: sheet.rollNo,
    status,
    totalMarks,
    at: new Date().toISOString(),
  };
  try {
    await deps.publisher.publish(Topology.progressExchange, '', event, {
      messageId: `${sheet.id}:${status}:${event.at}`,
    });
  } catch (error) {
    deps.logger.debug({ err: error }, 'progress publish failed (ignored)');
  }
}

/** Runs one LLM call with request, latency and token metrics. */
export async function callLlm(
  deps: Pick<ProcessJobDependencies, 'llm' | 'metrics'>,
  call: () => Promise<LlmResponse>,
): Promise<LlmResponse> {
  const { name: provider, model } = deps.llm;
  const stop = deps.metrics.llmDuration.startTimer({ provider, model });
  try {
    const response = await call();
    deps.metrics.llmRequests.inc({ provider, model, status: 'ok' });
    deps.metrics.llmTokens.inc({ provider, model, direction: 'input' }, response.usage.inputTokens);
    deps.metrics.llmTokens.inc(
      { provider, model, direction: 'output' },
      response.usage.outputTokens,
    );
    return response;
  } catch (error) {
    deps.metrics.llmRequests.inc({
      provider,
      model,
      status: error instanceof PermanentError ? 'permanent_error' : 'transient_error',
    });
    throw error;
  } finally {
    stop();
  }
}

/**
 * Evaluates one answer sheet (blueprint §9.3). At-least-once safe: claiming is a conditional
 * UPDATE, results are upserted by (sheet, question), and anything already finished is skipped.
 */
export async function processJob(
  deps: ProcessJobDependencies,
  job: EvaluationJobMessage,
  context: JobContext,
): Promise<JobDisposition> {
  const log = deps.logger.child({
    sheetId: job.sheetId,
    batchId: job.batchId,
    attempt: job.attempt,
  });
  const stopTimer = deps.metrics.jobDuration.startTimer();
  const finish = (status: string, disposition: JobDisposition): JobDisposition => {
    deps.metrics.jobs.inc({ status });
    stopTimer({ status });
    return disposition;
  };

  const sheet = await claimSheet(deps.pool, job.sheetId, context.redelivered);
  if (!sheet) {
    // Duplicate delivery, a sheet deleted or retried meanwhile, or already evaluated.
    log.info(
      { status: await currentStatus(deps.pool, job.sheetId) },
      'job skipped: sheet not claimable',
    );
    return finish('skipped', 'ack');
  }

  // A file that crashes the worker is redelivered forever unless crash attempts are counted too.
  if (sheet.attempts > deps.maxAttempts) {
    await releaseSheet(deps.pool, sheet.id, 'FAILED', 'Evaluation crashed repeatedly; giving up');
    await publishProgress(deps, sheet, SheetStatus.FAILED);
    log.error('sheet exceeded max attempts across redeliveries; dead-lettering');
    return finish('failed', 'dead-letter');
  }

  deps.metrics.inflight.inc();
  await publishProgress(deps, sheet, SheetStatus.PROCESSING);
  try {
    const snapshot = await findBatchSnapshot(deps.pool, sheet.batchId);
    if (!snapshot) throw new PermanentError('the batch no longer exists');

    let data: Buffer;
    try {
      data = await deps.store.getBuffer(job.objectKey);
    } catch (error) {
      if (error instanceof ObjectNotFoundError)
        throw new PermanentError('the uploaded file is missing');
      throw new TransientError('object storage is unavailable', { cause: error });
    }

    const request = { sheetId: sheet.id, snapshot, file: { data, mimeType: sheet.mimeType } };
    let response = await callLlm(deps, () => deps.llm.evaluate(request));
    let issues = findIssues(response.raw, snapshot);

    if (issues.length > 0) {
      for (const issue of issues) deps.metrics.validationFailures.inc({ reason: issue.reason });
      log.warn(
        { issues: issues.map((i) => i.message) },
        'AI output failed validation; asking for a repair',
      );
      response = await callLlm(deps, () =>
        deps.llm.repair(
          request,
          response.raw,
          issues.map((i) => i.message),
        ),
      );
      issues = findIssues(response.raw, snapshot);
      for (const issue of issues) deps.metrics.validationFailures.inc({ reason: issue.reason });
    }

    const outcome = buildOutcome(response.raw, snapshot, {
      minConfidence: deps.minConfidence,
      issues,
    });
    const status =
      outcome.reviewReasons.length === 0 ? SheetStatus.EVALUATED : SheetStatus.NEEDS_REVIEW;

    const saved = await withTransaction(deps.pool, (tx) =>
      saveEvaluation(tx, {
        sheetId: sheet.id,
        results: outcome.results,
        status,
        totalMarks: outcome.totalMarks,
        minConfidence: outcome.minConfidence,
        evaluatedBy: `${deps.llm.name}:${deps.llm.model}`,
        note:
          outcome.reviewReasons.length > 0 ? outcome.reviewReasons.join('; ').slice(0, 1000) : null,
      }),
    );
    if (!saved) {
      // Faculty deleted or reset the sheet while the model was thinking: drop this result.
      log.info('sheet changed during evaluation; result discarded');
      return finish('skipped', 'ack');
    }

    await publishProgress(deps, sheet, status, outcome.totalMarks);
    log.info({ status, totalMarks: outcome.totalMarks }, 'sheet evaluated');
    return finish(status === SheetStatus.EVALUATED ? 'evaluated' : 'needs_review', 'ack');
  } catch (error) {
    if (error instanceof PermanentError) {
      await releaseSheet(deps.pool, sheet.id, 'FAILED', error.message);
      await publishProgress(deps, sheet, SheetStatus.FAILED);
      log.warn({ err: error }, 'sheet failed permanently');
      return finish('failed', 'ack');
    }

    // Transient (or unexpected): retry with a delay, up to maxAttempts; then the DLQ.
    const reason = error instanceof Error ? error.message : String(error);
    if (sheet.attempts < deps.maxAttempts) {
      await releaseSheet(
        deps.pool,
        sheet.id,
        'QUEUED',
        `Attempt ${sheet.attempts} failed: ${reason}`,
      );
      // Publish the retry before acking the original (the consumer acks after we return): if
      // this publish fails, the original is nacked and redelivered instead, so nothing is lost.
      await deps.publisher.sendToQueue(
        Topology.retryQueue,
        { ...job, attempt: job.attempt + 1 },
        {
          messageId: `${job.jobId}:retry:${sheet.attempts}`,
          headers: { 'x-attempt': sheet.attempts + 1 },
        },
      );
      await publishProgress(deps, sheet, SheetStatus.QUEUED);
      log.warn({ err: error }, 'transient failure; scheduled a delayed retry');
      return finish('retried', 'ack');
    }

    await releaseSheet(
      deps.pool,
      sheet.id,
      'FAILED',
      `Failed after ${sheet.attempts} attempts: ${reason}`,
    );
    await publishProgress(deps, sheet, SheetStatus.FAILED);
    log.error({ err: error }, 'sheet failed after max attempts; dead-lettering');
    return finish('failed', 'dead-letter');
  } finally {
    deps.metrics.inflight.dec();
  }
}
