import type { Request, Response } from 'express';
import { TOOL_DEFINITIONS, executeCoachTool } from '../shared/agent-tools.ts';
import type { CoachStore } from '../shared/db-interface.ts';
import type { SyncResult } from '../shared/types.ts';
import { safeCompareStrings, verifyMcpToken } from './auth.ts';

interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

const MCP_PROTOCOL_VERSION = '2025-03-26';

function jsonRpcError(id: string | number | null | undefined, code: number, message: string) {
  return {
    jsonrpc: '2.0',
    id: id ?? null,
    error: { code, message },
  };
}

function verifyMcpRequestAuth(req: Request): { ok: boolean; status: number; error?: string } {
  const configured = process.env.MCP_TOKEN?.trim();
  if (!configured) {
    return { ok: false, status: 503, error: 'MCP_TOKEN is not configured on the server.' };
  }
  // Option 1: Secret URL path (/mcp/<MCP_TOKEN>) — works with Claude custom connectors without beta headers
  const pathToken = typeof req.params?.secret === 'string' ? req.params.secret.trim() : '';
  if (pathToken) {
    return safeCompareStrings(pathToken, configured)
      ? { ok: true, status: 200 }
      : { ok: false, status: 401, error: 'Invalid MCP secret URL.' };
  }
  // Option 2: Bearer / x-mcp-token header on /mcp
  return verifyMcpToken(req);
}

/**
 * Remote MCP Server implementing Streamable HTTP transport.
 * Supports both `/mcp/<MCP_TOKEN>` (secret URL path fallback) and `/mcp` with bearer header.
 */
export function createMcpHandler(store: CoachStore, runSync: () => Promise<SyncResult>) {
  return async (req: Request, res: Response): Promise<void> => {
    const auth = verifyMcpRequestAuth(req);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }

    if (req.method === 'GET') {
      res.status(405).json({ error: 'Use HTTP POST with JSON-RPC messages for this stateless MCP endpoint.' });
      return;
    }

    if (req.method === 'DELETE') {
      res.status(204).end();
      return;
    }

    const body = req.body as JsonRpcRequest | JsonRpcRequest[];
    const handleOne = async (msg: JsonRpcRequest) => {
      if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
        return jsonRpcError(msg?.id, -32600, 'Invalid JSON-RPC request');
      }

      switch (msg.method) {
        case 'initialize':
          return {
            jsonrpc: '2.0',
            id: msg.id ?? null,
            result: {
              protocolVersion: MCP_PROTOCOL_VERSION,
              capabilities: {
                tools: { listChanged: false },
              },
              serverInfo: {
                name: 'leetcode-coach-mcp',
                version: '1.0.0',
              },
            },
          };

        case 'notifications/initialized':
          return null;

        case 'ping':
          return {
            jsonrpc: '2.0',
            id: msg.id ?? null,
            result: {},
          };

        case 'tools/list':
          return {
            jsonrpc: '2.0',
            id: msg.id ?? null,
            result: {
              tools: TOOL_DEFINITIONS.map((t) => ({
                name: t.name,
                description: t.description,
                inputSchema: t.jsonSchema,
              })),
            },
          };

        case 'tools/call': {
          const toolName = String(msg.params?.name ?? '');
          const args = (msg.params?.arguments ?? {}) as Record<string, unknown>;
          const out = await executeCoachTool(toolName, args, { store, runSync });
          return {
            jsonrpc: '2.0',
            id: msg.id ?? null,
            result: {
              content: [{ type: 'text', text: JSON.stringify(out.data, null, 2) }],
              isError: !out.ok,
            },
          };
        }

        default:
          return jsonRpcError(msg.id, -32601, `Method not found: ${msg.method}`);
      }
    };

    if (Array.isArray(body)) {
      const results = (await Promise.all(body.map(handleOne))).filter(Boolean);
      if (results.length === 0) {
        res.status(202).end();
        return;
      }
      res.status(200).json(results);
      return;
    }

    const result = await handleOne(body);
    if (result === null) {
      res.status(202).end();
      return;
    }
    res.status(200).json(result);
  };
}
