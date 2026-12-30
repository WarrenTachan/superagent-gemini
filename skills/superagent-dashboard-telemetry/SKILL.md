---
name: superagent-dashboard-telemetry
description: >-
  Use this skill when running SuperAgent's local SSE telemetry dashboard,
  testing cumulative agent status ingestion, or executing the synthetic
  11/50/100-agent telemetry benchmarks.
---

# SuperAgent Local SSE Telemetry & Benchmarks

Operate and benchmark the zero-dependency cumulative telemetry engine (`dashboard/state.mjs`, `dashboard/server.mjs`, `dashboard/benchmark.mjs`, `dashboard/stress-benchmark.mjs`).

## Security & Telemetry Invariants

- **Cumulative snapshots only**: Every event carries `run`, `agent`, monotonic `seq`, `status`, `elapsedMs`, `used`, `reserved`, `queueMs`. Stale or duplicate `seq` values are rejected.
- **No secrets or prompts in events**: Extra fields are rejected by `validEvent`.
- **Loopback only**: Local dashboard binds `127.0.0.1` only; `--demo` rejects `/ingest`.
- **Informational only**: Never derive the authoritative global token cap from dashboard metrics (`budgetVerified: false`).

## Steps

1. **Run quick offline benchmark via MCP**: Call `superagent_telemetry_benchmark` (e.g. `agents: 11, steps: 100` or `agents: 100, steps: 100`).
2. **Run full CLI benchmarks**:
   ```sh
   node dashboard/benchmark.mjs
   node dashboard/stress-benchmark.mjs
   ```
3. **Run local demo dashboard** (explicitly simulated):
   ```sh
   node dashboard/server.mjs --demo
   ```
4. **Run local authenticated ingest mode** (loopback only, never expose publicly):
   ```sh
   SA_RUN_ID=local-pilot-1 SA_EVENT_KEY=<32+byte-random-secret> node dashboard/server.mjs
   ```

## Verification

```sh
node --test tests/state.test.mjs tests/stream.test.mjs
```
