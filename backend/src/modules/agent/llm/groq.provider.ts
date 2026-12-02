import Groq from 'groq-sdk';
import type { ChatCompletionMessageParam, ChatCompletionTool } from 'groq-sdk/resources/chat/completions';
import { moduleLogger } from '../../../core/logger';
import {
  ToolCallRejectedError,
  type GenerateOptions,
  type LLMMessage,
  type LLMProvider,
  type LLMRequest,
  type LLMResponse,
  type LLMStopReason,
  type LLMToolCall,
} from './llm.types';

const log = moduleLogger('agent.llm.groq');

function toGroqMessages(system: string, messages: LLMMessage[]): ChatCompletionMessageParam[] {
  const out: ChatCompletionMessageParam[] = [{ role: 'system', content: system }];
  for (const m of messages) {
    if (m.role === 'user') out.push({ role: 'user', content: m.content });
    else if (m.role === 'tool') out.push({ role: 'tool', tool_call_id: m.toolCallId, content: m.content });
    else
      out.push({
        role: 'assistant',
        content: m.content || null,
        ...(m.toolCalls?.length
          ? {
              tool_calls: m.toolCalls.map(c => ({
                id: c.id,
                type: 'function' as const,
                function: { name: c.name, arguments: c.arguments },
              })),
            }
          : {}),
      } as ChatCompletionMessageParam);
  }
  return out;
}

const stopReason = (finish: string | null | undefined, hasTools: boolean): LLMStopReason =>
  hasTools || finish === 'tool_calls' ? 'tool_use' : finish === 'length' ? 'max_tokens' : 'end';

/** Groq's 400 when it rejects the model's tool call for not matching the tool's schema. */
const isRejectedToolCall = (err: unknown) => (err as { error?: { code?: string } } | null)?.error?.code === 'tool_use_failed';

/**
 * Groq validates tool arguments itself and fails the whole completion when the model gets one wrong
 * (say `limit: 10` where the schema allows 8). Hand the rejected call back as an ordinary tool call
 * instead: the tool registry validates it, returns the problem to the model as a tool error, and
 * the model corrects itself rather than the customer seeing "the assistant is unavailable".
 */
function recoverRejectedToolCalls(err: unknown, model: string): LLMResponse | null {
  let generated: unknown;
  try {
    generated = JSON.parse((err as { error: { failed_generation?: string } }).error.failed_generation ?? '');
  } catch {
    return null;
  }
  const calls = (Array.isArray(generated) ? generated : [generated]).filter(
    (c): c is { name: string; arguments?: unknown } => typeof (c as { name?: unknown } | null)?.name === 'string',
  );
  if (!calls.length) return null;
  const batch = Date.now().toString(36);
  return {
    content: '',
    toolCalls: calls.map((c, i) => ({
      id: `rejected_${batch}_${i}`,
      name: c.name,
      arguments: typeof c.arguments === 'string' ? c.arguments : JSON.stringify(c.arguments ?? {}),
    })),
    stopReason: 'tool_use',
    // Groq does not report usage for a rejected generation.
    usage: { inputTokens: 0, outputTokens: 0 },
    model,
  };
}

/** Groq chat completions, streaming or not. The key stays in the client's closure. */
export function groqProvider(apiKey: string, model: string, client?: Groq): LLMProvider {
  const api = client ?? new Groq({ apiKey, maxRetries: 0 });

  async function complete(request: LLMRequest, options: GenerateOptions): Promise<LLMResponse> {
    const body = {
      model,
      messages: toGroqMessages(request.system, request.messages),
      ...(request.tools.length
        ? {
            tools: request.tools.map((t): ChatCompletionTool => ({
              type: 'function',
              function: { name: t.name, description: t.description, parameters: t.parameters },
            })),
            tool_choice: 'auto' as const,
          }
        : {}),
      temperature: 0.4,
      max_tokens: request.maxTokens,
    };
    if (!options.onText) {
      const completion = await api.chat.completions.create(body, { signal: options.signal });
      const msg = completion.choices[0].message;
      const toolCalls = (msg.tool_calls ?? []).map(c => ({ id: c.id, name: c.function.name, arguments: c.function.arguments || '{}' }));
      return {
        content: msg.content ?? '',
        toolCalls,
        stopReason: stopReason(completion.choices[0].finish_reason, toolCalls.length > 0),
        usage: { inputTokens: completion.usage?.prompt_tokens ?? 0, outputTokens: completion.usage?.completion_tokens ?? 0 },
        model: completion.model ?? model,
      };
    }

    const stream = await api.chat.completions.create({ ...body, stream: true }, { signal: options.signal });
    let content = '';
    let finish: string | null | undefined;
    let usage = { inputTokens: 0, outputTokens: 0 };
    const calls = new Map<number, LLMToolCall>();
    for await (const chunk of stream) {
      const choice = chunk.choices[0];
      const delta = choice?.delta;
      if (delta?.content) {
        content += delta.content;
        options.onText(delta.content);
      }
      for (const tc of delta?.tool_calls ?? []) {
        const call = calls.get(tc.index) ?? { id: '', name: '', arguments: '' };
        if (tc.id) call.id = tc.id;
        if (tc.function?.name) call.name += tc.function.name;
        if (tc.function?.arguments) call.arguments += tc.function.arguments;
        calls.set(tc.index, call);
      }
      if (choice?.finish_reason) finish = choice.finish_reason;
      const u = (chunk as { x_groq?: { usage?: { prompt_tokens?: number; completion_tokens?: number } } }).x_groq?.usage;
      if (u) usage = { inputTokens: u.prompt_tokens ?? 0, outputTokens: u.completion_tokens ?? 0 };
    }
    const toolCalls = [...calls.values()].map((c, i) => ({ ...c, id: c.id || `call_${i}`, arguments: c.arguments || '{}' }));
    return { content, toolCalls, stopReason: stopReason(finish, toolCalls.length > 0), usage, model };
  }

  return {
    name: 'groq',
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
        'Groq: sending the request',
      );
      let res: LLMResponse;
      try {
        res = await complete(request, options);
      } catch (err) {
        if (!isRejectedToolCall(err)) throw err;
        const recovered = recoverRejectedToolCalls(err, model);
        if (!recovered) {
          log.debug({ model }, 'Groq: rejected a tool call for its schema and it could not be recovered');
          throw new ToolCallRejectedError((err as Error).message, { cause: err });
        }
        log.debug(
          { model, toolCalls: recovered.toolCalls.map(c => c.name) },
          'Groq: rejected a tool call for its schema; handing it back for validation',
        );
        res = recovered;
      }
      log.debug(
        {
          model: res.model,
          stopReason: res.stopReason,
          toolCalls: res.toolCalls.map(c => c.name),
          inputTokens: res.usage.inputTokens,
          outputTokens: res.usage.outputTokens,
          durationMs: Date.now() - started,
        },
        'Groq: got the response',
      );
      return res;
    },
  };
}
