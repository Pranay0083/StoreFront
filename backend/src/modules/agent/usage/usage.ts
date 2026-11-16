import type { AgentUsage } from '@storefront/contracts';

export const noUsage = (): AgentUsage => ({ inputTokens: 0, outputTokens: 0, costUsd: 0, llmCalls: 0 });

export const addUsage = (a: AgentUsage, b: AgentUsage): AgentUsage => ({
  inputTokens: a.inputTokens + b.inputTokens,
  outputTokens: a.outputTokens + b.outputTokens,
  costUsd: a.costUsd + b.costUsd,
  llmCalls: a.llmCalls + b.llmCalls,
});
