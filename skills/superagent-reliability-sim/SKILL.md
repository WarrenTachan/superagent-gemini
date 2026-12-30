---
name: superagent-reliability-sim
description: >-
  Use this skill when running the offline 9-scenario SuperAgent Reliability
  Center fault-injection simulation, inspecting failover/circuit-breaker traces,
  or verifying production integration blockers in reliability/DEPLOYMENT.md.
---

# SuperAgent Offline Reliability Center Simulation

Run deterministic offline fault-injection scenarios (`reliability/simulator.py`) to verify circuit breakers, half-open recovery, provider pinning, ambiguous-dispatch freezes, and SQLite budget cap enforcement with zero external API calls.

## Scenarios

- `normal`: Healthy baseline across all 6 synthetic provider labels.
- `two_down`: Two providers fail during ticks 1..5; agents migrate to healthy providers.
- `two_down_pinned`: Same outage with per-agent provider pinning (wait events instead of migration).
- `five_down`: Five providers unavailable; single remaining provider absorbs bounded load.
- `all_down_recover`: Full outage ticks 0..4 followed by half-open (capacity 1) recovery.
- `all_down`: Sustained outage across all ticks.
- `ambiguous_dispatch`: Ambiguous sent request freezes the entire run and holds funds.
- `budget_cap`: Low cap (`10,000` tokens) halts dispatches before overspending.
- `incompatible`: Pinned agents cannot migrate when their only allowed provider is down.

> All six provider labels (`GPT`, `Antigravity`, `Gemini`, `Claude`, `DeepSeek`, `Qwen`) are synthetic simulation names only — not live vendor connectivity.

## Steps

1. **Run via MCP tool**: Call `superagent_run_reliability_sim` with `scenario: "all"` (or a specific scenario). Set `writeTrace: true` if you want to generate `reliability/trace.json` for the local SSE viewer.
2. **Inspect key metrics**: Compare `completed`, `steps`, `ticks`, `requests`, `migrations`, `waitEvents`, `unknown`, `ledger.frozen`, and verify `apiCalls === 0`.
3. **Review production blockers**: Read MCP resource `superagent://docs/deployment` (`reliability/DEPLOYMENT.md`) before proposing any live deployment.
4. **Optional local SSE viewer** (read-only loopback):
   ```sh
   python3 reliability/simulator.py --output reliability/trace.json
   node reliability/server.mjs
   ```

## Verification

```sh
python3 -m unittest discover -s reliability -v
node --test tests/reliability-stream.test.mjs
```
