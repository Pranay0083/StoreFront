import type { PendingActionView } from '@storefront/contracts';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { AppError } from '../../../core/errors';
import { moduleLogger } from '../../../core/logger';
import type { LLMToolSpec } from '../llm/llm.types';
import { neutralizeToolResult } from '../safety/untrusted-content';
import { availableIn, type AgentTool, type ToolContext, type ToolExecution, type ToolResult } from './agent-tool';

const log = moduleLogger('agent.tools');

function parameters(tool: AgentTool): Record<string, unknown> {
  const { $schema: _schema, ...schema } = zodToJsonSchema(tool.schema, { target: 'openApi3', $refStrategy: 'none' }) as Record<
    string,
    unknown
  >;
  return schema;
}

const isPendingAction = (v: unknown): v is PendingActionView =>
  !!v && typeof v === 'object' && typeof (v as PendingActionView).id === 'string' && typeof (v as PendingActionView).type === 'string';

/** Models sometimes pad arguments (" L" for size L); trim every string before validating. */
const trimStrings = (value: unknown): unknown => {
  if (typeof value === 'string') return value.trim();
  if (Array.isArray(value)) return value.map(trimStrings);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, trimStrings(v)]));
  return value;
};

export interface ToolDefinition extends LLMToolSpec {
  title: string;
}

/** Single source of tool definitions for the chat agent and the MCP server. */
export interface ToolRegistry {
  get(name: string): AgentTool | undefined;
  definitions(ctx: Pick<ToolContext, 'user' | 'channel'>): ToolDefinition[];
  /**
   * Parses raw arguments (model JSON text or an MCP client's object), validates them, enforces
   * access, and neutralises the result for whoever hands it to a model. Never throws.
   */
  execute(name: string, rawArgs: string | Record<string, unknown> | undefined, ctx: ToolContext): Promise<ToolExecution>;
}

/** Builds the registry once; the JSON schema of each tool is computed here, not per request. */
export function createToolRegistry(tools: readonly AgentTool[]): ToolRegistry {
  const byName = new Map<string, AgentTool>();
  const specs = new Map<string, ToolDefinition>();
  for (const tool of tools) {
    if (byName.has(tool.name)) throw new Error(`Duplicate tool ${tool.name}`);
    byName.set(tool.name, tool);
    specs.set(tool.name, { name: tool.name, title: tool.title, description: tool.description, parameters: parameters(tool) });
  }

  async function run(name: string, rawArgs: string | Record<string, unknown> | undefined, ctx: ToolContext): Promise<ToolExecution> {
    const tool = byName.get(name);
    if (!tool || !availableIn(tool, ctx)) {
      log.debug({ tool: name, channel: ctx.channel, signedIn: !!ctx.user, known: !!tool }, 'Tool: refused, unknown or not available here');
      // The reason never names the tool: tool names in a result read as instructions to the output guard.
      const reason = !tool
        ? `Unknown tool ${name}`
        : !tool.channels.includes(ctx.channel)
          ? 'This tool is not available here'
          : 'This action needs the customer to be signed in';
      return { ok: false, result: { error: reason } };
    }
    let input: unknown = rawArgs;
    if (typeof rawArgs === 'string') {
      try {
        input = JSON.parse(rawArgs || '{}');
      } catch {
        log.debug({ tool: name }, 'Tool: refused, the arguments were not valid JSON');
        return { ok: false, result: { error: 'Tool arguments were not valid JSON' } };
      }
    }
    const parsed = tool.schema.safeParse(trimStrings(input ?? {}));
    if (!parsed.success) {
      log.debug({ tool: name, issues: parsed.error.issues.map(i => i.path.join('.')) }, 'Tool: refused, the arguments failed validation');
      return {
        ok: false,
        result: { error: 'Invalid arguments', issues: parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`) },
      };
    }
    const started = Date.now();
    log.debug({ tool: name, channel: ctx.channel, signedIn: !!ctx.user }, 'Tool: running');
    let result: ToolResult;
    try {
      result = await tool.execute(parsed.data, ctx);
    } catch (err) {
      if (!(err instanceof AppError)) log.error({ err, tool: name }, 'Agent tool failed');
      else log.debug({ tool: name, status: err.status }, 'Tool: the service refused the request');
      return { ok: false, result: { error: err instanceof AppError ? err.message : 'The tool failed unexpectedly' } };
    }
    const ok = typeof result.error !== 'string';
    const action = ok && tool.intent && isPendingAction(result.pendingAction) ? result.pendingAction : undefined;
    log.debug({ tool: name, ok, proposedAction: action?.id ?? null, durationMs: Date.now() - started }, 'Tool: done');
    if (!ok) return { ok: false, result };
    return { ok: true, result, action };
  }

  return {
    get: name => byName.get(name),
    definitions: ctx => tools.filter(t => availableIn(t, ctx)).map(t => specs.get(t.name)!),
    async execute(name, rawArgs, ctx) {
      const outcome = await run(name, rawArgs, ctx);
      return { ...outcome, result: neutralizeToolResult(outcome.result) };
    },
  };
}
