import { config } from '../../../core/config/env';
import type { LLMUsage } from './llm.types';

type PricingTable = Record<string, { input: number; output: number }>;

/** USD per million tokens. Groq rates are list-price estimates; override with AGENT_MODEL_PRICING. */
const DEFAULT_MODEL_PRICING: PricingTable = {
  'claude-opus-5-5': { input: 4, output: 20 },
  'claude-sonnet-5-5': { input: 2, output: 10 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5 },
  'openai/gpt-oss-120b': { input: 0.15, output: 0.6 },
  'openai/gpt-oss-20b': { input: 0.1, output: 0.5 },
  'llama-3.3-70b-versatile': { input: 0.59, output: 0.79 },
};

/** The default rates with the overrides from an AGENT_MODEL_PRICING JSON string applied on top. */
export function pricingTable(json?: string): PricingTable {
  if (!json) return DEFAULT_MODEL_PRICING;
  const overrides = JSON.parse(json) as PricingTable;
  return { ...DEFAULT_MODEL_PRICING, ...overrides };
}

let parsed: { json: string | undefined; table: PricingTable } | undefined;

/** The table for the current configuration, parsed once per distinct AGENT_MODEL_PRICING value. */
function configuredTable(): PricingTable {
  const json = config().AGENT_MODEL_PRICING;
  if (!parsed || parsed.json !== json) parsed = { json, table: pricingTable(json) };
  return parsed.table;
}

/** Estimated cost in USD; unknown models cost 0 so they show up as gaps rather than wrong numbers. */
export function costUsd(model: string, usage: LLMUsage, table: PricingTable = configuredTable()): number {
  const rate = table[model];
  if (!rate) return 0;
  return (usage.inputTokens * rate.input + usage.outputTokens * rate.output) / 1_000_000;
}
