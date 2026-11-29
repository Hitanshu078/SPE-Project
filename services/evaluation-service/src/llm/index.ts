import type { AppConfig } from '../config/env.js';
import { createGeminiProvider } from './gemini.js';
import { createMockProvider } from './mock.js';
import type { LlmProvider } from './provider.js';

export function createLlmProvider(config: AppConfig['llm']): LlmProvider {
  if (config.provider === 'gemini') {
    if (!config.gemini.apiKey)
      throw new Error('GEMINI_API_KEY is required for LLM_PROVIDER=gemini');
    return createGeminiProvider({
      apiKey: config.gemini.apiKey,
      model: config.gemini.model,
      maxRequestsPerMinute: config.gemini.maxRpm,
      timeoutMs: config.gemini.timeoutMs,
    });
  }
  return createMockProvider(config.mock);
}

export * from './provider.js';
