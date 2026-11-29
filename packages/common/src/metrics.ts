import type { RequestHandler } from 'express';
import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from 'prom-client';

export { Counter, Gauge, Histogram, Registry };

export interface ServiceMetrics {
  registry: Registry;
  /** RED metrics (rate, errors, duration) for every HTTP request. */
  httpMetrics: RequestHandler;
  /** GET /metrics in Prometheus text format. */
  metricsHandler: RequestHandler;
}

/**
 * One Prometheus registry per process, with Node.js runtime metrics, a `build_info` gauge (so
 * Grafana can show which version is running) and HTTP RED metrics labelled by route pattern.
 */
export function createServiceMetrics(service: string, version = '0.1.0'): ServiceMetrics {
  const registry = new Registry();
  registry.setDefaultLabels({ service });
  collectDefaultMetrics({ register: registry });

  new Gauge({
    name: 'build_info',
    help: 'Build information; always 1',
    labelNames: ['version'],
    registers: [registry],
  }).set({ version: process.env.APP_VERSION ?? version }, 1);

  const requests = new Counter({
    name: 'http_requests_total',
    help: 'HTTP requests by method, route and status code',
    labelNames: ['method', 'route', 'status'],
    registers: [registry],
  });
  const duration = new Histogram({
    name: 'http_request_duration_seconds',
    help: 'HTTP request duration in seconds',
    labelNames: ['method', 'route', 'status'],
    buckets: [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
    registers: [registry],
  });

  const httpMetrics: RequestHandler = (req, res, next) => {
    if (req.path === '/metrics' || req.path.startsWith('/health/')) {
      next();
      return;
    }
    const stop = duration.startTimer();
    res.on('finish', () => {
      // The matched route pattern (e.g. /papers/:id), never the raw URL: ids in labels would
      // create one time series per resource and overwhelm Prometheus.
      const route =
        typeof (req.route as { path?: unknown } | undefined)?.path === 'string'
          ? `${req.baseUrl}${(req.route as { path: string }).path}`
          : 'unmatched';
      const labels = { method: req.method, route, status: String(res.statusCode) };
      requests.inc(labels);
      stop(labels);
    });
    next();
  };

  const metricsHandler: RequestHandler = async (_req, res) => {
    res.setHeader('Content-Type', registry.contentType);
    res.send(await registry.metrics());
  };

  return { registry, httpMetrics, metricsHandler };
}
