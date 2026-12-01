import type { RubricJobMessage } from '@yoursarthi/contracts';
import {
  extractValidRubric,
  findRubricIssues,
  mergeRubric,
  rubricTargets,
} from '../domain/rubric.js';
import { PermanentError } from '../llm/provider.js';
import { Topology } from '../queue/topology.js';
import {
  claimRubricJob,
  releaseRubricJob,
  saveGeneratedRubric,
} from '../repositories/evaluation.repository.js';
import { callLlm, type JobDisposition, type ProcessJobDependencies } from './process-job.js';

/**
 * Generates one batch's rubric (step 1 of rubric-first grading). Same guarantees as a sheet job:
 * claiming is conditional on the batch still waiting for exactly this job, attempts are counted
 * at claim time (crashes included), transient failures go through the delayed-retry queue, and
 * the last attempt dead-letters.
 *
 * Output is never trusted: questions whose criteria do not add up to their maximum (after one
 * repair request) are left out and named, so faculty can write them; until then they are graded
 * against the model answer. A rubric with no usable question at all is FAILED.
 */
export async function processRubricJob(
  deps: ProcessJobDependencies,
  job: RubricJobMessage,
): Promise<JobDisposition> {
  const log = deps.logger.child({
    batchId: job.batchId,
    rubricJobId: job.jobId,
    attempt: job.attempt,
  });
  const finish = (status: string, disposition: JobDisposition): JobDisposition => {
    deps.metrics.rubricJobs.inc({ status });
    return disposition;
  };

  const batch = await claimRubricJob(deps.pool, job.batchId, job.jobId);
  if (!batch) {
    log.info('rubric job skipped: superseded, cancelled or already done');
    return finish('skipped', 'ack');
  }
  const release = (status: 'GENERATING' | 'FAILED', error: string) =>
    releaseRubricJob(deps.pool, { batchId: job.batchId, jobId: job.jobId, status, error });

  if (batch.attempts > deps.maxAttempts) {
    await release(
      'FAILED',
      'Rubric generation crashed repeatedly; write the rubric by hand or try again',
    );
    log.error('rubric job exceeded max attempts across redeliveries; dead-lettering');
    return finish('failed', 'dead-letter');
  }

  deps.metrics.inflight.inc();
  try {
    const targets = rubricTargets(batch.snapshot, batch.stored, job.scope);
    if (targets.length === 0) {
      // Every question already has criteria (e.g. faculty wrote them meanwhile): nothing to do.
      await saveGeneratedRubric(deps.pool, {
        batchId: job.batchId,
        jobId: job.jobId,
        rubric: batch.stored,
        note: null,
        generatedBy: batch.generatedBy ?? `${deps.llm.name}:${deps.llm.model}`,
      });
      return finish('ready', 'ack');
    }

    const request = { batchId: job.batchId, snapshot: batch.snapshot, questions: targets };
    let response = await callLlm(deps, () => deps.llm.generateRubric(request));
    let issues = findRubricIssues(response.raw, targets);
    if (issues.length > 0) {
      for (const issue of issues) deps.metrics.validationFailures.inc({ reason: issue.reason });
      log.warn(
        { issues: issues.map((i) => i.message) },
        'AI rubric failed validation; asking for a repair',
      );
      const previous = response.raw;
      response = await callLlm(deps, () =>
        deps.llm.generateRubric(request, { previous, problems: issues.map((i) => i.message) }),
      );
      issues = findRubricIssues(response.raw, targets);
      for (const issue of issues) deps.metrics.validationFailures.inc({ reason: issue.reason });
    }

    const { entries, unusable } = extractValidRubric(response.raw, targets);
    if (entries.length === 0) {
      await release(
        'FAILED',
        `The AI could not produce a usable rubric: ${issues.map((i) => i.message).join('; ')}`,
      );
      log.warn({ issues: issues.map((i) => i.message) }, 'no usable rubric after repair');
      return finish('failed', 'ack');
    }

    const note =
      unusable.length > 0
        ? `No usable rubric for question${unusable.length === 1 ? '' : 's'} ${unusable
            .map((q) => q.position)
            .join(
              ', ',
            )}: add criteria by hand, or ${unusable.length === 1 ? 'it' : 'they'} will be graded against the model answer`
        : null;
    const saved = await saveGeneratedRubric(deps.pool, {
      batchId: job.batchId,
      jobId: job.jobId,
      rubric: mergeRubric(batch.snapshot, batch.stored, entries),
      note,
      generatedBy: `${deps.llm.name}:${deps.llm.model}`,
    });
    if (!saved) {
      log.info('rubric request superseded during generation; result discarded');
      return finish('skipped', 'ack');
    }
    log.info({ questions: entries.length, unusable: unusable.length }, 'rubric generated');
    return finish(unusable.length > 0 ? 'partial' : 'ready', 'ack');
  } catch (error) {
    if (error instanceof PermanentError) {
      await release('FAILED', error.message);
      log.warn({ err: error }, 'rubric generation failed permanently');
      return finish('failed', 'ack');
    }

    const reason = error instanceof Error ? error.message : String(error);
    if (batch.attempts < deps.maxAttempts) {
      await release('GENERATING', `Attempt ${batch.attempts} failed: ${reason}`);
      // Publish the retry before the original is acked (as for sheets): nothing can be lost.
      await deps.publisher.sendToQueue(
        Topology.retryQueue,
        { ...job, attempt: job.attempt + 1 },
        {
          messageId: `${job.jobId}:retry:${batch.attempts}`,
          headers: { 'x-attempt': batch.attempts + 1 },
        },
      );
      log.warn({ err: error }, 'transient rubric failure; scheduled a delayed retry');
      return finish('retried', 'ack');
    }

    await release('FAILED', `Failed after ${batch.attempts} attempts: ${reason}`);
    log.error({ err: error }, 'rubric generation failed after max attempts; dead-lettering');
    return finish('failed', 'dead-letter');
  } finally {
    deps.metrics.inflight.dec();
  }
}
