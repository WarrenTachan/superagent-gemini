/**
 * SuperAgent MCP tool, resource, and prompt implementations.
 * Zero external dependencies (Node.js 22+ built-ins + reference repo modules).
 *
 * Security invariants preserved from WarrenTachan/SuperAgent:
 * - No live model API calls or paid network traffic from this local MCP server.
 * - Never return, log, or echo secret values (API keys, operator secrets).
 * - Single-host isolated SQLite ledger using PilotLedger (integrations/d1/ledger.mjs).
 * - Fail closed on invalid inputs, unverified policies, or ambiguous dispatches.
 */

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { PilotLedger, Denied } from '../../integrations/d1/ledger.mjs';
import { serialize } from './coordinator.mjs';
import { sharedBudget } from './shared-budget.mjs';
import { State, fixture } from '../../dashboard/state.mjs';
import { runSuiteJS } from './reliability-sim.mjs';
import {
  teamStart,
  teamNextWave,
  teamClaimTask,
  teamCheckpoint,
  teamStatus,
} from './orchestrator.mjs';
import {
  distillCode,
  createMinimalDelta,
  compactFileTree,
  encodeA2ACapsule,
  evaluateAgentTelemetry,
  evaluatePreflightBudget,
  estimateTokens,
} from './booster.mjs';
import { boostWithTokenManager } from './token-manager-bridge.mjs';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(process.env.SUPERAGENT_ROOT || resolve(THIS_DIR, '../..'));
const SCHEMA_SQL = readFileSync(resolve(REPO_ROOT, 'integrations/d1/schema.sql'), 'utf8');

const PROVIDERS = ['openai', 'gemini'];
const SECRET_NAMES = {
  openai: 'OPENAI_API_KEY',
  gemini: 'GEMINI_API_KEY',
  anthropic: 'ANTHROPIC_API_KEY',
  deepseek: 'DEEPSEEK_API_KEY',
  qwen: 'DASHSCOPE_API_KEY',
};
const PROVIDER_LABELS = {
  openai: 'OpenAI · GPT',
  gemini: 'Google · Gemini',
};
const APPROVED_BENCHMARK_CAP = 100_000;

const present = (x) => typeof x === 'string' && x.trim().length > 0;
const isInt = (x, min = 0, max = 1e9) => Number.isSafeInteger(x) && x >= min && x <= max;
const isId = (x) => typeof x === 'string' && /^[A-Za-z0-9_.:-]{1,120}$/.test(x);
const isHex64 = (x) => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x);
const modelOK = (p, m) =>
  typeof m === 'string' &&
  (p === 'openai' ? /^gpt-[A-Za-z0-9._-]{1,100}$/ : /^gemini-[A-Za-z0-9._-]{1,100}$/).test(m);

function sha256Hex(text) {
  return createHash('sha256').update(String(text), 'utf8').digest('hex');
}

export function resolveLedgerPath(args = {}, env = process.env) {
  return sharedBudget(args, env).dbPath;
}

function withLedger(dbPath, fn) {
  return serialize(() => ledgerTransaction(dbPath, fn));
}

async function ledgerTransaction(dbPath, fn) {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;');
    db.exec('BEGIN IMMEDIATE');
    db.exec(SCHEMA_SQL);
    db.exec('CREATE TABLE IF NOT EXISTS sa_request_host_v2(run_id TEXT, request_id TEXT, host TEXT NOT NULL, PRIMARY KEY(run_id,request_id))');
    const adapter = {
      prepare(sql) {
        return {
          bind(...params) {
            return {
              async first() {
                return db.prepare(sql).get(...params) ?? null;
              },
            };
          },
        };
      },
    };
    const value = await fn(new PilotLedger(adapter),db);
    db.exec('COMMIT');
    return value;
  } catch (err) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw err;
  } finally {
    db.close();
  }
}

export function parsePolicy(env = process.env, policyOverride = undefined, nowMs = Date.now()) {
  let parsed = {};
  if (policyOverride !== undefined) {
    if (typeof policyOverride === 'object' && policyOverride !== null && !Array.isArray(policyOverride)) {
      parsed = policyOverride;
    } else {
      throw new Denied('policyOverride must be a JSON object');
    }
  } else if (present(env.SA_POLICY_JSON)) {
    try {
      const candidate = JSON.parse(env.SA_POLICY_JSON);
      if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
        parsed = candidate;
      }
    } catch {
      parsed = {};
    }
  }

  return Object.fromEntries(
    PROVIDERS.map((p) => {
      const c = parsed[p] && typeof parsed[p] === 'object' && !Array.isArray(parsed[p]) ? parsed[p] : {};
      const fresh =
        Number.isSafeInteger(c.validUntilMs) &&
        c.validUntilMs > nowMs &&
        c.validUntilMs <= nowMs + 86_400_000;
      const verified =
        fresh &&
        modelOK(p, c.model) &&
        c.authorized === true &&
        c.connectionVerified === true &&
        c.healthy === true &&
        c.boundsVerified === true &&
        c.pricingVerified === true &&
        present(c.reference) &&
        isInt(c.inputBound, 1) &&
        isInt(c.outputCap, 1) &&
        isInt(c.contextWindow, 1) &&
        isInt(c.maxInputBytes, 1, 200_000) &&
        c.inputBound + c.outputCap <= c.contextWindow &&
        (p !== 'gemini' || c.combinedThinkingOutputBoundVerified === true);
      return [
        p,
        {
          c,
          fresh,
          configured: present(env[SECRET_NAMES[p]]),
          verified,
        },
      ];
    })
  );
}

function isLiveEnabled(env = process.env) {
  return (
    env.SA_ENABLE_LIVE === 'YES' &&
    env.SA_ISOLATED_PILOT === 'YES' &&
    env.SA_OPERATOR_APPROVED === 'YES'
  );
}

async function readLedgerStatusIfExists(args = {}, env = process.env) {
  const binding = sharedBudget(args, env, true);
  if (!binding) return { configured: false, runId: null, status: null };
  const { runId, dbPath } = binding;
  if (binding.pending) return { configured: true, runId, dbPath, initialized: false, status: null };
  try {
    const status = await withLedger(dbPath, (ledger) => ledger.status(runId));
    return { configured: true, runId, dbPath, initialized: true, status };
  } catch (err) {
    return {
      configured: true,
      runId,
      dbPath,
      initialized: false,
      status: null,
      error: err instanceof Denied ? err.message : 'ledger unavailable',
    };
  }
}

export const TOOL_DEFINITIONS = [
  {
    name: 'superagent_get_status',
    description:
      'Return redacted SuperAgent plugin status: provider secret presence (booleans only, never values), policy verification state, live-gate flags, and optional local isolated SQLite ledger summary.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        runId: {
          type: 'string',
          description: 'Optional run ID matching the operator binding.',
        },
        ledgerName: {
          type: 'string',
          description: 'Optional matching filename stem of the shared ledger.',
        },
      },
    },
  },
  {
    name: 'superagent_get_models',
    description:
      'Return the redacted GPT + Gemini model catalog following the SuperAgent /v1/models contract. Strictly separates configured, verifiedPolicy, selectable, and dispatchReady. Claude is optional; Antigravity is reported as host runtime.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        runId: {
          type: 'string',
          description: 'Optional isolated pilot run ID to evaluate remaining budget for dispatchReady.',
        },
        ledgerName: {
          type: 'string',
          description: 'Optional matching filename stem of the shared ledger.',
        },
        policyOverride: {
          type: 'object',
          description: 'Optional offline policy object for dry-run validation (does not enable live calls).',
        },
      },
    },
  },
  {
    name: 'superagent_select_provider',
    description:
      'Offline-first pre-dispatch provider selector (GPT preferred, Gemini eligible fallback when connected; otherwise cleanly falls back to offline host-runtime execution with 0 external API calls unless allowOfflineFallback=false). Always fails closed on possiblySent=true.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['textBytes'],
      properties: {
        preferred: {
          type: 'string',
          enum: ['auto', 'openai', 'gemini'],
          default: 'auto',
          description: 'Preferred external provider or "auto" (OpenAI preferred, then Gemini).',
        },
        textBytes: {
          type: 'integer',
          minimum: 1,
          maximum: 200000,
          description: 'UTF-8 byte length of the candidate input payload.',
        },
        possiblySent: {
          type: 'boolean',
          default: false,
          description: 'Set true if a previous dispatch outcome is uncertain; always forces fail-closed denial.',
        },
        allowOfflineFallback: {
          type: 'boolean',
          default: true,
          description:
            'When true (offline-first default), returns offline host-runtime mode if no verified live API is connected instead of throwing. Set false for strict live-only pre-dispatch checks.',
        },
        policyOverride: {
          type: 'object',
          description: 'Optional offline policy object for dry-run routing verification.',
        },
      },
    },
  },
  {
    name: 'superagent_ledger_init',
    description:
      'Initialize a NEW isolated pilot run in the local SQLite budget ledger (PilotLedger.create). Requires a one-time operator approval (maximum 100,000 tokens). Never resets an existing run.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['runId'],
      properties: {
        runId: {
          type: 'string',
          description: 'Unique isolated run identifier (A-Za-z0-9_.:-, max 120 chars).',
        },
        cap: {
          type: 'integer',
          minimum: 1,
          maximum: 100000,
          description: 'Immutable aggregate token cap for this run (defaults to approved cap).',
        },
        ledgerName: {
          type: 'string',
          description: 'Optional matching filename stem of the shared ledger.',
        },
      },
    },
  },
  {
    name: 'superagent_ledger_status',
    description:
      'Read authoritative cap, spent, held, remaining, and blocked status from the local isolated SQLite budget ledger.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['runId'],
      properties: {
        runId: {
          type: 'string',
          description: 'Isolated run identifier.',
        },
        ledgerName: {
          type: 'string',
          description: 'Optional matching filename stem of the shared ledger.',
        },
      },
    },
  },
  {
    name: 'superagent_ledger_reserve_dispatch',
    description:
      'Atomically reserve AND claim tokens for a single dispatch (PilotLedger.reserveForDispatch). Enforces single active dispatch, immutable payload digest, provider allowlist (openai|gemini), and fails closed if blocked or over cap.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['runId', 'requestId', 'provider', 'model', 'inputBound', 'outputBound'],
      properties: {
        runId: { type: 'string', description: 'Approved isolated run ID.' },
        requestId: { type: 'string', description: 'Unique persistent request ID (never reuse).' },
        provider: { type: 'string', enum: ['openai', 'gemini'], description: 'Target provider.' },
        model: { type: 'string', description: 'Exact verified model ID.' },
        payloadDigest: {
          type: 'string',
          description: '64-char lowercase hex SHA-256 digest of the canonical request payload.',
        },
        payloadMetadata: {
          type: 'string',
          description: 'Optional non-secret metadata string hashed to SHA-256 when payloadDigest is omitted.',
        },
        inputBound: { type: 'integer', minimum: 0, maximum: 1000000000 },
        outputBound: { type: 'integer', minimum: 1, maximum: 1000000000 },
        ledgerName: { type: 'string' },
      },
    },
  },
  {
    name: 'superagent_ledger_settle',
    description:
      'Settle a dispatched or unknown reservation with verified actual input/output tokens (PilotLedger.settle). Idempotent for matching totals; denies conflicting totals; permanently blocks run on bound breach.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['runId', 'requestId', 'actualInput', 'actualOutput'],
      properties: {
        runId: { type: 'string' },
        requestId: { type: 'string' },
        actualInput: { type: 'integer', minimum: 0, maximum: 1000000000 },
        actualOutput: { type: 'integer', minimum: 0, maximum: 1000000000 },
        ledgerName: { type: 'string' },
      },
    },
  },
  {
    name: 'superagent_ledger_mark_unknown',
    description:
      'Mark a dispatched request as unknown after an ambiguous transport/provider outcome (PilotLedger.unknown). Keeps reserved tokens held and blocks further dispatches until trusted reconciliation.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['runId', 'requestId'],
      properties: {
        runId: { type: 'string' },
        requestId: { type: 'string' },
        ledgerName: { type: 'string' },
      },
    },
  },
  {
    name: 'superagent_run_reliability_sim',
    description:
      'Execute the deterministic offline 9-scenario Reliability Center fault-injection simulator (reliability/simulator.py). Zero network calls and zero real token usage.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        scenario: {
          type: 'string',
          enum: [
            'all',
            'normal',
            'two_down',
            'two_down_pinned',
            'five_down',
            'all_down_recover',
            'all_down',
            'ambiguous_dispatch',
            'budget_cap',
            'incompatible',
          ],
          default: 'all',
          description: 'Scenario name to return, or "all" for all 9 deterministic scenarios.',
        },
        writeTrace: {
          type: 'boolean',
          default: false,
          description: 'If true, write trace output to reliability/trace.json for the local SSE viewer.',
        },
      },
    },
  },
  {
    name: 'superagent_telemetry_benchmark',
    description:
      'Run an offline deterministic cumulative-state telemetry benchmark using dashboard/state.mjs (no HTTP server or model API calls).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        agents: {
          type: 'integer',
          minimum: 1,
          maximum: 128,
          default: 11,
          description: 'Number of simulated agents (1..128).',
        },
        steps: {
          type: 'integer',
          minimum: 1,
          maximum: 1000,
          default: 100,
          description: 'Cumulative updates per agent (1..1000).',
        },
      },
    },
  },
  {
    name: 'superagent_team_start',
    description:
      'Start a token-economical SuperAgent multi-agent run (like /teamwork, backed by PilotLedger 100k cap). Stores a compressed shared brief (<=1200 chars), bounded parallel wave width, and a validated acyclic task DAG with per-slice token bounds.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['runId', 'goal', 'brief', 'tasks'],
      properties: {
        runId: { type: 'string', description: 'Use the approved run ID only.' },
        goal: { type: 'string', description: 'Concise end-to-end objective (<=300 chars).' },
        brief: {
          type: 'string',
          description: 'Compressed shared brief passed to workers (<=1200 chars to save input tokens).',
        },
        cap: {
          type: 'integer',
          minimum: 1,
          maximum: 100000,
          description: 'Immutable global token cap across all workers in this run (defaults to approved cap).',
        },
        maxParallel: {
          type: 'integer',
          minimum: 1,
          maximum: 12,
          default: 4,
          description: 'Maximum parallel workers active per wave (1..12).',
        },
        projectId: { type:'string', maxLength:200 },
        sourceCommit: { type:'string', maxLength:200 },
        dataVersion: { type:'string', maxLength:200 },
        dependencyFacts: { type:'array', items:{ type:'string' }, maxItems:64 },
        policyVersion: { type: 'string', default: 'v1', description: 'Cache policy version key.' },
        compressionPreset: {
          type: 'string',
          enum: ['off', 'balanced', 'turbo', 'ultra_a2a'],
          default: 'turbo',
          description: 'Auto-compression preset for sharedBrief (default turbo).',
        },
        ledgerName: { type: 'string', description: 'Optional local SQLite ledger name.' },
        tasks: {
          type: 'array',
          minItems: 1,
          maxItems: 64,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['taskId', 'role', 'title', 'scope', 'doneWhen'],
            properties: {
              taskId: { type: 'string' },
              role: { type: 'string', enum: ['planner', 'researcher', 'worker', 'verifier', 'orchestrator'] },
              modelTier: { type: 'string', enum: ['fast', 'balanced', 'reasoning'] },
              title: { type: 'string' },
              writePaths: { type:'array', minItems:1, maxItems:64, items:{type:'string'} },
              scope: { type: 'string', description: 'Exact target files/modules for this slice.' },
              doneWhen: { type: 'string', description: 'Concrete verification condition.' },
              dependsOn: { type: 'array', items: { type: 'string' }, default: [] },
              inputBound: { type: 'integer', minimum: 0, default: 1500 },
              outputBound: { type: 'integer', minimum: 1, default: 1000 },
            },
          },
        },
      },
    },
  },
  {
    name: 'superagent_team_next_wave',
    description:
      'Compute the next parallel runnable batch of tasks for a SuperAgent team run, returning compact Task Capsules (with compressed dependency checkpoints, @A2A/1 handoffs, and single-flight cache hit hints) within remaining PilotLedger budget.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['runId'],
      properties: {
        runId: { type: 'string' },
        ledgerName: { type: 'string' },
      },
    },
  },
  {
    name: 'superagent_team_claim',
    description:
      'Claim an available task atomically. For non-cached work keep the claimToken private and return it with workerId at checkpoint. Immediately returns a 0-token single-flight cache hit if an identical task already succeeded under the same policyVersion; otherwise reserves its token slice atomically in PilotLedger.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['runId', 'taskId', 'workerId'],
      properties: {
        runId: { type: 'string' },
        taskId: { type: 'string' },
        workerId: { type: 'string' },
        provider: { type: 'string', enum: ['offline', 'openai', 'gemini'], default: 'offline' },
        model: { type: 'string', default: 'host-agent' },
        commandLimit: { type: 'integer', minimum: 1, default: 25000 },
        useCache: { type: 'boolean', default: true },
        ledgerName: { type: 'string' },
      },
    },
  },
  {
    name: 'superagent_team_checkpoint',
    description:
      'Use the workerId and claimToken from the claim. Include both actual token counts for completed and failed. Use handoff with toHost and toWorkerId to rotate the receipt. Record a compact structured worker checkpoint (completed | failed | ambiguous), settle actual tokens against PilotLedger, populate the single-flight dedup cache on success, or freeze the run on ambiguous/breached outcomes.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['runId', 'taskId', 'workerId', 'claimToken', 'outcome', 'summary'],
      properties: {
        runId: { type: 'string' },
        taskId: { type: 'string' },
        workerId: {type:'string'},
        claimToken: {type:'string', description:'Private receipt from claim or handoff. Never include in summaries.'},
        toHost: {type:'string',enum:['chatgpt','gemini','antigravity']},
        toWorkerId: {type:'string'},
        outcome: { type: 'string', enum: ['completed', 'failed', 'ambiguous','handoff'] },
        summary: { type: 'string', description: 'Compressed outcome summary (<=1200 chars).' },
        changedFiles: { type: 'array', items: { type: 'string' }, default: [] },
        keyFacts: { type: 'array', items: { type: 'string' }, default: [] },
        actualInput: { type: 'integer', minimum: 0 },
        actualOutput: { type: 'integer', minimum: 0 },
        cacheable: { type: 'boolean', default: true },
        ledgerName: { type: 'string' },
      },
    },
  },
  {
    name: 'superagent_team_status',
    description:
      'Return a single compact snapshot of a SuperAgent multi-agent run: progress %, runnable next wave, cumulative telemetry, tokens saved by dedup/compression, and authoritative PilotLedger remaining budget.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['runId'],
      properties: {
        runId: { type: 'string' },
        ledgerName: { type: 'string' },
      },
    },
  },
  {
    name: 'superagent_boost_context',
    description:
      'Run the offline 5-stage Thai+EN Token Booster (protected span shielding, filler pruning, Code Skeletonizer / Log Distiller, @A2A/1 compaction, and KV Prefix-Cache alignment) with 0 external API calls.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['text'],
      properties: {
        text: { type: 'string', description: 'Prompt, code, or log text to compress.' },
        preset: {
          type: 'string',
          enum: ['off', 'balanced', 'turbo', 'ultra_a2a'],
          default: 'turbo',
        },
        contentType: {
          type: 'string',
          enum: ['auto', 'prompt', 'code', 'logs'],
          default: 'auto',
        },
        prefixCacheAlign: { type: 'boolean', default: true },
      },
    },
  },
  {
    name: 'superagent_agent_boost',
    description:
      'Specialized offline agent token-saving toolkit: code_distill (skeletonizer), delta (@DELTA/1 minimal diff), file_tree (compact repo tree), a2a_capsule (@A2A/1 inter-agent handoff), or loop_check (runaway loop & >10K RED ALERT detector).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['mode'],
      properties: {
        mode: {
          type: 'string',
          enum: ['code_distill', 'delta', 'file_tree', 'a2a_capsule', 'loop_check'],
        },
        code: { type: 'string', description: 'Source code for code_distill.' },
        before: { type: 'string', description: 'Original file content for delta.' },
        after: { type: 'string', description: 'Modified file content for delta.' },
        filePath: { type: 'string', default: 'file', description: 'File label for delta.' },
        paths: {
          oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }],
          description: 'Newline-delimited string or array of file paths for file_tree.',
        },
        capsule: {
          type: 'object',
          description: 'Fields {role, taskId, goal, scope, doneWhen, facts} for a2a_capsule.',
        },
        telemetry: {
          type: 'object',
          description: 'Fields {activeAgents, liveTokens, recentToolFingerprints, threshold} for loop_check.',
        },
      },
    },
  },
  {
    name: 'superagent_preflight_budget',
    description:
      'Fail-closed Token Rust VNext preflight budget gate (adapted from staging/vnext-rc2). Validates exact cap, used, held, incoming, commandLimit, and incomplete flags before dispatch.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['cap', 'used', 'held', 'incoming', 'commandLimit', 'incomplete'],
      properties: {
        cap: { type: 'integer', minimum: 1, maximum: 100000 },
        used: { type: 'integer', minimum: 0 },
        held: { type: 'integer', minimum: 0 },
        incoming: { type: 'integer', minimum: 0 },
        commandLimit: { type: 'integer', minimum: 1 },
        incomplete: { type: 'boolean' },
      },
    },
  },
];

export const RESOURCE_DEFINITIONS = [
  {
    uri: 'superagent://docs/readme',
    name: 'SuperAgent README',
    description: 'Overview, local run instructions, branches, and safety boundaries.',
    mimeType: 'text/markdown',
    file: 'README.md',
  },
  {
    uri: 'superagent://docs/integration',
    name: 'Shared budget setup',
    description: 'Dual-host local ledger migration.',
    mimeType: 'text/markdown',
    file: 'docs/shared-budget.md',
  },
  {
    uri: 'superagent://docs/budget',
    name: 'Global Budget Controller Contract',
    description: '100,000-token cap integration contract and provider counting rules.',
    mimeType: 'text/markdown',
    file: 'budget/README.md',
  },
  {
    uri: 'superagent://docs/backend',
    name: 'Local Ledger and D1',
    description: 'Ledger adapter and staging boundaries.',
    mimeType: 'text/markdown',
    file: 'integrations/d1/README.md',
  },
  {
    uri: 'superagent://docs/deployment',
    name: 'Production Integration Gate',
    description: 'Reliability Center production deployment blockers and canary checklist.',
    mimeType: 'text/markdown',
    file: 'reliability/DEPLOYMENT.md',
  },
];

export const PROMPT_DEFINITIONS = [
  {
    name: 'superagent_mode_kickoff',
    description: 'Launch SuperAgent collaborative multi-agent mode (token-saving, parallel waves, verified delivery).',
    arguments: [
      {
        name: 'goal',
        description: 'Task or project objective for the SuperAgent team.',
        required: true,
      },
      {
        name: 'cap',
        description: 'Optional cap matching the existing operator approval.',
        required: false,
      },
    ],
  },
  {
    name: 'superagent_status_report',
    description: 'Inspect redacted SuperAgent configuration, GPT/Gemini model catalog, and isolated ledger health.',
    arguments: [
      {
        name: 'runId',
        description: 'Optional isolated pilot run ID.',
        required: false,
      },
    ],
  },
  {
    name: 'superagent_preflight_audit',
    description: 'Run a fail-closed pre-dispatch audit verifying policy freshness, bounds, and budget headroom.',
    arguments: [
      {
        name: 'textBytes',
        description: 'Estimated UTF-8 byte size of the prompt payload (default 1024).',
        required: false,
      },
    ],
  },
  {
    name: 'superagent_reliability_review',
    description: 'Run the deterministic 9-scenario offline Reliability Center simulation and summarize outcomes.',
    arguments: [
      {
        name: 'scenario',
        description: 'Scenario ID or "all".',
        required: false,
      },
    ],
  },
];

export function readResource(uri) {
  const entry = RESOURCE_DEFINITIONS.find((r) => r.uri === uri);
  if (!entry) {
    throw new Denied(`unknown resource URI: ${uri}`);
  }
  const fullPath = resolve(REPO_ROOT, entry.file);
  if (!existsSync(fullPath)) {
    throw new Denied(`resource file missing: ${entry.file}`);
  }
  return {
    uri: entry.uri,
    mimeType: entry.mimeType,
    text: readFileSync(fullPath, 'utf8'),
  };
}

export function getPrompt(name, args = {}) {
  if (name === 'superagent_mode_kickoff') {
    const goal = args.goal || '(describe the task)';
    const cap = args.cap || 'use the bound cap (at most 100000)';
    return {
      description: 'Launch SuperAgent token-economical multi-agent collaboration mode',
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text:
              `Activate SuperAgent Mode for goal: "${goal}" (global token cap: ${cap}).\n` +
              'Inspect superagent_get_status first. Stop if unbound. Resume an existing team instead of initializing again.\n' +
              '1. Decompose into a minimal acyclic DAG (Planner -> Parallel Workers -> Independent Verifier) using `superagent_team_start` with a compressed brief (<=1200 chars).\n' +
              '2. Dispatch independent slices in parallel waves via `superagent_team_next_wave` + `superagent_team_claim`, passing ONLY compact Task Capsules (never full chat logs) and reusing 0-token dedup cache hits.\n' +
              '3. Record compact checkpoints via `superagent_team_checkpoint`, freeze on ambiguous outcomes, and finish only after independent verification passes.',
          },
        },
      ],
    };
  }
  if (name === 'superagent_status_report') {
    const runHint = args.runId ? ` for runId "${args.runId}"` : '';
    return {
      description: 'Redacted SuperAgent status and model readiness report',
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text:
              `Call superagent_get_status and superagent_get_models${runHint}. ` +
              'Summarize secret presence (never print secrets), policy verification freshness, ' +
              'configured vs selectable vs dispatchReady per provider, and local ledger budget state.',
          },
        },
      ],
    };
  }
  if (name === 'superagent_preflight_audit') {
    const bytes = args.textBytes || '1024';
    return {
      description: 'Fail-closed SuperAgent pre-dispatch readiness audit',
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text:
              `Run a SuperAgent pre-dispatch audit for a ${bytes}-byte text payload:\n` +
              '1. Call superagent_get_status and superagent_get_models.\n' +
              `2. Call superagent_select_provider with preferred="auto" and textBytes=${bytes}.\n` +
              '3. Report any blockers (missing secrets, expired validUntilMs, unverified Gemini combined thinking/output cap, or blocked ledger). Never enable live calls without explicit operator consent.',
          },
        },
      ],
    };
  }
  if (name === 'superagent_reliability_review') {
    const scenario = args.scenario || 'all';
    return {
      description: 'Offline Reliability Center fault-injection review',
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text:
              `Call superagent_run_reliability_sim with scenario="${scenario}" (offline, 0 API calls). ` +
              'Summarize completed agents, migrations, wait events, ambiguous dispatch freeze behavior, and budget cap enforcement. Clearly note that all six provider labels are synthetic simulation names.',
          },
        },
      ],
    };
  }
  throw new Denied(`unknown prompt: ${name}`);
}

const HOST = 'gemini';

function requireRequestOwner(db,args) {
  const owner = db.prepare('SELECT host FROM sa_request_host_v2 WHERE run_id=? AND request_id=?').get(args.runId,args.requestId);
  if (owner && owner.host !== HOST) throw new Denied('request belongs to another host');
}

export async function callTool(name, rawArgs = {}, env = process.env) {
  const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {};

  switch (name) {
    case 'superagent_get_status': {
      const cfg = parsePolicy(env);
      const ledgerInfo = await readLedgerStatusIfExists(args, env);
      const tracePath = resolve(REPO_ROOT, 'reliability/trace.json');
      const liveEnabled = isLiveEnabled(env);
      const liveApiConnected = PROVIDERS.some((p) => cfg[p].configured && cfg[p].verified);
      return {
        scope: 'ISOLATED_LOCAL_PLUGIN_CANDIDATE',
        executionMode: liveApiConnected && liveEnabled && ledgerInfo.status?.remaining > 0 && !ledgerInfo.status.blocked ? 'live-ready' : 'offline-first',
        offlineReady: true,
        liveApiConnected,
        approvedBenchmarkCap: APPROVED_BENCHMARK_CAP,
        liveEnabled,
        liveGates: {
          SA_ENABLE_LIVE: env.SA_ENABLE_LIVE === 'YES',
          SA_ISOLATED_PILOT: env.SA_ISOLATED_PILOT === 'YES',
          SA_OPERATOR_APPROVED: env.SA_OPERATOR_APPROVED === 'YES',
          SA_OPERATOR_SECRET_PRESENT: present(env.SA_OPERATOR_SECRET) && env.SA_OPERATOR_SECRET.length >= 32,
          SA_POLICY_JSON_PRESENT: present(env.SA_POLICY_JSON),
        },
        providers: {
          openai: {
            secretPresent: present(env.OPENAI_API_KEY),
            adapter: 'text_candidate',
            verifiedPolicy: cfg.openai.verified,
            policyFresh: cfg.openai.fresh,
            model: modelOK('openai', cfg.openai.c.model) ? cfg.openai.c.model : null,
            verifiedConnection: false,
          },
          gemini: {
            secretPresent: present(env.GEMINI_API_KEY),
            adapter: 'text_candidate',
            verifiedPolicy: cfg.gemini.verified,
            policyFresh: cfg.gemini.fresh,
            model: modelOK('gemini', cfg.gemini.c.model) ? cfg.gemini.c.model : null,
            verifiedConnection: false,
          },
          anthropic: {
            secretPresent: present(env.ANTHROPIC_API_KEY),
            adapter: 'optional_text_candidate',
            claudeRequired: false,
            verifiedConnection: false,
          },
          deepseek: {
            secretPresent: present(env.DEEPSEEK_API_KEY),
            adapter: 'not_implemented',
            verifiedConnection: false,
          },
          qwen: {
            secretPresent: present(env.DASHSCOPE_API_KEY),
            adapter: 'not_implemented',
            verifiedConnection: false,
          },
          antigravity: {
            secretPresent: null,
            adapter: 'host_plugin_runtime',
            verifiedConnection: false,
            note: 'Antigravity is the host runtime, not a sixth interchangeable model API.',
          },
        },
        ledger: ledgerInfo,
        artifacts: {
          reliabilityTraceExists: existsSync(tracePath),
        },
        runtime: {
          node: process.version,
          repoRoot: REPO_ROOT,
        },
        note: 'Offline-first plugin: all orchestration, budget ledger, dedup cache, simulation, and telemetry tools work with 0 external API calls. Live APIs run only when connected and approved.',
      };
    }

    case 'superagent_get_models': {
      const cfg = parsePolicy(env, args.policyOverride);
      const liveEnabled = isLiveEnabled(env);
      const ledgerInfo = await readLedgerStatusIfExists(args, env);
      const st = ledgerInfo.status;
      const providers = Object.fromEntries(
        PROVIDERS.map((p) => {
          const { c, configured, verified } = cfg[p];
          const allowed = configured && verified;
          const hasBudget = !!st && !st.blocked && st.remaining >= c.inputBound + c.outputCap;
          return [
            p,
            {
              label: PROVIDER_LABELS[p],
              configured,
              models: allowed ? [c.model] : [],
              verifiedPolicy: verified,
              selectable: allowed,
              dispatchReady: allowed && liveEnabled && hasBudget,
            },
          ];
        })
      );
      const anySelectable = PROVIDERS.some((p) => providers[p].selectable);
      return {
        scope: 'ISOLATED_LOCAL_PLUGIN_CANDIDATE',
        executionMode: anySelectable && liveEnabled && st?.remaining > 0 && !st.blocked ? 'live-ready' : 'offline-first',
        offlineReady: true,
        providers,
        antigravity: {
          label: 'Antigravity Host Runtime',
          adapter: 'host_plugin_runtime',
          selectableAsModelApi: false,
        },
        runtime: {
          manager: 'local-sqlite-pilot-ledger',
          liveEnabled,
          decision: st?.blocked ? 'blocked' : anySelectable && liveEnabled && st?.remaining > 0 ? 'live-enabled' : 'offline-first',
        },
        claudeRequired: false,
        note: 'Offline-first default (no API key required). External APIs activate only when configured, verifiedPolicy, selectable, and dispatchReady.',
      };
    }

    case 'superagent_select_provider': {
      if (args.possiblySent === true) {
        throw new Denied('possible dispatch: reconcile before rerouting');
      }
      if (!isInt(args.textBytes, 1, 200_000)) {
        throw new Denied('textBytes must be an integer between 1 and 200000');
      }
      const preferred = args.preferred ?? 'auto';
      if (!['auto', ...PROVIDERS].includes(preferred)) {
        throw new Denied('preferred must be one of auto, openai, gemini');
      }
      const allowOfflineFallback = args.allowOfflineFallback !== false;
      const cfg = parsePolicy(env, args.policyOverride);
      const choices = preferred === 'auto' ? PROVIDERS : [preferred];
      const chosen = choices.find(
        (p) => cfg[p].configured && cfg[p].verified && args.textBytes <= cfg[p].c.maxInputBytes
      );
      if (!chosen) {
        if (allowOfflineFallback) {
          return {
            mode: 'offline-local',
            liveApiConnected: false,
            provider: 'host-runtime',
            model: 'host-agent',
            externalApiCalls: 0,
            preDispatchOnly: true,
            note: 'Offline-first mode: no verified external API connected; execute locally via host runtime (Antigravity / Gemini CLI) with 0 external API calls.',
          };
        }
        throw new Denied('no verified eligible provider');
      }
      return {
        mode: 'live',
        liveApiConnected: true,
        provider: chosen,
        model: cfg[chosen].c.model,
        inputBound: cfg[chosen].c.inputBound,
        outputCap: cfg[chosen].c.outputCap,
        maxInputBytes: cfg[chosen].c.maxInputBytes,
        policyValidUntilMs: cfg[chosen].c.validUntilMs,
        preDispatchOnly: true,
        note: 'Verified external API eligible; caller must still perform atomic reserveForDispatch before any live send.',
      };
    }

    case 'superagent_ledger_init': {
      const { cap, dbPath, pending } = sharedBudget(args, env);
      if (!pending) throw new Denied('run already exists');
      if (!isId(args.runId)) throw new Denied('invalid runId');
      if (!isInt(cap, 1, APPROVED_BENCHMARK_CAP)) throw new Denied('invalid cap');
      const status = await withLedger(dbPath, async (ledger) => {
        await ledger.create(args.runId, cap);
        return ledger.status(args.runId);
      });
      return {
        scope: 'ISOLATED_LOCAL_PILOT_LEDGER',
        runId: args.runId,
        dbPath,
        exceedsBenchmarkCap: cap > APPROVED_BENCHMARK_CAP,
        ledger: status,
      };
    }

    case 'superagent_ledger_status': {
      if (!isId(args.runId)) throw new Denied('invalid runId');
      const dbPath = resolveLedgerPath(args, env);
      const status = await withLedger(dbPath, (ledger) => ledger.status(args.runId));
      return {
        scope: 'ISOLATED_LOCAL_PILOT_LEDGER',
        runId: args.runId,
        dbPath,
        ledger: status,
      };
    }

    case 'superagent_ledger_reserve_dispatch': {
      if (!isId(args.runId)) throw new Denied('invalid runId');
      if (!isId(args.requestId) || args.requestId.startsWith('task:')) throw new Denied('invalid or reserved requestId');
      if (!PROVIDERS.includes(args.provider)) throw new Denied('provider must be openai or gemini');
      if (!modelOK(args.provider, args.model)) throw new Denied('invalid model ID for provider');
      if (!isInt(args.inputBound, 0)) throw new Denied('invalid inputBound');
      if (!isInt(args.outputBound, 1)) throw new Denied('invalid outputBound');
      let hash = args.payloadDigest;
      if (hash === undefined) {
        if (!present(args.payloadMetadata)) {
          throw new Denied('provide either a 64-char hex payloadDigest or non-empty payloadMetadata');
        }
        hash = sha256Hex(`${args.provider}\n${args.model}\n${args.payloadMetadata}`);
      } else if (!isHex64(hash)) {
        throw new Denied('payloadDigest must be a 64-character lowercase hex SHA-256 string');
      }
      const dbPath = resolveLedgerPath(args, env);
      const status = await withLedger(dbPath, async (ledger,db) => {
        await ledger.reserveForDispatch({
          run: args.runId,
          request: args.requestId,
          provider: args.provider,
          model: args.model,
          hash,
          input: args.inputBound,
          output: args.outputBound,
        });
        db.prepare('INSERT INTO sa_request_host_v2 VALUES(?,?,?)').run(args.runId,args.requestId,HOST);
        return ledger.status(args.runId);
      });
      return {
        state: 'sent',
        runId: args.runId,
        requestId: args.requestId,
        provider: args.provider,
        model: args.model,
        payloadDigest: hash,
        reservedTokens: args.inputBound + args.outputBound,
        ledger: status,
      };
    }

    case 'superagent_ledger_settle': {
      if (!isId(args.runId)) throw new Denied('invalid runId');
      if (!isId(args.requestId) || args.requestId.startsWith('task:')) throw new Denied('invalid or reserved requestId');
      if (!isInt(args.actualInput, 0)) throw new Denied('invalid actualInput');
      if (!isInt(args.actualOutput, 0)) throw new Denied('invalid actualOutput');
      const dbPath = resolveLedgerPath(args, env);
      const status = await withLedger(dbPath, async (ledger,db) => {
        requireRequestOwner(db,args);
        await ledger.settle(args.runId, args.requestId, args.actualInput, args.actualOutput);
        return ledger.status(args.runId);
      });
      return {
        state: 'settled',
        runId: args.runId,
        requestId: args.requestId,
        actualInput: args.actualInput,
        actualOutput: args.actualOutput,
        ledger: status,
      };
    }

    case 'superagent_ledger_mark_unknown': {
      if (!isId(args.runId)) throw new Denied('invalid runId');
      if (!isId(args.requestId) || args.requestId.startsWith('task:')) throw new Denied('invalid or reserved requestId');
      const dbPath = resolveLedgerPath(args, env);
      const status = await withLedger(dbPath, async (ledger,db) => {
        requireRequestOwner(db,args);
        await ledger.unknown(args.runId, args.requestId);
        return ledger.status(args.runId);
      });
      return {
        state: 'unknown',
        runId: args.runId,
        requestId: args.requestId,
        ledger: status,
        note: 'Reservation held and run blocked until trusted reconciliation via superagent_ledger_settle.',
      };
    }

    case 'superagent_run_reliability_sim': {
      const scenario = args.scenario ?? 'all';
      const writeTrace = args.writeTrace === true && !present(env.K_SERVICE);
      const simScript = resolve(REPO_ROOT, 'reliability/simulator.py');
      let summary;
      let engine = 'python';
      let traceWritten = null;

      if (existsSync(simScript) && env.SA_SIM_ENGINE !== 'js') {
        const tempDir = writeTrace ? null : mkdtempSync(join(tmpdir(), 'sa-sim-'));
        const outPath = writeTrace
          ? resolve(REPO_ROOT, 'reliability/trace.json')
          : join(tempDir, 'trace.json');
        try {
          const stdout = execFileSync('python3', [simScript, '--output', outPath], {
            cwd: REPO_ROOT,
            encoding: 'utf8',
            timeout: 30_000,
            maxBuffer: 8 * 1024 * 1024,
          });
          summary = JSON.parse(stdout);
          traceWritten = writeTrace ? outPath : null;
        } catch (err) {
          if (err && (err.code === 'ENOENT' || /ENOENT/i.test(String(err.message)))) {
            summary = runSuiteJS();
            engine = 'js-fallback';
          } else {
            throw err;
          }
        } finally {
          if (tempDir) rmSync(tempDir, { recursive: true, force: true });
        }
      } else {
        summary = runSuiteJS();
        engine = 'js-fallback';
      }

      if (scenario !== 'all') {
        if (!Object.prototype.hasOwnProperty.call(summary, scenario)) {
          throw new Denied(`unknown reliability scenario: ${scenario}`);
        }
        return {
          source: 'SIMULATION_ONLY',
          engine,
          apiCalls: 0,
          traceWritten,
          scenario,
          result: summary[scenario],
        };
      }
      return {
        source: 'SIMULATION_ONLY',
        engine,
        apiCalls: 0,
        traceWritten,
        scenarioCount: Object.keys(summary).length,
        scenarios: summary,
      };
    }

    case 'superagent_telemetry_benchmark': {
      const agents = args.agents ?? 11;
      const steps = args.steps ?? 100;
      if (!isInt(agents, 1, 128)) throw new Denied('agents must be 1..128');
      if (!isInt(steps, 1, 1000)) throw new Denied('steps must be 1..1000');
      const events = fixture(steps, agents);
      const state = new State('offline-demo', { maxAgents: Math.max(128, agents) });
      const started = process.hrtime.bigint();
      let applied = 0;
      for (const e of events) {
        if (state.apply(e)) applied++;
      }
      const snap = state.snapshot();
      const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
      return {
        source: 'SIMULATED',
        budgetVerified: false,
        agents,
        stepsPerAgent: steps,
        eventsGenerated: events.length,
        eventsApplied: applied,
        finalVersion: snap.version,
        completedAgents: snap.agents.filter((a) => a.status === 'completed').length,
        elapsedMs: Number(elapsedMs.toFixed(3)),
        eventsPerSec: elapsedMs > 0 ? Math.round((applied / elapsedMs) * 1000) : applied,
      };
    }

    case 'superagent_team_start': {
      const { dbPath, cap, pending } = sharedBudget(args, env);
      return await teamStart(dbPath, { ...args, cap }, { attach: !pending });
    }

    case 'superagent_team_next_wave': {
      const dbPath = resolveLedgerPath(args, env);
      return await teamNextWave(dbPath, args);
    }

    case 'superagent_team_claim': {
      const dbPath = resolveLedgerPath(args, env);
      const cfg = parsePolicy(env);
      const liveApiConnected =
        isLiveEnabled(env) && PROVIDERS.some((p) => cfg[p].configured && cfg[p].verified);
      return await teamClaimTask(dbPath, { ...args, liveApiConnected });
    }

    case 'superagent_team_checkpoint': {
      const dbPath = resolveLedgerPath(args, env);
      return await teamCheckpoint(dbPath, args);
    }

    case 'superagent_team_status': {
      const dbPath = resolveLedgerPath(args, env);
      return await teamStatus(dbPath, args);
    }

    case 'superagent_boost_context': {
      if (typeof args.text !== 'string') throw new Denied('text must be a string');
      if (args.text.length > 131_072) throw new Denied('text exceeds 131,072 character safety bound');
      return await boostWithTokenManager({
        text: args.text,
        preset: args.preset ?? 'turbo',
        contentType: args.contentType ?? 'auto',
        prefixCacheAlign: args.prefixCacheAlign !== false,
        env,
      });
    }

    case 'superagent_agent_boost': {
      switch (args.mode) {
        case 'code_distill': {
          if (typeof args.code !== 'string') throw new Denied('code must be a string');
          const beforeTokens = estimateTokens(args.code);
          const res = distillCode(args.code);
          const afterTokens = estimateTokens(res.text);
          const savedTokens = Math.max(0, beforeTokens - afterTokens);
          return {
            mode: 'code_distill',
            usageSource: 'heuristic',
            originalTokens: beforeTokens,
            compressedTokens: afterTokens,
            savedTokens,
            compressionPct: beforeTokens > 0 ? Number(((savedTokens / beforeTokens) * 100).toFixed(1)) : 0,
            collapsedLines: res.collapsedLines,
            distilledCode: res.text,
          };
        }
        case 'delta': {
          if (typeof args.before !== 'string' || typeof args.after !== 'string') {
            throw new Denied('before and after must be strings');
          }
          const fullTokens = estimateTokens(args.after);
          const res = createMinimalDelta(args.before, args.after, args.filePath || 'file');
          const deltaTokens = estimateTokens(res.delta);
          const savedTokens = Math.max(0, fullTokens - deltaTokens);
          return {
            mode: 'delta',
            usageSource: 'heuristic',
            fullFileTokens: fullTokens,
            deltaTokens,
            savedTokens,
            compressionPct: fullTokens > 0 ? Number(((savedTokens / fullTokens) * 100).toFixed(1)) : 0,
            ...res,
          };
        }
        case 'file_tree': {
          const rawStr = Array.isArray(args.paths) ? args.paths.join('\n') : String(args.paths || '');
          const beforeTokens = estimateTokens(rawStr);
          const res = compactFileTree(args.paths);
          const afterTokens = estimateTokens(res.text);
          const savedTokens = Math.max(0, beforeTokens - afterTokens);
          return {
            mode: 'file_tree',
            usageSource: 'heuristic',
            originalTokens: beforeTokens,
            compressedTokens: afterTokens,
            savedTokens,
            compressionPct: beforeTokens > 0 ? Number(((savedTokens / beforeTokens) * 100).toFixed(1)) : 0,
            ...res,
          };
        }
        case 'a2a_capsule': {
          if (!args.capsule || typeof args.capsule !== 'object' || Array.isArray(args.capsule)) {
            throw new Denied('capsule must be an object');
          }
          const encoded = encodeA2ACapsule(args.capsule);
          return {
            mode: 'a2a_capsule',
            usageSource: 'heuristic',
            capsuleTokens: estimateTokens(encoded),
            encoded,
          };
        }
        case 'loop_check': {
          const t = args.telemetry && typeof args.telemetry === 'object' ? args.telemetry : {};
          return {
            mode: 'loop_check',
            ...evaluateAgentTelemetry(t),
          };
        }
        default:
          throw new Denied(`unsupported agent_boost mode: ${args.mode}`);
      }
    }

    case 'superagent_preflight_budget': {
      return evaluatePreflightBudget({
        cap: args.cap,
        used: args.used,
        held: args.held,
        incoming: args.incoming,
        commandLimit: args.commandLimit,
        incomplete: args.incomplete,
      });
    }

    default:
      throw new Denied(`unknown tool: ${name}`);
  }
}
