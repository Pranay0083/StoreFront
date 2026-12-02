import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { moduleLogger } from '../../core/logger';
import { agentTools, type ToolContext, type ToolRegistry } from '../agent/tools';

const log = moduleLogger('mcp');

const MCP_CONTEXT: ToolContext = { user: null, channel: 'mcp', cart: [] };

/**
 * A stateless MCP server over every tool the registry offers anonymous MCP clients. It uses the
 * SDK's low-level server so that schemas, argument validation and result neutralising all come
 * from the registry, exactly as for the chat agent, rather than from the SDK's own zod handling.
 */
export function buildMcpServer(registry: ToolRegistry = agentTools): Server {
  const server = new Server({ name: 'storefront-mcp', version: '2.0.0' }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const tools = registry.definitions(MCP_CONTEXT);
    log.debug({ tools: tools.length }, 'MCP tools/list: listing the public tools');
    return {
      tools: tools.map(d => ({
        name: d.name,
        title: d.title,
        description: d.description,
        inputSchema: { ...d.parameters, type: 'object' as const },
      })),
    };
  });
  server.setRequestHandler(CallToolRequestSchema, async request => {
    log.debug({ tool: request.params.name }, 'MCP tools/call: running the tool as an anonymous client');
    const exec = await registry.execute(request.params.name, request.params.arguments, MCP_CONTEXT);
    log.debug({ tool: request.params.name, ok: exec.ok }, 'MCP tools/call: done');
    return {
      content: [{ type: 'text' as const, text: JSON.stringify(exec.result, null, 2) }],
      ...(exec.ok ? {} : { isError: true }),
    };
  });
  return server;
}
