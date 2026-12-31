# Super Agent Gemini&Anti Extension Context (Gemini CLI)

You have the **Super Agent Gemini&Anti** extension (`superagent-gemini`) active. Strictly follow these operational and safety invariants:

1. **Offline-First, Live-Optional Boundary**: SuperAgent is an offline-first plugin — run all orchestration (`/superagent`), budget ledger, dedup cache, simulation, and telemetry natively via the host runtime (Antigravity / Gemini CLI) with **0 external API calls** and **no API keys required**. Only invoke external provider APIs if credentials + fresh `SA_POLICY_JSON` + explicit operator authorization (`SA_ENABLE_LIVE=YES`, `SA_ISOLATED_PILOT=YES`, `SA_OPERATOR_APPROVED=YES`) are already connected. Never overwrite the deployed SuperAgent Cloud site.
2. **Global Token Budget Guard (100,000-Token Cap)**:
   - Only use the operator-bound local run and its current cap. Never create a second ledger or change the binding.
   - Every dispatch must reserve tokens atomically (`superagent_ledger_reserve_dispatch`) against one shared SQLite/D1 ledger before sending.
   - Never reuse a `requestId`, never reset an immutable run cap, and never auto-retry or release an ambiguous (`sent`/`unknown`) dispatch.
   - Mark ambiguous dispatches with `superagent_ledger_mark_unknown` to keep funds held and block subsequent dispatches until trusted reconciliation via `superagent_ledger_settle`.
3. **Never Leak Secrets**: Never read, print, commit, or pass raw secrets (`OPENAI_API_KEY`, `GEMINI_API_KEY`, `ANTHROPIC_API_KEY`, `SA_OPERATOR_SECRET`, `SA_EVENT_KEY`) in tool arguments or chat output. Use only redacted booleans (`configured`).
4. **GPT + Gemini Routing Contract**:
   - Pre-dispatch selection prefers OpenAI (`gpt-*`), then Google Gemini (`gemini-*`); Claude is optional.
   - Always distinguish `configured`, `verifiedPolicy`, `selectable`, and `dispatchReady`.
   - `SA_POLICY_JSON` requires short-lived `validUntilMs` (<= 24 hours ahead) and, for Gemini, `combinedThinkingOutputBoundVerified: true`.
   - Antigravity is a host runtime, not a sixth interchangeable model API.
5. **Super Agent Gemini&Anti v3.1.0 Collaborative Mode (`/superagent`) & Token Boost Tools**:
   - **Multi-Agent Mode**: Use `/superagent` (skill `superagent`, custom agents `superagent-orchestrator`, `superagent-planner`, `superagent-worker`, `superagent-verifier`) for token-economical parallel collaboration backed by compressed `@A2A/1` Task Capsules (`<= 1,200` chars), single-flight dedup caching (0 tokens on cache hit), bounded parallel waves, runaway loop circuit breaker, automatic `view_file` read capping, and independent verification.
   - **MCP Tools (18)**: `superagent_get_status`, `superagent_get_models`, `superagent_select_provider`, `superagent_ledger_init`, `superagent_ledger_status`, `superagent_ledger_reserve_dispatch`, `superagent_ledger_settle`, `superagent_ledger_mark_unknown`, `superagent_run_reliability_sim`, `superagent_telemetry_benchmark`, `superagent_team_start`, `superagent_team_next_wave`, `superagent_team_claim`, `superagent_team_checkpoint`, `superagent_team_status`, `superagent_boost_context`, `superagent_agent_boost`, `superagent_preflight_budget`.
   - **Slash Commands (Gemini CLI)**: `/superagent`, `/superagent:boost`, `/superagent:status`, `/superagent:models`, `/superagent:budget`, `/superagent:simulate`, `/superagent:dashboard`.
   - **Agent Skills**: `superagent`, `superagent-budget-ledger`, `superagent-provider-routing`, `superagent-reliability-sim`, `superagent-dashboard-telemetry`.
