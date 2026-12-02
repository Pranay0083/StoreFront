import Anthropic from '@anthropic-ai/sdk';
import { moduleLogger } from '../../../core/logger';
import type { GenerateOptions, LLMMessage, LLMProvider, LLMRequest, LLMResponse, LLMStopReason } from './llm.types';

type BetaMessageParam = Anthropic.Beta.Messages.BetaMessageParam;
type BetaContentBlock = Anthropic.Beta.Messages.BetaContentBlock;
type BetaContentBlockParam = Anthropic.Beta.Messages.BetaContentBlockParam;
type BetaToolResultBlockParam = Anthropic.Beta.Messages.BetaToolResultBlockParam;

const log = moduleLogger('agent.llm.anthropic');

const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

/**
 * Consecutive tool results must travel in a single user turn, and assistant turns produced in
 * this tool loop are replayed with their native content so thinking blocks survive unchanged.
 */
export function toAnthropicMessages(messages: LLMMessage[]): BetaMessageParam[] {
  const out: BetaMessageParam[] = [];
  for (const m of messages) {
    if (m.role === 'user') {
      out.push({ role: 'user', content: m.content });
    } else if (m.role === 'assistant') {
      if (Array.isArray(m.native)) {
        out.push({ role: 'assistant', content: m.native as BetaContentBlockParam[] });
        continue;
      }
      const blocks: BetaContentBlockParam[] = [];
      if (m.content) blocks.push({ type: 'text', text: m.content });
      for (const c of m.toolCalls ?? []) blocks.push({ type: 'tool_use', id: c.id, name: c.name, input: safeJson(c.arguments) });
      out.push({ role: 'assistant', content: blocks.length ? blocks : m.content });
    } else {
      const result: BetaToolResultBlockParam = { type: 'tool_result', tool_use_id: m.toolCallId, content: m.content, is_error: m.isError };
      const last = out[out.length - 1];
      if (last?.role === 'user' && Array.isArray(last.content) && last.content.every(b => b.type === 'tool_result')) {
        last.content.push(result);
      } else {
        out.push({ role: 'user', content: [result] });
      }
    }
  }
  return out;
}

/**
 * Claude needs a tool call's input as an object. Arguments that are not a JSON object were already
 * answered with an "invalid JSON" tool error by the registry, so replaying them as {} loses nothing.
 */
function safeJson(text: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(text || '{}');
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const STOP: Record<string, LLMStopReason> = { tool_use: 'tool_use', max_tokens: 'max_tokens', refusal: 'refusal' };

/** Claude Messages API: streaming, server-side refusal fallback, adaptive thinking. The key stays in the client's closure. */
export function anthropicProvider(apiKey: string, model: string, client?: Anthropic): LLMProvider {
  const api = client ?? new Anthropic({ apiKey, maxRetries: 0 });
  return {
    name: 'anthropic',
    model,
    async generate(request: LLMRequest, options: GenerateOptions = {}): Promise<LLMResponse> {
      const started = Date.now();
      log.debug(
        {
          model,
          messages: request.messages.length,
          tools: request.tools.length,
          maxTokens: request.maxTokens,
          streaming: !!options.onText,
        },
        'Anthropic: sending the request',
      );
      const stream = api.beta.messages.stream(
        {
          model,
          max_tokens: request.maxTokens,
          system: request.system,
          messages: toAnthropicMessages(request.messages),
          tools: request.tools.map(t => ({
            name: t.name,
            description: t.description,
            input_schema: t.parameters as Anthropic.Beta.Messages.BetaTool.InputSchema,
            eager_input_streaming: true,
          })),
          output_config: { effort: 'low' },
          betas: [FALLBACK_BETA],
          fallbacks: 'default',
        },
        { signal: options.signal },
      );
      if (options.onText) {
        const onText = options.onText;
        stream.on('text', delta => onText(delta));
      }
      const message = await stream.finalMessage();
      const blocks = message.content as BetaContentBlock[];
      const refused = message.stop_reason === 'refusal';
      const toolCalls = refused
        ? []
        : blocks.flatMap(b => (b.type === 'tool_use' ? [{ id: b.id, name: b.name, arguments: JSON.stringify(b.input ?? {}) }] : []));
      const content = refused
        ? ''
        : blocks
            .flatMap(b => (b.type === 'text' ? [b.text] : []))
            .join('')
            .trim();
      const stopReason = STOP[message.stop_reason ?? ''] ?? 'end';
      log.debug(
        {
          model: message.model,
          stopReason,
          toolCalls: toolCalls.map(c => c.name),
          inputTokens: message.usage.input_tokens,
          outputTokens: message.usage.output_tokens,
          durationMs: Date.now() - started,
        },
        'Anthropic: got the response',
      );
      return {
        content,
        toolCalls,
        stopReason,
        usage: { inputTokens: message.usage.input_tokens, outputTokens: message.usage.output_tokens },
        model: message.model,
        native: blocks,
      };
    },
  };
}
