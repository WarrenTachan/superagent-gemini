# Super Agent Gemini&Anti for Gemini CLI

See [installation and shared budget](../README.md).

## MCP Tools (`superagent-gemini`)

### Read-Only / Offline Inspection Tools
- `superagent_get_status` — Redacted provider secret presence (booleans only, never key values), live-enablement gates, policy freshness, and local ledger summary.
- `superagent_get_models` — Redacted GPT + Gemini catalog following the `/v1/models` contract (`configured` vs `verifiedPolicy` vs `selectable` vs `dispatchReady`; Claude optional; Antigravity reported as host runtime).
- `superagent_select_provider` — Deterministic pre-dispatch selector (OpenAI preferred, Gemini eligible fallback; fails closed on `possiblySent: true`).
- `superagent_ledger_status` — Authoritative `cap`, `spent`, `held`, `remaining`, and `blocked` state from the isolated SQLite `PilotLedger`.
- `superagent_run_reliability_sim` — Executes the deterministic offline 9-scenario Reliability Center fault-injection simulator (`reliability/simulator.py`, 0 API calls).
- `superagent_telemetry_benchmark` — Runs the offline cumulative-state telemetry benchmark (`dashboard/state.mjs`).

### Guarded Ledger Mutation Tools
Protected by `hooks.json` (`force_ask` on Antigravity), `hooks/hooks.json` (`BeforeTool` secret & cap guard on Gemini CLI), and `policies/superagent.toml` (`ask_user` on Gemini CLI):
- `superagent_ledger_init` — Creates a **new** isolated pilot run with an immutable cap (approved benchmark default: `100,000` tokens).
- `superagent_ledger_reserve_dispatch` — Atomic `PilotLedger.reserveForDispatch` (single guarded reserve + claim with SHA-256 digest).
- `superagent_ledger_settle` — Idempotent settlement with verified actual input/output tokens; blocks run permanently on bound breach.
- `superagent_ledger_mark_unknown` — Freezes/blocks run and holds reserved tokens on ambiguous dispatch until trusted reconciliation.

---

## Shared Skills

- `superagent-budget-ledger` — Operating the fail-closed 100,000-token SQLite/D1 ledger.
- `superagent-provider-routing` — Auditing `SA_POLICY_JSON` (<=24h `validUntilMs`) and GPT + Gemini pre-dispatch routing.
- `superagent-reliability-sim` — Running the 9-scenario offline Reliability Center fault-injection harness.
- `superagent-dashboard-telemetry` — Operating local loopback SSE telemetry and stress benchmarks.

## Gemini CLI Custom Slash Commands

- `/superagent:status` — Redacted status and live-gate report.
- `/superagent:models` — Verified GPT + Gemini model catalog.
- `/superagent:budget` — Inspect or manage the isolated SQLite budget ledger.
- `/superagent:simulate` — Run offline 9-scenario reliability simulation.
- `/superagent:dashboard` — Run offline telemetry benchmark and local SSE instructions.

---

## Security & Safety Boundaries

- **No live provider calls or paid tokens** are initiated by this MCP server.
- **No secret exfiltration**: Hook guard hard-denies tool calls containing raw API keys (`sk-...`, `AIza...`, `Bearer ...`).
- **No production overwrite**: Bind the existing isolated SQLite ledger once per OS user. Never point this at a production database.

## Tests

```sh
node --test tests/plugin-*.test.mjs
```
