<p align="center">
  <img src="./assets/hero.svg" alt="Super Agent Gemini&amp;Anti for Gemini CLI — Multilingual Edition" width="100%" />
</p>

<h1 align="center">Super Agent Gemini&amp;Anti for Gemini CLI (v3.1.0)</h1>

<p align="center">
  Standalone <strong>Gemini CLI</strong> edition of SuperAgent — 10-language auto-detect (<code>0.002 ms</code>), 6 modular packs (<code>TH · ZH · JA · KO · VI · ID</code>), install-time pruning, 18 MCP tools, fail-closed 100K atomic ledger, and optional one-way Token Manager bridge.
</p>

<p align="center">
  <img src="./assets/benchmarks.svg" alt="SuperAgent v3.1 Verified Local Benchmark Chart" width="100%" />
</p>

## Gemini CLI

**Before upgrading** follow the [coordination guide](docs/coordination.md). Use the same OS profile and existing run. Installation never provisions a budget.

Use `node plugin/scripts/install.mjs --target gemini` in a local checkout for collision checks. Native install requires checking legacy installs first.

```bash
gemini extensions install https://github.com/WarrenTachan/superagent-gemini
```

Or manual install:

```bash
git clone https://github.com/WarrenTachan/superagent-gemini.git ~/.gemini/extensions/superagent-gemini
```

Verify:

```bash
gemini extensions list
```

> **Note:** Requires Node.js `>= 22` (for built-in `node:sqlite` ledger support).

## Slash Commands

- `/superagent` — Launch collaborative multi-agent mode (Planner → Workers → Verifier)
- `/superagent:boost` — Compress Thai/ZH/JA/KO/VI/ID/EN prompts, logs & code while preserving paths/URLs
- `/superagent:status` — Inspect runtime status, active model policy & configured keys (redacted)
- `/superagent:models` — View GPT + Gemini routing readiness
- `/superagent:budget` — Inspect the 100,000-token atomic ledger
- `/superagent:simulate` — Run offline reliability simulation
- `/superagent:dashboard` — Show telemetry summary

## Multilingual Highlights (`N = 1,000` local runs, Node.js `v22`)

| Language | Pack | Est. Reduction (`heuristic`) | `detect p50` | `boost p50` |
| --- | --- | --- | --- | --- |
| Japanese (`ja`) | `ja.mjs` | **-69.0%** | `0.004 ms` | `0.0194 ms` |
| Indonesian (`id`) | `id.mjs` | **-66.1%** | `0.0046 ms` | `0.0180 ms` |
| Chinese Simp (`zh`) | `zh.mjs` | **-57.7%** | `0.003 ms` | `0.0277 ms` |
| Korean (`ko`) | `ko.mjs` | **-57.6%** | `0.003 ms` | `0.0233 ms` |
| Vietnamese (`vi`) | `vi.mjs` | **-53.7%** | `0.0193 ms` | `0.0199 ms` |
| Thai (`th`) | `th.mjs` | **-50.8%** | `0.004 ms` | `0.0483 ms` |
| English (`en`) | core | **-50.6%** | `0.002 ms` | `0.0349 ms` |

Also detects Arabic (`ar`), Hindi (`hi`), and Russian (`ru`) script tiers automatically. All local token counts are heuristic estimates (`usageSource: "heuristic"`); exact billing always requires the provider's `countTokens` API.

## Included Gemini CLI Components

- `gemini-extension.json` (`v3.1.0`) & `GEMINI.md`
- `plugin/mcp/server.mjs` (18 MCP tools over stdio)
- `hooks/hooks.json` & `policies/superagent.toml`
- `commands/` (7 slash commands), `skills/` (5 skills), `agents/` (4 role definitions)
- `plugin/mcp/lang-packs/{th,zh,ja,ko,vi,id}.mjs` & `plugin/mcp/lang-boost.mjs`
- `integrations/d1/`, `dashboard/`, `budget/`, `reliability/`

## Optional Pairing with Token Manager

If [Token Manager for Gemini & Antigravity](https://github.com/WarrenTachan/token-manager-for-gemini-antigravity) is installed alongside this extension, SuperAgent can delegate compression via its one-way bridge (`SuperAgent → Token Manager`). Token Manager itself remains completely standalone with zero dependency on SuperAgent.

## Source & License

Standalone Gemini CLI build packaged from [WarrenTachan/SuperAgent](https://github.com/WarrenTachan/SuperAgent).
