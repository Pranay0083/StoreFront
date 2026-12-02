import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { Request, Response } from 'express';
import { moduleLogger } from '../../core/logger';
import { buildMcpServer } from './mcp.server';

const log = moduleLogger('mcp.http');

/** JSON-RPC method and, for a tool call, the tool name; never its arguments. */
const rpcSummary = (body: unknown) => {
  const rpc = (body ?? {}) as { method?: unknown; params?: { name?: unknown } };
  return {
    method: typeof rpc.method === 'string' ? rpc.method : null,
    tool: typeof rpc.params?.name === 'string' ? rpc.params.name : null,
  };
};

export const post = async (req: Request, res: Response) => {
  log.debug(rpcSummary(req.body), 'HTTP POST /mcp: request received, opening a stateless MCP server');
  const server = buildMcpServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => {
    void transport.close();
    void server.close();
  });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
    log.debug({ ...rpcSummary(req.body), status: res.statusCode }, 'HTTP POST /mcp: handled');
  } catch (err) {
    log.error({ err }, 'MCP request failed');
    if (!res.headersSent) {
      res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal server error' }, id: null });
    }
  }
};

export const unsupported = (req: Request, res: Response) => {
  log.debug({ method: req.method }, 'HTTP /mcp: refusing a non-POST request (the endpoint is stateless)');
  res.status(405).json({
    jsonrpc: '2.0',
    error: { code: -32000, message: 'Method not allowed. This MCP endpoint is stateless — use POST.' },
    id: null,
  });
};
