/**
 * SuperAgent Token-Economical Multi-Agent Orchestrator Engine.
 *
 * Implements a /teamwork-style collaborative multi-agent workflow engineered for:
 * 1. Lower token cost: global 100k-token hard budget (PilotLedger), compressed Task
 *    Capsules (<1,200 chars), and deterministic single-flight dedup caching (0 tokens on hit).
 * 2. Faster execution: dependency DAG wave scheduling with bounded parallelism and
 *    tiered model hints (fast / balanced / reasoning).
 * 3. Higher reliability & intelligence: explicit Planner -> Parallel Workers -> Verifier
 *    roles, atomic claim/settle checkpoints, and fail-closed freeze on ambiguous outcomes.
 *
 * Zero external dependencies (Node.js 22+ built-in node:sqlite).
 */

import { serialize, coordinationSchema, registerContext, contextKey, cacheKey,
  available, acquire, validateOwner, transfer } from './coordinator.mjs';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { PilotLedger, Denied } from '../../integrations/d1/ledger.mjs';
import { State } from '../../dashboard/state.mjs';
import { encodeA2ACapsule, evaluatePreflightBudget } from './booster.mjs';
import { boostWithTokenManager } from './token-manager-bridge.mjs';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(process.env.SUPERAGENT_ROOT || resolve(THIS_DIR, '../..'));
const LEDGER_SCHEMA_SQL = readFileSync(resolve(REPO_ROOT, 'integrations/d1/schema.sql'), 'utf8');

const APPROVED_BENCHMARK_CAP = 100_000;
const MAX_BRIEF_CHARS = 1200;
const MAX_CHECKPOINT_CHARS = 1200;
const VALID_ROLES = new Set(['planner', 'researcher', 'worker', 'verifier', 'orchestrator']);
const VALID_TIERS = new Set(['fast', 'balanced', 'reasoning']);

const TEAM_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS sa_team_runs (
  run_id TEXT PRIMARY KEY NOT NULL,
  goal TEXT NOT NULL,
  brief TEXT NOT NULL,
  cap INTEGER NOT NULL CHECK(cap BETWEEN 1 AND 1000000000),
  max_parallel INTEGER NOT NULL CHECK(max_parallel BETWEEN 1 AND 12),
  policy_version TEXT NOT NULL,
  frozen INTEGER NOT NULL DEFAULT 0 CHECK(frozen IN (0,1)),
  tokens_saved_estimate INTEGER NOT NULL DEFAULT 0,
  created_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sa_team_tasks (
  run_id TEXT NOT NULL REFERENCES sa_team_runs(run_id),
  task_id TEXT NOT NULL,
  role TEXT NOT NULL,
  model_tier TEXT NOT NULL,
  title TEXT NOT NULL,
  scope TEXT NOT NULL,
  done_when TEXT NOT NULL,
  depends_on_json TEXT NOT NULL,
  dedup_key TEXT NOT NULL,
  input_bound INTEGER NOT NULL CHECK(input_bound >= 0),
  output_bound INTEGER NOT NULL CHECK(output_bound >= 1),
  status TEXT NOT NULL CHECK(status IN ('pending','in_progress','completed','cached','failed','ambiguous')),
  worker_id TEXT,
  seq INTEGER NOT NULL DEFAULT 0,
  actual_input INTEGER NOT NULL DEFAULT 0,
  actual_output INTEGER NOT NULL DEFAULT 0,
  checkpoint_json TEXT,
  updated_at_ms INTEGER NOT NULL,
  PRIMARY KEY (run_id, task_id)
);

CREATE TABLE IF NOT EXISTS sa_team_cache (
  dedup_key TEXT PRIMARY KEY NOT NULL,
  policy_version TEXT NOT NULL,
  checkpoint_json TEXT NOT NULL,
  tokens_saved INTEGER NOT NULL DEFAULT 0,
  created_at_ms INTEGER NOT NULL
);
`;

const isId = (x) => typeof x === 'string' && /^[A-Za-z0-9_.:-]{1,120}$/.test(x);
const isInt = (x, min = 0, max = 1e9) => Number.isSafeInteger(x) && x >= min && x <= max;
const nonEmpty = (x, maxLen) => typeof x === 'string' && x.trim().length > 0 && x.length <= maxLen;

function sha256(str) {
  return createHash('sha256').update(String(str), 'utf8').digest('hex');
}

export const computeDedupKey = contextKey;

function makeAdapter(db) {
  return {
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
}

function withTeamDb(dbPath, fn) {
  return serialize(() => transact(dbPath, fn));
}

async function transact(dbPath, fn) {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;');
    db.exec('BEGIN IMMEDIATE');
    db.exec(LEDGER_SCHEMA_SQL);
    db.exec(TEAM_SCHEMA_SQL);
    db.exec(coordinationSchema);
    const ledger = new PilotLedger(makeAdapter(db));
    const result = await fn(db, ledger);
    db.exec('COMMIT');
    return result;
  } catch (err) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw err;
  } finally {
    db.close();
  }
}

function parseDeps(raw) {
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function parseJsonOrNull(raw) {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function validateTaskGraph(tasks) {
  if (!Array.isArray(tasks) || tasks.length === 0 || tasks.length > 64) {
    throw new Denied('tasks must be a non-empty array of 1..64 items');
  }
  const ids = new Set();
  for (const t of tasks) {
    if (!t || typeof t !== 'object' || Array.isArray(t)) throw new Denied('invalid task entry');
    if (!isId(t.taskId)) throw new Denied(`invalid taskId: ${t.taskId}`);
    if (ids.has(t.taskId)) throw new Denied(`duplicate taskId: ${t.taskId}`);
    ids.add(t.taskId);
    if (!VALID_ROLES.has(t.role)) throw new Denied(`invalid role for ${t.taskId}`);
    const tier = t.modelTier ?? (t.role === 'planner' || t.role === 'orchestrator' ? 'reasoning' : t.role === 'researcher' ? 'fast' : 'balanced');
    if (!VALID_TIERS.has(tier)) throw new Denied(`invalid modelTier for ${t.taskId}`);
    if (!nonEmpty(t.title, 200)) throw new Denied(`invalid title for ${t.taskId}`);
    if (!nonEmpty(t.scope, 400)) throw new Denied(`invalid scope for ${t.taskId}`);
    if (!nonEmpty(t.doneWhen, 400)) throw new Denied(`invalid doneWhen for ${t.taskId}`);
    if (!isInt(t.inputBound ?? 1500, 0)) throw new Denied(`invalid inputBound for ${t.taskId}`);
    if (!isInt(t.outputBound ?? 1000, 1)) throw new Denied(`invalid outputBound for ${t.taskId}`);
  }
  // Verify dependencies exist and contain no cycles.
  const depMap = new Map();
  for (const t of tasks) {
    const deps = t.dependsOn ?? [];
    if (!Array.isArray(deps)) throw new Denied(`dependsOn must be array for ${t.taskId}`);
    for (const d of deps) {
      if (!ids.has(d)) throw new Denied(`unknown dependency ${d} in ${t.taskId}`);
      if (d === t.taskId) throw new Denied(`self-dependency in ${t.taskId}`);
    }
    depMap.set(t.taskId, deps);
  }
  const visited = new Map(); // 0=unvisited, 1=visiting, 2=done
  function dfs(node) {
    const state = visited.get(node) || 0;
    if (state === 1) throw new Denied(`cycle detected in task graph at ${node}`);
    if (state === 2) return;
    visited.set(node, 1);
    for (const dep of depMap.get(node) || []) dfs(dep);
    visited.set(node, 2);
  }
  for (const id of ids) dfs(id);
}

export async function teamStart(dbPath, args, { attach = false } = {}) {
  const {
    runId,
    goal,
    brief,
    cap = APPROVED_BENCHMARK_CAP,
    maxParallel = 4,
    policyVersion = 'v1',
    compressionPreset = 'turbo',
    tasks,
  } = args;

  if (!isId(runId)) throw new Denied('invalid runId');
  if (!nonEmpty(goal, 300)) throw new Denied('goal must be 1..300 chars');
  if (!nonEmpty(brief, MAX_BRIEF_CHARS)) {
    throw new Denied(`compressed brief must be 1..${MAX_BRIEF_CHARS} chars to save tokens`);
  }
  if (!['off', 'balanced', 'turbo', 'ultra_a2a'].includes(compressionPreset)) {
    throw new Denied('compressionPreset must be off, balanced, turbo, or ultra_a2a');
  }
  if (!isInt(cap, 1, APPROVED_BENCHMARK_CAP)) throw new Denied('invalid cap');
  if (!isInt(maxParallel, 1, 12)) throw new Denied('maxParallel must be 1..12');
  if (!isId(policyVersion)) throw new Denied('invalid policyVersion');
  validateTaskGraph(tasks);

  const boostedBrief = await boostWithTokenManager({
    text: brief.trim(),
    preset: compressionPreset,
    contentType: 'prompt',
  });
  const storedBrief = boostedBrief.compressedText.slice(0, MAX_BRIEF_CHARS);

  return await withTeamDb(dbPath, async (db, ledger) => {
    // A team may join an existing approved run, never replace it or reset usage.
    if (attach) {
      const current = await ledger.status(runId);
      if (current.cap !== cap || current.blocked || !current.remaining) throw new Denied('budget unavailable');
      if (db.prepare('SELECT 1 FROM sa_team_runs WHERE run_id=?').get(runId)) throw new Denied('team already exists');
    } else {
      await ledger.create(runId, cap);
    }
    const now = Date.now();
    db.prepare(
      'INSERT INTO sa_team_runs(run_id, goal, brief, cap, max_parallel, policy_version, frozen, tokens_saved_estimate, created_at_ms) VALUES(?,?,?,?,?,?,0,?,?)'
    ).run(runId, goal.trim(), storedBrief, cap, maxParallel, policyVersion, boostedBrief.savedTokens * tasks.length, now);

    const insertTask = db.prepare(
      `INSERT INTO sa_team_tasks(
        run_id, task_id, role, model_tier, title, scope, done_when,
        depends_on_json, dedup_key, input_bound, output_bound, status, updated_at_ms
      ) VALUES(?,?,?,?,?,?,?,?,?,?,?,'pending',?)`
    );

    const plannedBudget = tasks.reduce(
      (sum, t) => sum + (t.inputBound ?? 1500) + (t.outputBound ?? 1000),
      0
    );

    for (const t of tasks) {
      const tier =
        t.modelTier ??
        (t.role === 'planner' || t.role === 'orchestrator'
          ? 'reasoning'
          : t.role === 'researcher'
          ? 'fast'
          : 'balanced');
      const inputBound = t.inputBound ?? 1500;
      const outputBound = t.outputBound ?? 1000;
      const deps = t.dependsOn ?? [];
      registerContext(db, args, t, policyVersion, tier);
      const dedupKey = computeDedupKey({
        brief, goal, projectId:args.projectId, sourceCommit:args.sourceCommit, dataVersion:args.dataVersion,
        dependencyFacts:args.dependencyFacts,
        role: t.role,
        title: t.title,
        scope: t.scope,
        doneWhen: t.doneWhen,
        policyVersion,
      });
      insertTask.run(
        runId,
        t.taskId,
        t.role,
        tier,
        t.title.trim(),
        t.scope.trim(),
        t.doneWhen.trim(),
        JSON.stringify(deps),
        dedupKey,
        inputBound,
        outputBound,
        now
      );
    }

    const status = await buildTeamSnapshot(db, ledger, runId);
    return {
      ...status,
      plannedUpperBoundTokens: plannedBudget,
      withinBudget: plannedBudget <= status.ledger.remaining,
      briefCompression: {
        preset: compressionPreset,
        originalTokens: boostedBrief.originalTokens,
        compressedTokens: boostedBrief.compressedTokens,
        savedTokensPerWorker: boostedBrief.savedTokens,
        compressionPct: boostedBrief.compressionPct,
      },
    };
  });
}

function getRunnableTasks(db, runRow, tasks) {
  if (runRow.frozen) return [];
  const doneIds = new Set(
    tasks.filter((t) => t.status === 'completed' || t.status === 'cached').map((t) => t.task_id)
  );
  const activeCount = tasks.filter((t) => t.status === 'in_progress').length;
  const slots = Math.max(0, runRow.max_parallel - activeCount);
  if (slots === 0) return [];

  const runnable = [];
  for (const t of tasks) {
    if (t.status !== 'pending') continue;
    const deps = parseDeps(t.depends_on_json);
    if (deps.every((d) => doneIds.has(d))) {
      runnable.push(t);

    }
  }
  return available(db, runRow, tasks, runnable);
}

function buildCapsule(runRow, task, depCheckpoints, cacheRow) {
  const depFacts = depCheckpoints.flatMap((d) => d.keyFacts || []);
  return {
    runId: runRow.run_id,
    taskId: task.task_id,
    role: task.role,
    modelTier: task.model_tier,
    title: task.title,
    scope: task.scope,
    doneWhen: task.done_when,
    tokenSlice: {
      inputBound: task.input_bound,
      outputBound: task.output_bound,
      maxTotal: task.input_bound + task.output_bound,
    },
    sharedBrief: runRow.brief,
    dependencyContext: depCheckpoints,
    a2aCapsule: encodeA2ACapsule({
      role: task.role,
      taskId: task.task_id,
      goal: task.title,
      scope: task.scope,
      doneWhen: task.done_when,
      facts: depFacts,
    }),
    cacheAvailable: !!cacheRow,
    cachedCheckpoint: cacheRow ? parseJsonOrNull(cacheRow.checkpoint_json) : null,
  };
}

export async function teamNextWave(dbPath, args) {
  const { runId } = args;
  if (!isId(runId)) throw new Denied('invalid runId');

  return await withTeamDb(dbPath, async (db, ledger) => {
    const runRow = db.prepare('SELECT * FROM sa_team_runs WHERE run_id=?').get(runId);
    if (!runRow) throw new Denied('unknown team runId');
    const ledgerStatus = await ledger.status(runId);
    const tasks = db.prepare('SELECT * FROM sa_team_tasks WHERE run_id=? ORDER BY rowid ASC').all(runId);

    if (runRow.frozen || ledgerStatus.blocked) {
      return {
        runId,
        frozen: true,
        reason: 'Run is frozen or ledger is blocked; reconcile ambiguous work before continuing.',
        ledger: ledgerStatus,
        wave: [],
      };
    }

    const runnable = getRunnableTasks(db, runRow, tasks);
    const byId = new Map(tasks.map((t) => [t.task_id, t]));
    const cacheStmt = db.prepare('SELECT * FROM sa_team_cache WHERE dedup_key=? AND policy_version=?');

    let remainingBudget = ledgerStatus.remaining;
    const wave = [];
    const deferredForBudget = [];

    for (const t of runnable) {
      const key = cacheKey(db,t,tasks);
      const cacheRow = key ? cacheStmt.get(key, runRow.policy_version) : null;
      const needed = cacheRow ? 0 : t.input_bound + t.output_bound;
      if (needed > remainingBudget) {
        deferredForBudget.push({ taskId: t.task_id, neededTokens: needed, remainingBudget });
        continue;
      }
      remainingBudget -= needed;
      const deps = parseDeps(t.depends_on_json).map((d) => {
        const dt = byId.get(d);
        const cp = dt ? parseJsonOrNull(dt.checkpoint_json) : null;
        return {
          taskId: d,
          summary: cp?.summary ?? null,
          changedFiles: cp?.changedFiles ?? [],
          keyFacts: cp?.keyFacts ?? [],
        };
      });
      wave.push(buildCapsule(runRow, t, deps, cacheRow));
    }

    return {
      runId,
      frozen: false,
      maxParallel: runRow.max_parallel,
      ledger: ledgerStatus,
      waveCount: wave.length,
      wave,
      deferredForBudget,
      allDone: tasks.every((t) => t.status === 'completed' || t.status === 'cached'),
    };
  });
}

export async function teamClaimTask(dbPath, args, host = 'gemini') {
  const {
    runId,
    taskId,
    workerId,
    provider = 'offline',
    model = 'host-agent',
    commandLimit = 25_000,
    useCache = true,
    liveApiConnected = false,
  } = args;
  if (!isId(runId)) throw new Denied('invalid runId');
  if (!isId(taskId)) throw new Denied('invalid taskId');
  if (!isId(workerId)) throw new Denied('invalid workerId');
  if (!['offline', 'openai', 'gemini'].includes(provider)) {
    throw new Denied('provider must be offline, openai, or gemini');
  }
  if (!isId(model)) throw new Denied('invalid model');
  if (!isInt(commandLimit, 1, APPROVED_BENCHMARK_CAP)) throw new Denied('invalid commandLimit');

  const isLive = provider !== 'offline' && liveApiConnected === true;
  const ledgerProvider = provider === 'openai' ? 'openai' : 'gemini';
  const executionMode = isLive ? 'live-api' : 'offline-first';

  return await withTeamDb(dbPath, async (db, ledger) => {
    const runRow = db.prepare('SELECT * FROM sa_team_runs WHERE run_id=?').get(runId);
    if (!runRow) throw new Denied('unknown team runId');
    if (runRow.frozen) throw new Denied('team run is frozen');

    const task = db.prepare('SELECT * FROM sa_team_tasks WHERE run_id=? AND task_id=?').get(runId, taskId);
    if (!task) throw new Denied('unknown taskId');
    if (task.status !== 'pending') throw new Denied(`task ${taskId} is not pending (status=${task.status})`);

    const tasks = db.prepare('SELECT * FROM sa_team_tasks WHERE run_id=?').all(runId);
    const doneIds = new Set(
      tasks.filter((t) => t.status === 'completed' || t.status === 'cached').map((t) => t.task_id)
    );
    const unmet = parseDeps(task.depends_on_json).filter((d) => !doneIds.has(d));
    if (unmet.length > 0) throw new Denied(`unmet dependencies: ${unmet.join(', ')}`);

    const now = Date.now();
    if (available(db,runRow,tasks,[task]).length !== 1) throw new Denied('worker limit or write conflict');
    const currentLedger = await ledger.status(runId);
    if (currentLedger.blocked) throw new Denied('run blocked');
    const key = cacheKey(db,task,tasks,provider,model);
    if (useCache && key) {
      const cached = db
        .prepare('SELECT * FROM sa_team_cache WHERE dedup_key=? AND policy_version=?')
        .get(key, runRow.policy_version);
      if (cached) {
        const saved = task.input_bound + task.output_bound;
        db.prepare(
          `UPDATE sa_team_tasks
           SET status='cached', worker_id=?, seq=seq+1, actual_input=0, actual_output=0,
               checkpoint_json=?, updated_at_ms=?
           WHERE run_id=? AND task_id=?`
        ).run(workerId, cached.checkpoint_json, now, runId, taskId);
        db.prepare('UPDATE sa_team_runs SET tokens_saved_estimate=tokens_saved_estimate+? WHERE run_id=?').run(
          saved,
          runId
        );
        return {
          runId,
          taskId,
          workerId,
          executionMode: 'offline-cache',
          externalApiCalls: 0,
          dedupHit: true,
          tokensUsed: 0,
          tokensSaved: saved,
          checkpoint: parseJsonOrNull(cached.checkpoint_json),
          ledger: await ledger.status(runId),
        };
      }
    }

    const preflight = evaluatePreflightBudget({
      cap: currentLedger.cap,
      used: currentLedger.spent,
      held: currentLedger.held,
      incoming: task.input_bound + task.output_bound,
      commandLimit,
      incomplete: Boolean(runRow.frozen) || currentLedger.blocked,
    });
    if (!preflight.allowed) {
      throw new Denied(`preflight blocked: ${preflight.reason}`);
    }

    const requestId = `task:${taskId}`;
    const hash = sha256(`${runId}\n${taskId}\n${task.dedup_key}`);
    await ledger.reserve({
      run: runId,
      request: requestId,
      provider: ledgerProvider,
      model,
      hash,
      input: task.input_bound,
      output: task.output_bound,
    });

    db.prepare(
      `UPDATE sa_team_tasks
       SET status='in_progress', worker_id=?, seq=seq+1, updated_at_ms=?
       WHERE run_id=? AND task_id=?`
    ).run(workerId, now, runId, taskId);
    const claimToken = acquire(db,task,host,workerId,key);

    return {
      runId,
      taskId,
      workerId,
      claimToken,
      executionMode,
      provider: isLive ? provider : 'host-runtime',
      externalApiCalls: 0,
      dedupHit: false,
      preflight,
      requestId,
      reservedTokens: task.input_bound + task.output_bound,
      ledger: await ledger.status(runId),
    };
  });
}

export async function teamCheckpoint(dbPath, args, host = 'gemini') {
  const {
    runId,
    taskId,
    outcome,
    summary,
    changedFiles = [],
    keyFacts = [],
    actualInput,
    actualOutput,
    cacheable = true,
  } = args;

  if (!isId(runId)) throw new Denied('invalid runId');
  if (!isId(taskId)) throw new Denied('invalid taskId');
  if (!['completed', 'failed', 'ambiguous', 'handoff'].includes(outcome)) {
    throw new Denied('invalid outcome');
  }
  if (!nonEmpty(summary, MAX_CHECKPOINT_CHARS)) {
    throw new Denied(`summary must be 1..${MAX_CHECKPOINT_CHARS} chars`);
  }
  if (!Array.isArray(changedFiles) || changedFiles.length > 50) throw new Denied('invalid changedFiles');
  if (!Array.isArray(keyFacts) || keyFacts.length > 20) throw new Denied('invalid keyFacts');
  if (['failed','completed'].includes(outcome) && !isInt(actualInput, 0)) throw new Denied('invalid actualInput');
  if (['failed','completed'].includes(outcome) && !isInt(actualOutput, 0)) throw new Denied('invalid actualOutput');

  return await withTeamDb(dbPath, async (db, ledger) => {
    const runRow = db.prepare('SELECT * FROM sa_team_runs WHERE run_id=?').get(runId);
    if (!runRow) throw new Denied('unknown team runId');
    const task = db.prepare('SELECT * FROM sa_team_tasks WHERE run_id=? AND task_id=?').get(runId, taskId);
    if (!task) throw new Denied('unknown taskId');
    if (task.status !== 'in_progress' && task.status !== 'ambiguous') {
      throw new Denied(`cannot checkpoint task in status=${task.status}`);
    }

    const requestId = `task:${taskId}`;
    const hash = sha256(`${runId}\n${taskId}\n${task.dedup_key}`);
    const owner = validateOwner(db,task,host,args);
    if (outcome === 'handoff') return transfer(db,task,owner,args);
    const now = Date.now();
    const checkpoint = {
      summary: summary.trim(),
      changedFiles: changedFiles.map(String),
      keyFacts: keyFacts.map(String),
      recordedAtMs: now,
    };
    const checkpointStr = JSON.stringify(checkpoint);

    if (outcome === 'ambiguous') {
      // Transition held -> sent -> unknown so tokens remain held and run freezes!
      try {
        await ledger.claim(runId, requestId, hash);
      } catch {
        // Already sent/unknown
      }
      await ledger.unknown(runId, requestId);
      db.prepare('UPDATE sa_team_runs SET frozen=1 WHERE run_id=?').run(runId);
      db.prepare(
        `UPDATE sa_team_tasks SET status='ambiguous', seq=seq+1, checkpoint_json=?, updated_at_ms=?
         WHERE run_id=? AND task_id=?`
      ).run(checkpointStr, now, runId, taskId);
      return {
        runId,
        taskId,
        status: 'ambiguous',
        frozen: true,
        ledger: await ledger.status(runId),
      };
    }

    // Completed or failed with known actual token usage: claim (if held) then settle.
    if (task.status === 'in_progress') {
      await ledger.claim(runId, requestId, hash);
    }
    await ledger.settle(runId, requestId, actualInput, actualOutput);
    const ledgerStatus = await ledger.status(runId);
    const breached = actualInput > task.input_bound || actualOutput > task.output_bound || ledgerStatus.blocked;
    if (breached) {
      db.prepare('UPDATE sa_team_runs SET frozen=1 WHERE run_id=?').run(runId);
    }

    db.prepare(
      `UPDATE sa_team_tasks
       SET status=?, seq=seq+1, actual_input=?, actual_output=?, checkpoint_json=?, updated_at_ms=?
       WHERE run_id=? AND task_id=?`
    ).run(outcome, actualInput, actualOutput, checkpointStr, now, runId, taskId);

    db.prepare('DELETE FROM sa_job_owner_v2 WHERE run_id=? AND task_id=?').run(runId,taskId);
    if (task.status === 'ambiguous' && !breached) {
      db.prepare('UPDATE sa_team_runs SET frozen=0 WHERE run_id=?').run(runId);
    }
    if (outcome === 'completed' && cacheable && !breached && owner.cache_key) {
      db.prepare(
        `INSERT OR REPLACE INTO sa_team_cache(dedup_key, policy_version, checkpoint_json, tokens_saved, created_at_ms)
         VALUES(?,?,?,0,?)`
      ).run(owner.cache_key, runRow.policy_version, checkpointStr, now);
    }

    return {
      runId,
      taskId,
      status: outcome,
      breached,
      actualInput,
      actualOutput,
      savedVsBound: Math.max(0, task.input_bound + task.output_bound - (actualInput + actualOutput)),
      ledger: ledgerStatus,
    };
  });
}

async function buildTeamSnapshot(db, ledger, runId) {
  const runRow = db.prepare('SELECT * FROM sa_team_runs WHERE run_id=?').get(runId);
  if (!runRow) throw new Denied('unknown team runId');
  const ledgerStatus = await ledger.status(runId);
  const tasks = db.prepare('SELECT * FROM sa_team_tasks WHERE run_id=? ORDER BY rowid ASC').all(runId);

  // Also feed cumulative State telemetry (source-neutral, zero secrets).
  const telemetry = new State(runId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80));
  for (const t of tasks) {
    const mapped =
      t.status === 'pending'
        ? 'queued'
        : t.status === 'in_progress'
        ? 'running'
        : t.status === 'completed' || t.status === 'cached'
        ? 'completed'
        : t.status === 'ambiguous'
        ? 'paused'
        : 'failed';
    telemetry.apply({
      run: telemetry.run,
      agent: t.task_id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80),
      seq: Math.max(1, t.seq),
      status: mapped,
      elapsedMs: Math.max(0, t.updated_at_ms - runRow.created_at_ms),
      used: t.actual_input + t.actual_output,
      reserved: t.status === 'in_progress' || t.status === 'ambiguous' ? t.input_bound + t.output_bound : 0,
      queueMs: 0,
    });
  }

  const completedCount = tasks.filter((t) => t.status === 'completed' || t.status === 'cached').length;
  const cachedCount = tasks.filter((t) => t.status === 'cached').length;
  const runnable = getRunnableTasks(db, runRow, tasks).map((t) => t.task_id);

  return {
    runId: runRow.run_id,
    goal: runRow.goal,
    brief: runRow.brief,
    policyVersion: runRow.policy_version,
    maxParallel: runRow.max_parallel,
    frozen: Boolean(runRow.frozen) || ledgerStatus.blocked,
    progress: {
      total: tasks.length,
      completed: completedCount,
      cached: cachedCount,
      inProgress: tasks.filter((t) => t.status === 'in_progress').length,
      pending: tasks.filter((t) => t.status === 'pending').length,
      failed: tasks.filter((t) => t.status === 'failed').length,
      ambiguous: tasks.filter((t) => t.status === 'ambiguous').length,
      percent: tasks.length > 0 ? Math.round((completedCount / tasks.length) * 100) : 0,
    },
    tokensSavedByDedup: runRow.tokens_saved_estimate,
    ledger: ledgerStatus,
    nextRunnableTaskIds: runnable,
    tasks: tasks.map((t) => ({
      taskId: t.task_id,
      role: t.role,
      modelTier: t.model_tier,
      title: t.title,
      status: t.status,
      workerId: t.worker_id,
      dependsOn: parseDeps(t.depends_on_json),
      bounds: { input: t.input_bound, output: t.output_bound },
      actual: { input: t.actual_input, output: t.actual_output },
      checkpoint: parseJsonOrNull(t.checkpoint_json),
    })),
    telemetry: telemetry.snapshot(),
  };
}

export async function teamStatus(dbPath, args) {
  const { runId } = args;
  if (!isId(runId)) throw new Denied('invalid runId');
  return await withTeamDb(dbPath, (db, ledger) => buildTeamSnapshot(db, ledger, runId));
}
