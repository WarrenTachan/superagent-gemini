# SuperAgent Plugin for Antigravity & Gemini CLI

Dual-host plugin/extension packaging the **SuperAgent** reference architecture (`WarrenTachan/SuperAgent`) for both **Google Antigravity** (App / CLI / IDE) and **Gemini CLI**.

Zero external npm dependencies — runs directly on **Node.js 22+** (built-in `node:sqlite`) and **Python 3.12+**.

---

## Included Components

| Layer | Antigravity | Gemini CLI | Location |
| :--- | :--- | :--- | :--- |
| **Manifest** | `plugin.json` | `gemini-extension.json` | Repo root |
| **MCP Server (stdio)** | `mcp_config.json` (`${PLUGIN_ROOT}`) | `gemini-extension.json` (`${extensionPath}`) | `plugin/mcp/server.mjs` |
| **Safety Hooks** | `hooks.json` (`PreToolUse`) | `hooks/hooks.json` (`BeforeTool`) | `plugin/scripts/guard-safety.mjs` |
| **Policy Engine** | `rules/AGENTS.md` + `force_ask` hook | `policies/superagent.toml` (`ask_user`) | `rules/`, `policies/` |
| **Context / Rules** | `rules/AGENTS.md` | `GEMINI.md` | `rules/AGENTS.md`, `GEMINI.md` |
| **Agent Skills** | `skills/*/SKILL.md` | `skills/*/SKILL.md` | `skills/` (4 shared skills) |
| **Slash Commands** | MCP Prompts + Suggested Prompts | `/superagent:*` (`.toml`) | `commands/superagent/` |
| **Logo** | `assets/logo.svg` | — | `assets/logo.svg` |

---

## Installation

### 1. Google Antigravity (App / CLI / IDE)

**Clone and install via Antigravity CLI (`agy`):**
```sh
git clone https://github.com/WarrenTachan/SuperAgent.git
agy plugin install ./SuperAgent
agy plugin list
```
*(Or inside an interactive `agy` session, run `/plugin install /path/to/SuperAgent`.)*

**Or symlink directly into `~/.gemini/config/plugins/superagent` (works for App, CLI, and IDE):**
```sh
node plugin/scripts/install.mjs --target antigravity
```
Then open **Antigravity App → Plugins → Installed** (switch **Settings → General → Interface Layout** to **Software Engineering** if MCP Servers/Skills are hidden).

### 2. Gemini CLI

**From GitHub (recommended):**
```sh
gemini extensions install https://github.com/WarrenTachan/SuperAgent
```

**Link a local clone for development:**
```sh
gemini extensions link /path/to/SuperAgent
# or using the bundled helper:
node plugin/scripts/install.mjs --target gemini
```

**Install for both hosts at once:**
```sh
node plugin/scripts/install.mjs --target both
```

**Validate all plugin manifests and files:**
```sh
node plugin/scripts/install.mjs --validate
```

---

## MCP Tools (`superagent`)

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
- **No production overwrite**: Isolated local SQLite ledger defaults to `~/.gemini/superagent-data/pilot-ledger.sqlite` (or `$SUPERAGENT_DATA_DIR` / `$SA_LEDGER_PATH`). Never point this at a production database.

## Tests

```sh
node --test tests/plugin-*.test.mjs
```
