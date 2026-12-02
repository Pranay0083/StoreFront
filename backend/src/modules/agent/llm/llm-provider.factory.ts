import type { Env } from '../../../core/config/env';
import { moduleLogger } from '../../../core/logger';
import { anthropicProvider } from './anthropic.provider';
import { groqProvider } from './groq.provider';
import type { LLMProvider } from './llm.types';
import { resilientProvider, type ResilientLLMProvider } from './resilient.provider';

const log = moduleLogger('agent.llm');

type LLMProviderConfig = Pick<Env, 'LLM_PROVIDER' | 'ANTHROPIC_API_KEY' | 'ANTHROPIC_MODEL' | 'GROQ_API_KEY' | 'GROQ_MODEL'>;

/**
 * The bare adapter for the configured vendor; `auto` prefers Claude when its key is present. Null
 * when no key is configured. The eval runner uses it directly, since it paces calls itself.
 */
export function createVendorProvider(config: LLMProviderConfig): LLMProvider | null {
  const choice = config.LLM_PROVIDER === 'auto' ? (config.ANTHROPIC_API_KEY ? 'anthropic' : 'groq') : config.LLM_PROVIDER;
  if (choice === 'anthropic') return config.ANTHROPIC_API_KEY ? anthropicProvider(config.ANTHROPIC_API_KEY, config.ANTHROPIC_MODEL) : null;
  return config.GROQ_API_KEY ? groqProvider(config.GROQ_API_KEY, config.GROQ_MODEL) : null;
}

/** The configured vendor with retries and a circuit breaker, as the API serves it. */
export function createLLMProvider(config: LLMProviderConfig): ResilientLLMProvider | null {
  const vendor = createVendorProvider(config);
  log.debug({ setting: config.LLM_PROVIDER, provider: vendor?.name ?? null, model: vendor?.model ?? null }, 'LLM: chose the provider');
  return vendor ? resilientProvider(vendor) : null;
}

let current: LLMProvider | null | undefined;

/** Stores the assistant's model once at startup (null when no key is configured), like `config()`. */
export function setLlmProvider(provider: LLMProvider | null): void {
  current = provider;
}

/** The assistant's model, or null when none is configured. */
export function llmProvider(): LLMProvider | null {
  if (current === undefined) throw new Error('LLM provider not set: call setLlmProvider() at startup');
  return current;
}
