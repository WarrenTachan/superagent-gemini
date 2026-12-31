# Super Agent Gemini&Anti · single-run coordination

This is a patch candidate. Before cutover, stop all writers, preserve a consistent SQLite backup including the WAL and an independent D1 snapshot. Do not publish a partial rollout. Never add two balances together.

## One authority

* Use the existing operator-approved SQLite run under **one OS account, one trusted machine**. Follow [shared-budget.md](shared-budget.md) to bind the existing file once. No automatic migration or new quota. Stop for reconciliation if there are several copies, outstanding legacy sends, unaccounted prior D1 charges or a lower approved ceiling on any side. Do not start with an empty file to bypass a lower cap.
* Stop independent D1 dispatches before enabling this route. D1 may retain historical data. The GitHub backend reads legacy state when unconfigured but cannot send through that fallback. There is no bidirectional replication or production Site mutation in this patch. A separate Site which still sends directly through D1 is outside the guarantee.
* Run Gemini CLI via the standalone Gemini manifest (superagent-gemini) and Antigravity via the v2 plugin (superagent). From the patched SuperAgent main repository, use the HTTP MCP (superagent-chatgpt) as the ChatGPT relay under the **same profile**. Do not link that copy into either extension folder. Keep the bearer credential in host secrets. Never pass secrets in conversation or tool arguments.
* The optional HTTP defaults are loopback 8780 for ChatGPT, 8781 for Gemini and 8782 for Antigravity. Use stdio for the two local hosts. Keep the HTTP gateway private. Configure SA_MCP_TOKEN with at least 32 random characters. Anonymous or weak-token sessions cannot use this ledger. Only expose the gateway to an authenticated server-side relay over HTTPS. Never expose the raw local port directly to the internet.
* The main repo's integrations/backend/worker.mjs uses SA_COORDINATOR_URL (an HTTPS endpoint ending in /mcp), SA_COORDINATOR_TOKEN (same as the MCP server credential), SA_OPERATOR_SECRET (a separate server-only secret), SA_APPROVED_RUN and existing policy gates. Its authenticated POST /v1/team accepts {name, arguments} for team_start, team_next_wave, team_claim, team_checkpoint or team_status. Bind the signed-in project owner to the run on the server. Never choose that binding from model input. Wire the existing Site's owner-checked handlers to this relay before taking the Site live. The /v1/generate route reserves first and does not retry a failed reservation or dispatch. A task claim accounts for its own slice. Do not bill a single operation again through a separate dispatch path.
* The 100000 hard stop is an admission ceiling for declared upper bounds, including output. If a provider reports more than a verified bound, preserve its real charge and freeze. Usage outside this integration, including native subscription quotas, cannot be capped by this ledger.

## Scheduling and ownership

Declare exact project-relative writePaths for every task. The scheduler compares normalized paths, case, directory boundaries and ambiguous patterns conservatively. Scope is the legacy fallback. Relative paths refer to the same logical workspace. Disallow aliased roots, hard links and symlink shortcuts in the workspace. Locks apply to cooperating clients, not applications editing the files independently. Wait for a successful claim before editing. Nothing expires automatically after crashes.

Use projectId, dataVersion, sourceCommit, dependencyFacts and the full brief. Omitted provenance disables cache reuse. Existing cache rows are preserved and ignored by the new namespace. Actual dependency summaries, facts and changed paths participate in cache lookup.

Keep the private claimToken returned by team_claim. Submit the matching workerId and claimToken on each checkpoint. Send both actual counts for completed or failed, and use ambiguous if unverified. For a handoff, the current owner supplies outcome=handoff, toHost (chatgpt, gemini or antigravity), toWorkerId and a brief summary. Forward the new receipt privately. The old receipt is revoked immediately. Locks and holds stay in place. Never include receipts in summaries, caches, or diagnostic logs.

For an already active legacy job without a receipt, first verify the original worker, stop stale clients, and audit the reservation. The trusted operator can run node plugin/scripts/adopt-legacy.mjs RUN TASK EXISTING_WORKER HOST once in a private console and deliver the resulting receipt to the verified worker. This does not change usage or clear a freeze. Do not use it to replay work. A lost receipt for a new job requires manual review.

## Rollback

Stop all writers and take a new consistent snapshot. Revert the complete code set, keep the latest database and all outstanding holds, and run only one writer until reconciliation. Never revert balances by restoring a stale snapshot. New tables are additive. No DROP, DELETE of legacy usage, automatic resets, or cap increases are required.
