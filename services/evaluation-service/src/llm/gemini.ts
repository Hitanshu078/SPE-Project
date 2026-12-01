import { ApiError, GoogleGenAI, type GenerateContentResponse, type Part } from '@google/genai';
import { aiEvaluationJsonSchema } from '../domain/ai-output.js';
import { aiRubricJsonSchema } from '../domain/rubric.js';
import {
  buildEvaluationPrompt,
  buildRepairPrompt,
  buildRubricPrompt,
  RUBRIC_SYSTEM_INSTRUCTION,
  SYSTEM_INSTRUCTION,
} from './prompt.js';
import {
  PermanentError,
  TransientError,
  type EvaluationRequest,
  type LlmProvider,
  type LlmResponse,
  type RepairContext,
  type RubricRequest,
} from './provider.js';
import { createRateLimiter, type RateLimiter } from './rate-limiter.js';

/** The slice of the SDK this provider uses, so tests can substitute a fake. */
export interface GenerateContentClient {
  generateContent(
    params: Parameters<GoogleGenAI['models']['generateContent']>[0],
  ): Promise<GenerateContentResponse>;
}

export interface GeminiOptions {
  apiKey: string;
  model: string;
  maxRequestsPerMinute: number;
  timeoutMs: number;
  /** Injected in tests. */
  client?: GenerateContentClient;
  rateLimiter?: RateLimiter;
}

/** HTTP statuses after which the same request may succeed later. */
const TRANSIENT_STATUSES = new Set([408, 409, 429, 500, 502, 503, 504]);

/**
 * Maps SDK and network errors to Transient/Permanent. Credentials problems (401/403) are treated
 * as transient on purpose: they affect every sheet, and once the key is fixed the retried jobs
 * succeed instead of every sheet having been failed permanently.
 */
export function classifyGeminiError(error: unknown): TransientError | PermanentError {
  if (error instanceof TransientError || error instanceof PermanentError) return error;
  if (error instanceof ApiError) {
    if (TRANSIENT_STATUSES.has(error.status) || error.status === 401 || error.status === 403) {
      return new TransientError(`Gemini API error ${error.status}`, { cause: error });
    }
    // 400 INVALID_ARGUMENT: typically a corrupt or unsupported file. Retrying will not help.
    return new PermanentError(
      `Gemini rejected the request (${error.status}): ${error.message.slice(0, 200)}`,
      {
        cause: error,
      },
    );
  }
  // fetch failures, DNS, resets, our own timeout abort.
  return new TransientError(`Gemini request failed: ${(error as Error).message}`, { cause: error });
}

function toResponse(response: GenerateContentResponse): LlmResponse {
  const blockReason = response.promptFeedback?.blockReason;
  if (blockReason) {
    throw new PermanentError(`Gemini refused the request (${blockReason})`);
  }
  const text = response.text ?? '';
  let raw: unknown = text;
  try {
    raw = JSON.parse(text);
  } catch {
    // Left as text; validation reports it as "not JSON" and the worker asks for a repair.
  }
  return {
    raw,
    usage: {
      inputTokens: response.usageMetadata?.promptTokenCount ?? 0,
      outputTokens: response.usageMetadata?.candidatesTokenCount ?? 0,
    },
  };
}

export function createGeminiProvider(options: GeminiOptions): LlmProvider {
  const client: GenerateContentClient =
    options.client ?? new GoogleGenAI({ apiKey: options.apiKey }).models;
  const limiter = options.rateLimiter ?? createRateLimiter(options.maxRequestsPerMinute);

  /** One rate-limited, time-boxed, JSON-mode request; errors classified for the worker. */
  async function generate(
    parts: Part[],
    systemInstruction: string,
    responseJsonSchema: unknown,
  ): Promise<LlmResponse> {
    await limiter.acquire();
    const abort = AbortSignal.timeout(options.timeoutMs);
    try {
      const response = await client.generateContent({
        model: options.model,
        contents: [{ role: 'user', parts }],
        config: {
          systemInstruction,
          temperature: 0,
          responseMimeType: 'application/json',
          responseJsonSchema,
          abortSignal: abort,
          httpOptions: { timeout: options.timeoutMs },
        },
      });
      return toResponse(response);
    } catch (error) {
      throw classifyGeminiError(error);
    }
  }

  function evaluateSheet(request: EvaluationRequest, extraText?: string): Promise<LlmResponse> {
    const parts: Part[] = [
      { text: buildEvaluationPrompt(request.snapshot) },
      // PDFs and images go inline (base64). Uploads are capped well below the inline limit.
      {
        inlineData: { mimeType: request.file.mimeType, data: request.file.data.toString('base64') },
      },
      ...(extraText ? [{ text: extraText }] : []),
    ];
    return generate(parts, SYSTEM_INSTRUCTION, aiEvaluationJsonSchema);
  }

  function generateRubric(request: RubricRequest, repair?: RepairContext): Promise<LlmResponse> {
    const parts: Part[] = [
      { text: buildRubricPrompt(request.snapshot, request.questions) },
      ...(repair ? [{ text: buildRepairPrompt(repair.previous, repair.problems) }] : []),
    ];
    return generate(parts, RUBRIC_SYSTEM_INSTRUCTION, aiRubricJsonSchema);
  }

  return {
    name: 'gemini',
    model: options.model,
    evaluate: (request) => evaluateSheet(request),
    repair: (request, previous, problems) =>
      evaluateSheet(request, buildRepairPrompt(previous, problems)),
    generateRubric,
  };
}
