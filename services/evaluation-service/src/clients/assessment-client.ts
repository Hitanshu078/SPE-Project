import { AppError } from '@yoursarthi/common';
import { BloomLevel, Difficulty, ErrorCode, type PaperSnapshot } from '@yoursarthi/contracts';
import { z } from 'zod';

/**
 * The response is validated even though it comes from our own service: it crosses a network
 * and a deployment boundary, and the worker relies on its shape for grading.
 */
const snapshotSchema = z.object({
  paperId: z.uuid(),
  title: z.string().min(1),
  courseCode: z.string().min(1),
  instructions: z.string(),
  totalMarks: z.number().positive(),
  approvedAt: z.string(),
  approvedBy: z.string(),
  questions: z
    .array(
      z.object({
        questionId: z.uuid(),
        position: z.number().int().positive(),
        text: z.string(),
        maxMarks: z.number().positive(),
        coCode: z.string(),
        bloomLevel: z.enum(Object.values(BloomLevel) as [BloomLevel, ...BloomLevel[]]),
        difficulty: z.enum(Object.values(Difficulty) as [Difficulty, ...Difficulty[]]),
        modelAnswer: z.string(),
        rubric: z.array(z.object({ criterion: z.string(), marks: z.number() })),
      }),
    )
    .min(1),
});

export interface AssessmentClient {
  /**
   * The approved paper, fetched with the caller's own access token (so the Assessment Service
   * applies its own authorization). 404 if missing, 409 PAPER_NOT_APPROVED if not approved,
   * 503 DEPENDENCY_UNAVAILABLE if the service cannot be reached.
   */
  getSnapshot(paperId: string, accessToken: string): Promise<PaperSnapshot>;
}

export interface AssessmentClientOptions {
  baseUrl: string;
  timeoutMs: number;
  fetch?: typeof fetch;
  /** Delay before the single retry (jittered). */
  retryDelayMs?: () => number;
}

const unavailable = (cause?: unknown) =>
  new AppError(503, ErrorCode.DEPENDENCY_UNAVAILABLE, 'The Assessment Service is unavailable', {
    cause,
    headers: { 'Retry-After': '5' },
  });

/** Sync REST call with a short timeout and one jittered retry (it is an idempotent GET). */
export function createAssessmentClient(options: AssessmentClientOptions): AssessmentClient {
  const fetchFn = options.fetch ?? fetch;
  const retryDelay = options.retryDelayMs ?? (() => 100 + Math.random() * 200);

  async function once(paperId: string, accessToken: string): Promise<Response> {
    return fetchFn(`${options.baseUrl}/api/v1/assessment/papers/${paperId}/snapshot`, {
      headers: { Accept: 'application/json', Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(options.timeoutMs),
    });
  }

  return {
    async getSnapshot(paperId, accessToken) {
      let response: Response | undefined;
      let lastError: unknown;
      for (let attempt = 1; attempt <= 2 && !response; attempt++) {
        try {
          const r = await once(paperId, accessToken);
          if (r.status >= 500 && attempt === 1) {
            lastError = new Error(`HTTP ${r.status}`);
          } else {
            response = r;
          }
        } catch (error) {
          lastError = error;
        }
        if (!response && attempt === 1) await new Promise((r) => setTimeout(r, retryDelay()));
      }
      if (!response) throw unavailable(lastError);

      const body = (await response.json().catch(() => null)) as {
        data?: { snapshot?: unknown };
        error?: { code?: string; message?: string };
      } | null;

      switch (response.status) {
        case 200: {
          const parsed = snapshotSchema.safeParse(body?.data?.snapshot);
          if (!parsed.success) throw unavailable(parsed.error);
          return parsed.data;
        }
        case 404:
          throw new AppError(404, ErrorCode.NOT_FOUND, 'Paper not found');
        case 409:
          throw new AppError(
            409,
            ErrorCode.PAPER_NOT_APPROVED,
            'Only approved papers can be evaluated. Submit the paper for moderation first.',
          );
        case 403:
          throw new AppError(403, ErrorCode.FORBIDDEN, 'You do not have access to this paper');
        default:
          // 401 here means our token was accepted by us but not by them: a configuration
          // mismatch between services, not the caller's fault.
          throw unavailable(new Error(`unexpected HTTP ${response.status}`));
      }
    },
  };
}
