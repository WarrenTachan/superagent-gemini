#!/usr/bin/env node
/**
 * SuperAgent Remote Streamable HTTP MCP Server (MCP spec 2025-03-26).
 *
 * Designed for Google Cloud Run (--no-build --base-image=nodejs22 --run-upload)
 * so Antigravity (Web / App / Mobile / CLI / IDE) and Gemini CLI can connect
 * via a single HTTPS `/mcp` endpoint with zero local files required.
 *
 * Security invariants:
 * - Zero external npm dependencies (pure Node.js 22+ built-ins).
 * - Live provider calls remain strictly disabled by default (`liveEnabled: false`).
 * - Built-in secret-leak guard blocks raw credentials in tool arguments.
 * - Optional Bearer token auth when `SA_MCP_TOKEN` is configured.
 * - Bounded JSON body reads, strict UTF-8, and hardened response headers.
 */

import http from 'node:http';
import { realpathSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { handleRpcMessage } from './server.mjs';
import { TOOL_DEFINITIONS, RESOURCE_DEFINITIONS, PROMPT_DEFINITIONS } from './tools.mjs';
import { evaluate } from '../scripts/guard-safety.mjs';

const MAX_BODY_BYTES = 256 * 1024;
const BODY_TIMEOUT_MS = 10_000;
const sessions = new Map();

function securityHeaders(extra = {}) {
  return {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    ...extra,
  };
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(
    status,
    securityHeaders({
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      ...extraHeaders,
    })
  );
  res.end(body);
}

function isAuthorized(req, env) {
  const expected = (env.SA_MCP_TOKEN || '').trim();
  if (!expected) return true;
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) return false;
  const a = Buffer.from(header.slice(7));
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function readBoundedJson(req, limit = MAX_BODY_BYTES, timeoutMs = BODY_TIMEOUT_MS) {
  const chunks = [];
  let size = 0;
  return await new Promise((resolvePromise, rejectPromise) => {
    const timer = setTimeout(() => {
      req.destroy();
      rejectPromise(Object.assign(new Error('Request body timeout'), { status: 408 }));
    }, timeoutMs);

    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        clearTimeout(timer);
        req.destroy();
        rejectPromise(Object.assign(new Error('Payload too large'), { status: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      clearTimeout(timer);
      try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
        resolvePromise(JSON.parse(text));
      } catch {
        rejectPromise(Object.assign(new Error('Invalid JSON payload'), { status: 400 }));
      }
    });
    req.on('error', () => {
      clearTimeout(timer);
      rejectPromise(Object.assign(new Error('Stream error'), { status: 400 }));
    });
  });
}

function guardToolCallRpc(msg) {
  if (!msg || msg.method !== 'tools/call') return null;
  const toolName = msg.params?.name;
  const toolArgs = msg.params?.arguments ?? {};
  const verdict = evaluate({ tool_name: toolName, tool_input: toolArgs }, 'gemini');
  if (verdict.decision === 'deny') {
    return {
      jsonrpc: '2.0',
      id: msg.id ?? null,
      result: {
        content: [{ type: 'text', text: JSON.stringify({ error: verdict.reason }, null, 2) }],
        isError: true,
      },
    };
  }
  return null;
}

function landingHtml(baseUrl) {
  const mcpUrl = `${baseUrl}/mcp`;
  const toolsHtml = TOOL_DEFINITIONS.map(
    (t) => `<li><code>${t.name}</code> — ${t.description.replace(/</g, '&lt;')}</li>`
  ).join('\n');
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Super Agent Gemini&amp;Anti — Remote MCP Server</title>
  <style>
    :root { color-scheme: dark; }
    body { font-family: system-ui, -apple-system, sans-serif; background: #0f172a; color: #e2e8f0; max-width: 860px; margin: 40px auto; padding: 0 20px; line-height: 1.6; }
    h1 { color: #38bdf8; margin-bottom: 4px; }
    .badge { display: inline-block; padding: 3px 10px; border-radius: 999px; font-size: 12px; font-weight: 600; background: #1e293b; border: 1px solid #334155; color: #94a3b8; margin-right: 6px; }
    .card { background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 18px 20px; margin: 18px 0; }
    pre, code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    pre { background: #020617; border: 1px solid #1e293b; border-radius: 8px; padding: 14px; overflow-x: auto; font-size: 13px; color: #7dd3fc; }
    li { margin-bottom: 6px; font-size: 14px; }
    li code { color: #a5b4fc; }
  </style>
</head>
<body>
  <h1>Super Agent Gemini&amp;Anti — Remote MCP Server</h1>
  <div>
    <span class="badge">Streamable HTTP MCP (2025-03-26)</span>
    <span class="badge">Offline-First (No API Key Required)</span>
    <span class="badge">Live API: Optional</span>
    <span class="badge">Approved Cap: 100,000 tokens</span>
  </div>
  <div class="card">
    <strong>MCP Endpoint URL:</strong>
    <pre>${mcpUrl}</pre>
    <p style="margin:8px 0 0;font-size:14px;color:#94a3b8;">
      Add this URL in <strong>Antigravity</strong> (<em>Plugins → Add → Add MCP server → + Custom</em>) or in <code>mcp_config.json</code>:
    </p>
    <pre>{
  "mcpServers": {
    "superagent-gemini": {
      "url": "${mcpUrl}"
    }
  }
}</pre>
  </div>
  <div class="card">
    <strong>Available Tools (${TOOL_DEFINITIONS.length}) · Resources (${RESOURCE_DEFINITIONS.length}) · Prompts (${PROMPT_DEFINITIONS.length})</strong>
    <ul>${toolsHtml}</ul>
  </div>
</body>
</html>`;
}

export function createHttpMcpServer(env = process.env) {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://localhost');
    const path = url.pathname;

    if (req.method === 'GET' && path === '/health') {
      const liveEnabled =
        env.SA_ENABLE_LIVE === 'YES' &&
        env.SA_ISOLATED_PILOT === 'YES' &&
        env.SA_OPERATOR_APPROVED === 'YES';
      sendJson(res, 200, {
        ok: true,
        service: 'superagent-gemini-mcp',
        version: '2.0.0',
        protocol: 'streamable-http',
        scope: 'ISOLATED_REMOTE_MCP_CANDIDATE',
        executionMode: liveEnabled ? 'live-ready' : 'offline-first',
        offlineReady: true,
        liveEnabled,
        tools: TOOL_DEFINITIONS.length,
        resources: RESOURCE_DEFINITIONS.length,
        prompts: PROMPT_DEFINITIONS.length,
      });
      return;
    }

    if (req.method === 'GET' && path === '/') {
      const proto = (req.headers['x-forwarded-proto'] || 'https').toString().split(',')[0].trim();
      const host = (req.headers['x-forwarded-host'] || req.headers.host || 'localhost').toString().split(',')[0].trim();
      const html = landingHtml(`${proto}://${host}`);
      res.writeHead(
        200,
        securityHeaders({
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
        })
      );
      res.end(html);
      return;
    }

    if (path !== '/mcp') {
      sendJson(res, 404, { error: 'not found' });
      return;
    }

    if (!isAuthorized(req, env)) {
      sendJson(res, 401, { error: 'unauthorized' });
      return;
    }

    if (req.method === 'DELETE') {
      const sid = req.headers['mcp-session-id'];
      if (typeof sid === 'string') sessions.delete(sid);
      res.writeHead(204, securityHeaders());
      res.end();
      return;
    }

    if (req.method === 'GET') {
      res.writeHead(405, securityHeaders({ Allow: 'POST, DELETE' }));
      res.end();
      return;
    }

    if (req.method !== 'POST') {
      res.writeHead(405, securityHeaders({ Allow: 'POST, DELETE' }));
      res.end();
      return;
    }

    const contentType = String(req.headers['content-type'] || '');
    if (!/^application\/json(?:\s*;|$)/i.test(contentType)) {
      sendJson(res, 415, { error: 'Content-Type must be application/json' });
      return;
    }

    let payload;
    try {
      payload = await readBoundedJson(req);
    } catch (err) {
      sendJson(res, err.status || 400, {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: err.message || 'Parse error' },
      });
      return;
    }

    const isBatch = Array.isArray(payload);
    const messages = isBatch ? payload : [payload];
    if (messages.length === 0 || messages.length > 32) {
      sendJson(res, 400, {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Invalid batch size' },
      });
      return;
    }

    let sessionId = typeof req.headers['mcp-session-id'] === 'string' ? req.headers['mcp-session-id'] : null;
    const responses = [];

    for (const msg of messages) {
      if (msg?.method === 'initialize' && !sessionId) {
        sessionId = randomUUID();
        sessions.set(sessionId, { createdAt: Date.now() });
        if (sessions.size > 1000) {
          const oldest = sessions.keys().next().value;
          if (oldest) sessions.delete(oldest);
        }
      }
      const blocked = guardToolCallRpc(msg);
      if (blocked) {
        responses.push(blocked);
        continue;
      }
      // Anonymous HTTP callers must not inherit the local user's approved ledger.
      const context = env.SA_MCP_TOKEN?.trim()?.length >= 32 ? env : { ...env, SA_NO_SHARED_BUDGET: '1' };
      const reply = await handleRpcMessage(msg, context);
      if (reply) responses.push(reply);
    }

    const extraHeaders = sessionId ? { 'Mcp-Session-Id': sessionId } : {};
    if (responses.length === 0) {
      res.writeHead(202, securityHeaders(extraHeaders));
      res.end();
      return;
    }

    sendJson(res, 200, isBatch ? responses : responses[0], extraHeaders);
  });
}

function isDirectRun() {
  const entry = process.argv[1];
  return Boolean(entry && existsSync(entry) && realpathSync(entry) === fileURLToPath(import.meta.url));
}

if (isDirectRun()) {
  const port = Number(process.env.PORT || 8781);
  const host = process.env.HOST || '127.0.0.1';
  const server = createHttpMcpServer(process.env);
  server.requestTimeout = 30_000;
  server.headersTimeout = 10_000;
  server.listen(port, host, () => {
    console.log(`SuperAgent Remote MCP listening on http://${host}:${port}/mcp`);
  });
  for (const sig of ['SIGTERM', 'SIGINT']) {
    process.on(sig, () => {
      server.close(() => process.exit(0));
    });
  }
}
