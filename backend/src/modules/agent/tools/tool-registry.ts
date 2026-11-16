import type { PendingActionView } from '@storefront/contracts';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { AppError } from '../../../core/errors';
import { logger } from '../../../core/logger';
import type { LLMToolSpec } from '../llm/llm.types';
import { neutralizeToolResult } from '../safety/untrusted-content';
import type { AgentTool, ToolContext, ToolExecution, ToolResult } from './agent-tool';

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
export class ToolRegistry {
  private readonly tools = new Map<string, AgentTool>();
  private readonly specs = new Map<string, ToolDefinition>();

  register(...tools: AgentTool[]): this {
    for (const tool of tools) {
      if (this.tools.has(tool.name)) throw new Error(`Duplicate tool ${tool.name}`);
      this.tools.set(tool.name, tool);
      this.specs.set(tool.name, { name: tool.name, title: tool.title, description: tool.description, parameters: parameters(tool) });
    }
    return this;
  }

  get(name: string): AgentTool | undefined {
    return this.tools.get(name);
  }

  definitions(ctx: Pick<ToolContext, 'user' | 'channel'>): ToolDefinition[] {
    return [...this.tools.values()].filter(t => t.availableIn(ctx)).map(t => this.specs.get(t.name)!);
  }

  /**
   * Parses raw arguments (model JSON text or an MCP client's object), validates them, enforces
   * access, and neutralises the result for whoever hands it to a model. Never throws.
   */
  async execute(name: string, rawArgs: string | Record<string, unknown> | undefined, ctx: ToolContext): Promise<ToolExecution> {
    const outcome = await this.run(name, rawArgs, ctx);
    return { ...outcome, result: neutralizeToolResult(outcome.result) };
  }

  private async run(name: string, rawArgs: string | Record<string, unknown> | undefined, ctx: ToolContext): Promise<ToolExecution> {
    const tool = this.tools.get(name);
    if (!tool || !tool.availableIn(ctx)) {
      return { ok: false, result: { error: tool ? `${name} needs the customer to be signed in` : `Unknown tool ${name}` } };
    }
    let input: unknown = rawArgs;
    if (typeof rawArgs === 'string') {
      try {
        input = JSON.parse(rawArgs || '{}');
      } catch {
        return { ok: false, result: { error: 'Tool arguments were not valid JSON' } };
      }
    }
    const parsed = tool.schema.safeParse(trimStrings(input ?? {}));
    if (!parsed.success) {
      return {
        ok: false,
        result: { error: 'Invalid arguments', issues: parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`) },
      };
    }
    let result: ToolResult;
    try {
      result = await tool.execute(parsed.data, ctx);
    } catch (err) {
      if (!(err instanceof AppError)) logger.error({ err, tool: name }, 'Agent tool failed');
      return { ok: false, result: { error: err instanceof AppError ? err.message : 'The tool failed unexpectedly' } };
    }
    if (typeof result.error === 'string') return { ok: false, result };
    return { ok: true, result, action: tool.intent && isPendingAction(result.pendingAction) ? result.pendingAction : undefined };
  }
}
