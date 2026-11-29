import type { Channel } from 'amqp-connection-manager';
import { EVALUATION_RESULT_APPROVED } from '@yoursarthi/contracts';

/**
 * RabbitMQ topology, declared as code and asserted idempotently by every process at startup
 * (and again after each reconnect). See docs/architecture/evaluation-service.md.
 *
 *   eval.jobs (direct) ──"evaluate"──▶ eval.jobs.q (quorum; KEDA watches its depth)
 *        ▲                                 │ nack(requeue=false)
 *        │ TTL expires                     ▼
 *   eval.retry.q (TTL = retry delay)   eval.dlx (direct) ──▶ eval.jobs.dlq
 *
 *   eval.progress (fanout)  worker → every API replica → Socket.io → browsers
 *   domain.events (topic)   "evaluation.result.approved" → results.evaluation-approved.q
 */
export const Topology = {
  jobsExchange: 'eval.jobs',
  jobsRoutingKey: 'evaluate',
  jobsQueue: 'eval.jobs.q',
  retryQueue: 'eval.retry.q',
  deadLetterExchange: 'eval.dlx',
  deadLetterRoutingKey: 'eval.jobs.dead',
  deadLetterQueue: 'eval.jobs.dlq',
  progressExchange: 'eval.progress',
  domainExchange: 'domain.events',
  /** Owned by the (future) Results Service; declared here so approved results wait for it. */
  resultsQueue: 'results.evaluation-approved.q',
} as const;

/**
 * Note: RabbitMQ refuses to redeclare a queue with different arguments (PRECONDITION_FAILED).
 * Changing EVAL_RETRY_DELAY therefore requires deleting eval.retry.q first (it is safe to delete
 * when empty; it is recreated on the next start).
 */
export async function assertTopology(
  channel: Channel,
  options: { retryDelayMs: number },
): Promise<void> {
  const t = Topology;
  await channel.assertExchange(t.jobsExchange, 'direct', { durable: true });
  await channel.assertExchange(t.deadLetterExchange, 'direct', { durable: true });
  await channel.assertExchange(t.progressExchange, 'fanout', { durable: true });
  await channel.assertExchange(t.domainExchange, 'topic', { durable: true });

  await channel.assertQueue(t.jobsQueue, {
    durable: true,
    arguments: {
      // Quorum queues are replicated and survive broker restarts; they are the recommended
      // durable queue type in RabbitMQ 3.8+.
      'x-queue-type': 'quorum',
      'x-dead-letter-exchange': t.deadLetterExchange,
      'x-dead-letter-routing-key': t.deadLetterRoutingKey,
    },
  });
  await channel.bindQueue(t.jobsQueue, t.jobsExchange, t.jobsRoutingKey);

  await channel.assertQueue(t.retryQueue, {
    durable: true,
    arguments: {
      'x-message-ttl': options.retryDelayMs,
      // When the delay expires the message goes back to the job exchange: a delayed retry with
      // no plugin and no timer in our code.
      'x-dead-letter-exchange': t.jobsExchange,
      'x-dead-letter-routing-key': t.jobsRoutingKey,
    },
  });

  await channel.assertQueue(t.deadLetterQueue, { durable: true });
  await channel.bindQueue(t.deadLetterQueue, t.deadLetterExchange, t.deadLetterRoutingKey);

  await channel.assertQueue(t.resultsQueue, {
    durable: true,
    arguments: { 'x-queue-type': 'quorum' },
  });
  await channel.bindQueue(t.resultsQueue, t.domainExchange, EVALUATION_RESULT_APPROVED);
}
