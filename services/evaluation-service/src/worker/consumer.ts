import type { EvaluationQueueMessage } from '@yoursarthi/contracts';
import type { Logger } from '@yoursarthi/common';
import type { ConsumeMessage } from 'amqplib';
import { z } from 'zod';
import type { Broker } from '../queue/broker.js';
import { Topology } from '../queue/topology.js';
import type { JobContext, JobDisposition } from './process-job.js';

const sheetJobSchema = z.object({
  kind: z.literal('sheet').optional(),
  jobId: z.string().min(1),
  batchId: z.uuid(),
  sheetId: z.uuid(),
  attempt: z.number().int().positive(),
  objectKey: z.string().min(1),
  mimeType: z.string().min(1),
});

const rubricJobSchema = z.object({
  kind: z.literal('rubric'),
  jobId: z.uuid(),
  batchId: z.uuid(),
  attempt: z.number().int().positive(),
  scope: z.enum(['missing', 'all']),
});

/** Both job kinds share eval.jobs.q; sheet jobs from before rubric jobs existed have no `kind`. */
const jobSchema = z.union([rubricJobSchema, sheetJobSchema]);

export interface JobConsumer {
  /** Stops taking new jobs, waits for in-flight ones to be acked, then resolves. */
  drain(timeoutMs: number): Promise<void>;
  inFlight(): number;
}

/**
 * Consumes eval.jobs.q with manual acks and `prefetch` = concurrency (1 by default): a worker
 * holds only what it is processing, so KEDA's queue-depth signal stays honest and a killed pod
 * loses nothing (its unacked message is redelivered).
 */
export async function startJobConsumer(options: {
  broker: Broker;
  concurrency: number;
  logger: Logger;
  handle: (job: EvaluationQueueMessage, context: JobContext) => Promise<JobDisposition>;
}): Promise<JobConsumer> {
  const { broker, logger } = options;
  const inflight = new Set<Promise<void>>();
  let draining = false;

  const onMessage = (message: ConsumeMessage) => {
    const task = (async () => {
      let job: EvaluationQueueMessage;
      try {
        job = jobSchema.parse(JSON.parse(message.content.toString('utf8')));
      } catch (error) {
        // Malformed messages can never succeed: straight to the DLQ for inspection.
        logger.error(
          { err: error, messageId: message.properties.messageId as unknown },
          'malformed job message',
        );
        broker.channel.nack(message, false, false);
        return;
      }
      try {
        const disposition = await options.handle(job, { redelivered: message.fields.redelivered });
        if (disposition === 'ack') broker.channel.ack(message);
        else broker.channel.nack(message, false, false); // dead-letter exchange → eval.jobs.dlq
      } catch (error) {
        // Infrastructure failure (e.g. database down) while handling: put the job back. The
        // attempt was counted, so a job that keeps crashing still ends in the DLQ.
        logger.error(
          { err: error, batchId: job.batchId, kind: job.kind ?? 'sheet' },
          'job handler failed; requeueing',
        );
        await new Promise((r) => setTimeout(r, 2_000));
        broker.channel.nack(message, false, true);
      }
    })();
    inflight.add(task);
    void task.finally(() => inflight.delete(task));
  };

  const { consumerTag } = await broker.channel.consume(Topology.jobsQueue, onMessage, {
    prefetch: options.concurrency,
    noAck: false,
  });
  logger.info(
    { queue: Topology.jobsQueue, prefetch: options.concurrency },
    'consuming evaluation jobs',
  );

  return {
    inFlight: () => inflight.size,
    async drain(timeoutMs) {
      if (draining) return;
      draining = true;
      await broker.channel.cancel(consumerTag).catch((error: unknown) => {
        logger.warn({ err: error }, 'could not cancel consumer cleanly');
      });
      logger.info({ inFlight: inflight.size }, 'stopped consuming; waiting for in-flight jobs');
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        Promise.allSettled([...inflight]),
        new Promise((r) => (timer = setTimeout(r, timeoutMs))),
      ]);
      clearTimeout(timer);
    },
  };
}
