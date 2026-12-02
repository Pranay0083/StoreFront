import type { CartLine, PendingActionView } from '@storefront/contracts';
import type { z } from 'zod';
import type { AuthUser } from '../../../core/http/types';

type ToolChannel = 'widget' | 'mcp';

/** `customer` tools need a signed-in user; `public` tools also work for guests and MCP clients. */
type ToolAccess = 'public' | 'customer';

export interface ToolContext {
  user: AuthUser | null;
  channel: ToolChannel;
  sessionId?: string;
  /** The shopper's bag: the server cart for signed-in users, the widget's lines for guests. */
  cart: CartLine[];
}

export type ToolResult = Record<string, unknown>;

export type AnyObjectSchema = z.ZodObject<z.ZodRawShape>;

/** One tool the assistant (and, for public ones, MCP clients) can call: plain data plus its `execute` function. */
export interface AgentTool<S extends AnyObjectSchema = AnyObjectSchema> {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly schema: S;
  readonly access: ToolAccess;
  readonly channels: readonly ToolChannel[];
  /**
   * Set on write tools, which only ever propose a change the customer must confirm: the customer's
   * own latest message must match it before the agent may call the tool.
   */
  readonly intent?: RegExp;
  execute(args: z.infer<S>, ctx: ToolContext): Promise<ToolResult>;
}

type ToolSpec<S extends AnyObjectSchema> = Omit<AgentTool<S>, 'access' | 'channels'> & Partial<Pick<AgentTool<S>, 'access' | 'channels'>>;

/** A tool that is public and offered on both the chat widget and MCP unless the spec says otherwise. */
export function defineTool<S extends AnyObjectSchema>(spec: ToolSpec<S>): AgentTool<S> {
  return { access: 'public', channels: ['widget', 'mcp'], ...spec };
}

export function availableIn(tool: Pick<AgentTool, 'access' | 'channels'>, ctx: Pick<ToolContext, 'user' | 'channel'>): boolean {
  if (!tool.channels.includes(ctx.channel)) return false;
  return tool.access === 'public' || ctx.user !== null;
}

export interface ToolExecution {
  ok: boolean;
  /** Safe to hand to a model: instruction-like text in it has been neutralised. */
  result: ToolResult;
  action?: PendingActionView;
}
