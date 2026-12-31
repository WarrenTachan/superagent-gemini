## One local budget for both hosts

Use the two patched builds together under one OS user on one machine. Gemini CLI uses `superagent-gemini`. Antigravity retains `superagent` and the title **Super Agent Gemini&Anti**. Command names, tool names and resource URIs stay stable. Keep only one Gemini edition active. The v2 Gemini manifest and explicit v2 `--target both` remain for older installations only. Native installers bypass local link checks.

### Upgrade

1. Stop both clients. Back up settings, the old install and a consistent SQLite snapshot including outstanding WAL data. Preserve keys in the host secret store. Check the old `SA_LEDGER_PATH`, named ledgers under `SUPERAGENT_DATA_DIR`, Antigravity plugin data and `~/.gemini/superagent-data/pilot-ledger.sqlite`. Compare run IDs, request IDs, spent, held, sent and unknown states. If two files contain history for the same budget, **stop and reconcile first**. Do not combine caps, discard requests or copy a live database.
2. Retire the old Gemini registration outside the extensions folder after backup. Preserve its settings and explicitly reconfigure them under the new CLI ID. Update any server-qualified policy references. Never load the old and new CLI skills/hooks together. Keep the Antigravity ID and plugin data. Use the local installer for the intended host in each patched checkout.
3. From either checkout run this once with the absolute path to the authoritative existing local pilot database and its actual approved run ID.

```sh
node plugin/scripts/bind-budget.mjs --bind "/absolute/path/to/existing.sqlite" EXISTING_RUN_ID
```

Binding inspects the existing database read-only and exclusively creates `~/.gemini/superagent-data/shared-run.json`. The file identifies one path, file identity, run and cap. Both processes read it for each budget operation. Any supplied `SA_APPROVED_RUN`, absolute `SA_LEDGER_PATH` and legacy `ledgerName` must agree. Per-host directories never select another budget. A missing, replaced or mismatched database stops operations. Known legacy defaults containing the same run in a different file also block access. Inventory any nonstandard paths separately. No automatic rebind, copy, cap increase or migration. Never use a production DB. Keep unused HTTP servers disabled. See [coordination](coordination.md) for the ChatGPT gateway. Anonymous HTTP cannot access the binding.

4. Check `superagent_get_status` in both hosts against the snapshot before resuming. Existing teams use `superagent_team_status`. A new team may join an existing run once without resetting its balance. Settle ambiguous requests only with verified actuals. A stale setup lock requires manual review with both clients stopped.

### New installations only

For a separately authorized first run on an unbound profile only, the operator may use `node plugin/scripts/bind-budget.mjs --prepare ABSOLUTE_UNUSED_FILE RUN_ID CAP` with a new file, existing parent directory and an approved integer from 1 to 100000. This reserves a one-time initialization, consumed by the first successful ledger init or team start. Never use it for upgrades. Do not use separate profiles for one budget. No distributed or cross-machine guarantee.

### Rollback

Stop both clients, snapshot the current ledger and settings, revert the code and restore the old registration. Keep the latest database, including all new settlements and outstanding holds. Point the previous active client at that same file and run. Disable any other writer until balances and guards are verified. Do not restore stale quota from a pre-upgrade backup.
