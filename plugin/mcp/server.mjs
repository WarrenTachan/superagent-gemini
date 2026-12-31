#!/usr/bin/env node
/**
 * SuperAgent Model Context Protocol (MCP) stdio server.
 * Compatible with Antigravity (mcp_config.json) and Gemini CLI (gemini-extension.json).
 *
 * Pure Node.js 22+ zero-dependency JSON-RPC 2.0 over stdio (newline-delimited JSON).
 * Never prints plain text to stdout — only JSON-RPC frames.
 */

import { existsSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import {
  TOOL_DEFINITIONS,
  RESOURCE_DEFINITIONS,
  PROMPT_DEFINITIONS,
  callTool,
  readResource,
  getPrompt,
} from './tools.mjs';
import { Denied } from '../../integrations/d1/ledger.mjs';

const SERVER_INFO = {
  name: 'superagent-gemini',
  title: 'Super Agent Gemini&Anti',
  version: '3.1.0',
};

const SUPPORTED_PROTOCOL_VERSIONS = new Set(['2025-03-26', '2024-11-05']);
const DEFAULT_PROTOCOL_VERSION = '2025-03-26';

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function sendResult(id, result) {
  send({ jsonrpc: '2.0', id, result });
}

function sendError(id, code, message) {
  send({ jsonrpc: '2.0', id, error: { code, message } });
}

export async function handleRpcMessage(msg, env = process.env) {
  if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    if (msg && Object.prototype.hasOwnProperty.call(msg, 'id')) {
      return { jsonrpc: '2.0', id: msg.id, error: { code: -32600, message: 'Invalid Request' } };
    }
    return null;
  }

  const { id, method, params } = msg;
  const isNotification = id === undefined;

  try {
    switch (method) {
      case 'initialize': {
        const requested = params?.protocolVersion;
        const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.has(requested)
          ? requested
          : DEFAULT_PROTOCOL_VERSION;
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion,
            capabilities: {
              tools: { listChanged: false },
              resources: { subscribe: false, listChanged: false },
              prompts: { listChanged: false },
            },
            serverInfo: SERVER_INFO,
            instructions:
              'SuperAgent fail-closed budget ledger, GPT+Gemini routing catalog, deterministic reliability simulator, and telemetry tools. Never log secrets or enable live provider calls without explicit operator approval.',
          },
        };
      }

      case 'notifications/initialized':
      case 'notifications/cancelled':
        return null;

      case 'ping':
        return isNotification ? null : { jsonrpc: '2.0', id, result: {} };

      case 'tools/list':
        return {
          jsonrpc: '2.0',
          id,
          result: {
            tools: TOOL_DEFINITIONS,
          },
        };

      case 'tools/call': {
        const toolName = params?.name;
        const toolArgs = params?.arguments ?? {};
        if (typeof toolName !== 'string' || !toolName) {
          return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Missing tool name' } };
        }
        try {
          const data = await callTool(toolName, toolArgs, env);
          return {
            jsonrpc: '2.0',
            id,
            result: {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify(data, null, 2),
                },
              ],
              structuredContent: data,
              isError: false,
            },
          };
        } catch (err) {
          const message = err instanceof Denied ? err.message : 'tool execution failed';
          return {
            jsonrpc: '2.0',
            id,
            result: {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({ error: message }, null, 2),
                },
              ],
              isError: true,
            },
          };
        }
      }

      case 'resources/list':
        return {
          jsonrpc: '2.0',
          id,
          result: {
            resources: RESOURCE_DEFINITIONS.map(({ uri, name, description, mimeType }) => ({
              uri,
              name,
              description,
              mimeType,
            })),
          },
        };

      case 'resources/read': {
        const uri = params?.uri;
        if (typeof uri !== 'string' || !uri) {
          return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Missing resource uri' } };
        }
        const content = readResource(uri);
        return {
          jsonrpc: '2.0',
          id,
          result: {
            contents: [content],
          },
        };
      }

      case 'prompts/list':
        return {
          jsonrpc: '2.0',
          id,
          result: {
            prompts: PROMPT_DEFINITIONS,
          },
        };

      case 'prompts/get': {
        const promptName = params?.name;
        if (typeof promptName !== 'string' || !promptName) {
          return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Missing prompt name' } };
        }
        const prompt = getPrompt(promptName, params?.arguments ?? {});
        return {
          jsonrpc: '2.0',
          id,
          result: prompt,
        };
      }

      default:
        return isNotification
          ? null
          : { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
    }
  } catch (err) {
    if (isNotification) return null;
    const message = err instanceof Denied ? err.message : 'Internal server error';
    return { jsonrpc: '2.0', id, error: { code: -32603, message } };
  }
}

function startStdioServer() {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      sendError(null, -32700, 'Parse error');
      return;
    }
    const response = await handleRpcMessage(parsed);
    if (response) {
      send(response);
    }
  });
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startStdioServer();
}
