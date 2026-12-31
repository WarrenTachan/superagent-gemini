#!/usr/bin/env node
/**
 * Dual-host PreToolUse (Antigravity) / BeforeTool (Gemini CLI) safety &
 * token-saving guard for SuperAgent v2.0.0.
 *
 * Enforces SuperAgent invariants + adapted Token Manager agent controls:
 * 1. Hard-denies any SuperAgent tool call containing raw credentials (sk-..., AIza..., Bearer ...).
 * 2. Requires confirmation (Antigravity force_ask) before mutating SQLite ledger state or cap > 100,000.
 * 3. Antigravity Runaway Agent Loop Circuit Breaker: blocks identical repeated tool calls (>= 3 in rolling window).
 * 4. Antigravity `view_file` Auto-Cap (`overwrite`): caps huge unbounded file reads (>30KB -> L1..200;
 *    during >10K token RED ALERT >12KB -> L1..120) to save raw context tokens automatically.
 * 5. Leaves unrelated safe tool calls untouched with neutral allow / {} response.
 *
 * Usage: node plugin/scripts/guard-safety.mjs --host antigravity|gemini
 */

import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  estimateTokens,
  evaluateAgentTelemetry,
  RED_ALERT_TOKEN_THRESHOLD,
} from '../mcp/booster.mjs';

export const HOSTS = Object.freeze(['antigravity', 'gemini']);
export const DEFAULT_HOST = 'antigravity';
export const APPROVED_BENCHMARK_CAP = 100_000;

export const SUPERAGENT_TOOL_RE = /(?:^|.*_)(superagent_[a-z0-9_]+)$/;
export const MUTATING_LEDGER_TOOLS = new Set([
  'superagent_ledger_init',
  'superagent_ledger_reserve_dispatch',
  'superagent_ledger_settle',
  'superagent_ledger_mark_unknown',
  'superagent_team_start',
  'superagent_team_claim',
  'superagent_team_checkpoint',
]);

const SECRET_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{20,}\b/,
  /\bsk-ant-[A-Za-z0-9_-]{20,}\b/,
  /\bAIza[0-9A-Za-z_-]{30,}\b/,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}\b/i,
];

const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const nonEmptyString = (v) => (typeof v === 'string' && v.length > 0 ? v : undefined);

function asObject(value) {
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return isObject(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  return isObject(value) ? value : {};
}

function extractSuperAgentToolName(raw) {
  const s = nonEmptyString(raw);
  if (!s) return undefined;
  const match = SUPERAGENT_TOOL_RE.exec(s);
  return match ? match[1] : undefined;
}

function containsSecret(value) {
  if (typeof value === 'string') {
    return SECRET_PATTERNS.some((re) => re.test(value));
  }
  if (Array.isArray(value)) {
    return value.some(containsSecret);
  }
  if (isObject(value)) {
    return Object.values(value).some(containsSecret);
  }
  return false;
}

export function sessionStatePath(event) {
  const artDir = nonEmptyString(event?.artifactDirectoryPath);
  if (!artDir) return null;
  return join(artDir, 'scratch', '.superagent_session.json');
}

export function loadSessionState(filePath) {
  const fresh = {
    activeAgents: 1,
    liveTokens: 0,
    codeTokensSaved: 0,
    redAlertBucketNotified: 0,
    recentToolFingerprints: [],
  };
  if (!filePath || !existsSync(filePath)) return fresh;
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    return isObject(parsed) ? { ...fresh, ...parsed } : fresh;
  } catch {
    return fresh;
  }
}

export function saveSessionState(filePath, state) {
  if (!filePath) return;
  try {
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  } catch {
    // Fail open on state persistence error
  }
}

export function parseHost(argv) {
  const args = Array.isArray(argv) ? argv : [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--host') return HOSTS.includes(args[i + 1]) ? args[i + 1] : DEFAULT_HOST;
    if (typeof arg === 'string' && arg.startsWith('--host=')) {
      const value = arg.slice('--host='.length);
      return HOSTS.includes(value) ? value : DEFAULT_HOST;
    }
  }
  return DEFAULT_HOST;
}

export function extractInvocation(event, host = DEFAULT_HOST) {
  if (!isObject(event)) return { rawToolName: undefined, toolName: undefined, toolArgs: {} };

  if (host === 'gemini') {
    const rawToolName = nonEmptyString(event.tool_name);
    const toolName = extractSuperAgentToolName(rawToolName);
    const toolArgs = asObject(event.tool_input);
    return { rawToolName, toolName, toolArgs };
  }

  const call = event.toolCall;
  if (!isObject(call)) return { rawToolName: undefined, toolName: undefined, toolArgs: {} };
  const callName = nonEmptyString(call.name);
  if (!callName) return { rawToolName: undefined, toolName: undefined, toolArgs: {} };

  if (callName === 'call_mcp_tool') {
    const wrapperArgs = asObject(call.args);
    const toolName = extractSuperAgentToolName(
      wrapperArgs.ToolName ?? wrapperArgs.toolName ?? wrapperArgs.tool_name ?? wrapperArgs.name
    );
    const toolArgs = asObject(wrapperArgs.Arguments ?? wrapperArgs.arguments ?? {});
    return { rawToolName: callName, toolName, toolArgs };
  }

  return {
    rawToolName: callName,
    toolName: extractSuperAgentToolName(callName),
    toolArgs: asObject(call.args),
  };
}

export function evaluate(event, host = DEFAULT_HOST) {
  const { rawToolName, toolName, toolArgs } = extractInvocation(event, host);

  // 1. SuperAgent-specific security & budget guardrails
  if (toolName) {
    if (containsSecret(toolArgs)) {
      return {
        decision: 'deny',
        reason:
          `Blocked ${toolName}: tool arguments appear to contain raw API credentials or Bearer tokens. ` +
          'SuperAgent requires secrets to live only in server/environment configuration, never in tool inputs or logs.',
      };
    }

    if (toolName === 'superagent_ledger_init' || toolName === 'superagent_team_start') {
      const cap = toolArgs.cap;
      if (typeof cap === 'number' && cap > APPROVED_BENCHMARK_CAP) {
        return {
          decision: 'deny',
          reason:
            `SuperAgent cap (${cap}) exceeds the approved aggregate benchmark cap of ${APPROVED_BENCHMARK_CAP} tokens. ` +
            'Lower cap to <= 100,000 tokens.',
        };
      }
    }

    if (MUTATING_LEDGER_TOOLS.has(toolName)) {
      if (host === 'antigravity') {
        return {
          decision: 'force_ask',
          reason:
            `${toolName} mutates the isolated SuperAgent token ledger state. ` +
            'Confirm runId, requestId, and token bounds before proceeding.',
        };
      }
      return { decision: 'neutral' };
    }
  }

  // 2. Antigravity Agent Boost controls (loop circuit breaker + unbounded view_file cap)
  if (host === 'antigravity' && rawToolName) {
    const stateFile = sessionStatePath(event);
    let telemetry = { redAlert: false, runawayLoop: false, liveTokens: 0, loopSignature: null };

    if (stateFile) {
      const state = loadSessionState(stateFile);
      const serialized = JSON.stringify(toolArgs);
      const fingerprint = `${rawToolName}:${serialized.slice(0, 140)}`;
      state.recentToolFingerprints = [...(state.recentToolFingerprints || []).slice(-11), fingerprint];
      if (rawToolName === 'invoke_subagent') {
        const count = Array.isArray(toolArgs.Subagents) ? toolArgs.Subagents.length : 1;
        state.activeAgents = Math.min(20, (state.activeAgents || 1) + count);
      }
      state.liveTokens = (state.liveTokens || 0) + estimateTokens(serialized);
      state.updatedAt = new Date().toISOString();

      telemetry = evaluateAgentTelemetry({
        activeAgents: state.activeAgents,
        liveTokens: state.liveTokens,
        recentToolFingerprints: state.recentToolFingerprints,
        threshold: RED_ALERT_TOKEN_THRESHOLD,
      });

      saveSessionState(stateFile, state);

      if (telemetry.runawayLoop) {
        return {
          decision: 'deny',
          reason:
            `[SuperAgent · Loop Circuit Breaker] Blocked repeated identical tool call (${telemetry.loopSignature}). ` +
            `Live session tokens: ~${telemetry.liveTokens.toLocaleString()}` +
            `${telemetry.redAlert ? ' (RED ALERT >10K)' : ''}. Distill context with superagent_agent_boost or change approach.`,
        };
      }
    }

    // Auto-cap huge unbounded view_file reads to protect Antigravity context budget
    if (
      rawToolName === 'view_file' &&
      typeof toolArgs.AbsolutePath === 'string' &&
      toolArgs.StartLine === undefined &&
      toolArgs.EndLine === undefined
    ) {
      try {
        const st = statSync(toolArgs.AbsolutePath);
        const sizeLimitBytes = telemetry.redAlert ? 12_000 : 30_000;
        const maxLines = telemetry.redAlert ? 120 : 200;
        if (st.isFile() && st.size > sizeLimitBytes) {
          const estSaved = Math.max(1, Math.round((st.size - sizeLimitBytes) / 4));
          if (stateFile) {
            const state = loadSessionState(stateFile);
            state.codeTokensSaved = (state.codeTokensSaved || 0) + estSaved;
            saveSessionState(stateFile, state);
          }
          return {
            decision: 'overwrite',
            overwrite: { StartLine: 1, EndLine: maxLines },
            reason:
              `[SuperAgent · Agent Boost${telemetry.redAlert ? ' · >10K RED ALERT' : ''}] ` +
              `Auto-capped unbounded ${Math.round(st.size / 1024)}KB view_file read to lines 1–${maxLines} (saved ~${estSaved.toLocaleString()} tokens).`,
          };
        }
      } catch {
        // Fail open if file is inaccessible
      }
    }
  }

  return { decision: 'neutral' };
}

export function formatOutput(result, host = DEFAULT_HOST) {
  if (!isObject(result) || result.decision === 'neutral') {
    return host === 'antigravity' ? { decision: 'allow' } : {};
  }
  if (result.decision === 'overwrite' && host === 'antigravity') {
    return {
      decision: 'allow',
      overwrite: result.overwrite,
      reason: result.reason,
    };
  }
  if (result.decision === 'deny') {
    return { decision: 'deny', reason: result.reason };
  }
  if (result.decision === 'force_ask') {
    return host === 'antigravity'
      ? { decision: 'force_ask', reason: result.reason }
      : { decision: 'deny', reason: result.reason };
  }
  return host === 'antigravity' ? { decision: 'allow' } : {};
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

async function main() {
  const host = parseHost(process.argv.slice(2));
  let output = host === 'antigravity' ? { decision: 'allow' } : {};
  try {
    const raw = await readStdin();
    const event = raw.trim() ? JSON.parse(raw) : undefined;
    output = formatOutput(evaluate(event, host), host);
  } catch {
    output = host === 'antigravity' ? { decision: 'allow' } : {};
  }
  process.stdout.write(`${JSON.stringify(output)}\n`);
  process.exitCode = 0;
}

function isDirectRun() {
  try {
    return realpathSync(process.argv[1] ?? '') === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isDirectRun()) {
  main();
}
