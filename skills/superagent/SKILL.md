---
name: superagent
description: >-
  Activate SuperAgent Mode (/superagent): a token-economical, parallel,
  fail-closed multi-agent collaboration workflow (like /teamwork) built on
  SuperAgent's global 100,000-token budget ledger, compressed Task Capsules,
  single-flight dedup caching, and Planner -> Parallel Workers -> Independent
  Verifier waves. Use whenever the user invokes /superagent or asks for
  multi-agent collaboration that saves tokens, runs faster, and verifies output.
---

# SuperAgent Collaborative Multi-Agent Mode (`/superagent`)

Run complex tasks using a coordinated team of specialist agents (**Planner → Parallel Workers → Independent Verifier**) engineered to work **100% offline-first (no external API keys required)** while **minimizing token burn**, **maximizing parallel speed**, and **delivering verified high-intelligence results**.

> **Offline-First, Live-Optional Rule**: Never require or prompt for external API keys (`OPENAI_API_KEY`, `GEMINI_API_KEY`) to run `/superagent`. Execute all planning, parallel worker waves, SQLite budget tracking, single-flight dedup caching, and verification natively through the host runtime (Antigravity / Gemini CLI). Only route to external provider APIs if the user already has a verified API + fresh `SA_POLICY_JSON` + explicit live approval connected (`liveApiConnected: true`).

## Why SuperAgent v2.0 Saves Tokens & Runs Faster

1. **Offline-First by Default (`0` External API Calls)**: Uses host subagents + local SQLite `PilotLedger` out of the box; seamlessly upgrades if external provider APIs are connected.
2. **5-Stage Thai+EN Token & Agent Booster (`superagent_boost_context`, `superagent_agent_boost`)**: Protected-span shielding, Code Skeletonizer (`code_distill`), Minimal Unified Delta (`@DELTA/1`), Log Distiller, Compact File Tree, `@A2A/1` capsules, and KV Prefix-Cache alignment.
3. **Global 100,000-Token Budget Ledger + VNext Preflight (`superagent_preflight_budget`)**: Every run binds to an immutable token cap and checks `commandLimit` + `remaining` + `incomplete` before claiming.
4. **Compressed `@A2A/1` Task Capsules (<= 1,200 chars)**: Workers NEVER receive full conversation transcripts. They receive only `sharedBrief`, `a2aCapsule`, exact `scope`, `doneWhen`, and compressed `dependencyContext`.
5. **Single-Flight Dedup Cache (0 Tokens on Hit)**: Supply projectId, dataVersion, sourceCommit, dependencyFacts and exact writePaths. Only reuse matching raw context and dependency results.
6. **Bounded Parallel Waves (`maxParallel`, default 4)**: Independent DAG nodes execute concurrently in parallel subagent calls — zero wasted serial waiting and zero polling loops.
7. **Antigravity Lifecycle Guardrails (`hooks.json`)**: Automatic runaway tool-loop circuit breaker (`>= 3` repeats), automatic `view_file` capping on oversized unbounded reads (`>30KB` -> L1–200; `>12KB` on `>10K RED ALERT` -> L1–120), and fail-closed freeze on ambiguity/breach.

## Execution Protocol

### Step 1: Decompose Into Minimal Acyclic DAG
1. If the codebase structure is unknown, delegate a single fast recon pass to `superagent-planner` (or inspect only the top-level files yourself).
2. Design the smallest acyclic DAG with clear non-overlapping file scopes:
   - Wave 1: `planner` / `researcher` (only if architecture/discovery is needed)
   - Wave 2..N: independent `worker` slices in parallel (`dependsOn` explicit, non-overlapping files so parallel edits never collide)
   - Final Wave: `verifier` (`superagent-verifier`) depending on all implementation slices
3. Register the run with `superagent_team_start` (`runId`, `goal`, compressed `brief <= 1200 chars`, `cap <= 100000`, `maxParallel`, `tasks`).

### Step 2: Execute Parallel Waves
Repeat until `allDone: true` or `frozen: true`:
1. Call `superagent_team_next_wave` to get the exact runnable parallel batch of **Task Capsules** within remaining budget.
2. For each capsule in `wave`:
   - Call `superagent_team_claim` (`runId`, `taskId`, `workerId`). Wait for success and retain the claimToken privately.
   - If `dedupHit: true`, **do NOT spawn a subagent** — reuse the cached checkpoint for 0 tokens!
3. Spawn all remaining claimed tasks in the wave **in parallel** (one `invoke_subagent` call with multiple entries):
   - `planner` / `researcher` → `superagent-planner`
   - `worker` → `superagent-worker`
   - `verifier` → `superagent-verifier`
   - Pass **ONLY the Task Capsule JSON** (never paste long chat history).
4. Stop calling tools and wait reactively for subagent completions (never poll).
5. As each worker returns its compact checkpoint, call `superagent_team_checkpoint` (same workerId and private claimToken, `completed` | `failed` | `ambiguous`, compact `summary`, `changedFiles`, `keyFacts`, `actualInput`, `actualOutput`).
   - If `ambiguous` or `frozen: true`: halt immediately and report reconciliation status to the user — never auto-retry!

### Step 3: Final Report
Call `superagent_team_status` once and report concisely to the user:
- Delivered changes & verification evidence (tests passed / diffs checked)
- Budget & efficiency summary (`spent`, `remaining`, `tokensSavedByDedup`, parallel waves completed)
- Any remaining risks or follow-ups
