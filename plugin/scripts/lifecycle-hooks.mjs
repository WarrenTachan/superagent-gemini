#!/usr/bin/env node
/**
 * Antigravity Lifecycle Hooks (SessionStart, PreInvocation, Stop) for SuperAgent v2.0.0.
 *
 * Strictly adheres to Antigravity protojson output schemas:
 * - SessionStart: initializes clean per-session scratch telemetry state.
 * - PreInvocation: debounced on invocationNum === 0; injects a single compact
 *   >10,000 token RED ALERT reminder per 10K bucket (never spams every tool call).
 * - Stop: resets active agent count on turn end and returns {} (never blocks stop).
 *
 * Usage: node plugin/scripts/lifecycle-hooks.mjs --event session-start|pre-invocation|stop
 */

import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { RED_ALERT_TOKEN_THRESHOLD } from '../mcp/booster.mjs';
import { loadSessionState, saveSessionState, sessionStatePath } from './guard-safety.mjs';

function parseEventArg(argv) {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--event') return argv[i + 1] || '';
    if (argv[i].startsWith('--event=')) return argv[i].slice('--event='.length);
  }
  return '';
}

export function handleLifecycle(eventName, payload) {
  const stateFile = sessionStatePath(payload);

  if (eventName === 'session-start') {
    if (stateFile) {
      saveSessionState(stateFile, {
        activeAgents: 1,
        liveTokens: 0,
        codeTokensSaved: 0,
        redAlertBucketNotified: 0,
        recentToolFingerprints: [],
        startedAt: new Date().toISOString(),
      });
    }
    return {};
  }

  if (eventName === 'pre-invocation') {
    // Only evaluate turn-level RED ALERT notices at invocationNum === 0 (debounced).
    if (payload?.invocationNum !== 0 || !stateFile) return {};
    const state = loadSessionState(stateFile);
    const bucket = Math.floor((state.liveTokens || 0) / RED_ALERT_TOKEN_THRESHOLD);
    if (bucket >= 1 && bucket > (state.redAlertBucketNotified || 0)) {
      state.redAlertBucketNotified = bucket;
      saveSessionState(stateFile, state);
      return {
        injectSteps: [
          {
            systemMessage: {
              systemMessage:
                `[SuperAgent · >10K Token Alert] Estimated session tool tokens reached ~${state.liveTokens.toLocaleString()} ` +
                `(saved ~${(state.codeTokensSaved || 0).toLocaleString()} via auto-cap). ` +
                'Prefer targeted StartLine/EndLine reads, superagent_agent_boost (code_distill / delta), and compressed @A2A/1 Task Capsules.',
            },
          },
        ],
      };
    }
    return {};
  }

  if (eventName === 'stop') {
    if (stateFile) {
      const state = loadSessionState(stateFile);
      state.activeAgents = 1;
      state.recentToolFingerprints = [];
      state.updatedAt = new Date().toISOString();
      saveSessionState(stateFile, state);
    }
    return {};
  }

  return {};
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

async function main() {
  const eventName = parseEventArg(process.argv.slice(2));
  let output = {};
  try {
    const raw = await readStdin();
    const payload = raw.trim() ? JSON.parse(raw) : {};
    output = handleLifecycle(eventName, payload);
  } catch {
    output = {};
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
