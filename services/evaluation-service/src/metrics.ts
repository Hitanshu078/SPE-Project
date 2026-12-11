import {
  Counter,
  createServiceMetrics,
  Gauge,
  Histogram,
  type ServiceMetrics,
} from '@yoursarthi/common';

/**
 * Evaluation metrics (blueprint §9.5). Together with RabbitMQ's queue depth and the worker
 * replica count from kube-state-metrics, they make up the "Evaluation Autoscaling" dashboard.
 */
export interface EvaluationMetrics extends ServiceMetrics {
  jobs: Counter<'status'>;
  jobDuration: Histogram<'status'>;
  inflight: Gauge;
  llmRequests: Counter<'provider' | 'model' | 'status'>;
  llmDuration: Histogram<'provider' | 'model'>;
  llmTokens: Counter<'provider' | 'model' | 'direction'>;
  validationFailures: Counter<'reason'>;
  rubricJobs: Counter<'status'>;
}

export function createEvaluationMetrics(
  service: 'evaluation-service' | 'evaluation-worker',
): EvaluationMetrics {
  const base = createServiceMetrics(service);
  const registers = [base.registry];

  const metrics: EvaluationMetrics = {
    ...base,
    jobs: new Counter({
      name: 'evaluation_jobs_total',
      help: 'Evaluation jobs by outcome (evaluated, needs_review, failed, retried, skipped)',
      labelNames: ['status'],
      registers,
    }),
    jobDuration: new Histogram({
      name: 'evaluation_job_duration_seconds',
      help: 'Time from picking up a job to acking it',
      labelNames: ['status'],
      buckets: [1, 2, 5, 10, 20, 30, 60, 120, 300],
      registers,
    }),
    inflight: new Gauge({
      name: 'evaluation_inflight_jobs',
      help: 'Jobs currently being processed by this worker',
      registers,
    }),
    llmRequests: new Counter({
      name: 'llm_requests_total',
      help: 'LLM calls by provider, model and outcome',
      labelNames: ['provider', 'model', 'status'],
      registers,
    }),
    llmDuration: new Histogram({
      name: 'llm_request_duration_seconds',
      help: 'LLM call latency',
      labelNames: ['provider', 'model'],
      buckets: [0.5, 1, 2, 5, 10, 20, 30, 60, 120],
      registers,
    }),
    llmTokens: new Counter({
      name: 'llm_tokens_total',
      help: 'Tokens sent to and received from the LLM (cost tracking)',
      labelNames: ['provider', 'model', 'direction'],
      registers,
    }),
    validationFailures: new Counter({
      name: 'evaluation_validation_failures_total',
      help: 'AI outputs rejected by validation, by reason',
      labelNames: ['reason'],
      registers,
    }),
    rubricJobs: new Counter({
      name: 'evaluation_rubric_jobs_total',
      help: 'Rubric generation jobs by outcome (ready, partial, failed, retried, skipped)',
      labelNames: ['status'],
      registers,
    }),
  };

  // Start every outcome at 0. Workers are short-lived (KEDA), and Prometheus cannot see the first
  // increment of a series that appears with the value 1.
  for (const status of ['evaluated', 'needs_review', 'failed', 'retried', 'skipped']) {
    metrics.jobs.inc({ status }, 0);
  }
  return metrics;
}
