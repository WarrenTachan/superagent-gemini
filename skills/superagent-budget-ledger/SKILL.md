---
name: superagent-budget-ledger
description: >-
  Use this skill when initializing, inspecting, reserving, settling, or
  reconciling SuperAgent token budgets in the isolated single-host SQLite/D1
  PilotLedger, or when verifying the 100,000-token fail-closed cap invariant.
---

# SuperAgent Global Budget Ledger Procedure

Manage isolated pilot token budgets using the SuperAgent fail-closed transactional ledger (`integrations/d1/ledger.mjs` and `budget/budget.py`).

## Invariants

- **Approved aggregate cap**: `100,000` tokens shared across all agents/teams in a benchmark run.
- **Immutable cap**: Once initialized, a run's `cap` cannot be changed or reset.
- **Atomic dispatch reservation**: Always call `superagent_ledger_reserve_dispatch` (which uses `PilotLedger.reserveForDispatch`) so reservation and claim happen in a single guarded write.
- **Ambiguous dispatch = freeze**: If a transport error, timeout, or crash occurs after claiming, call `superagent_ledger_mark_unknown`. Never release or auto-retry an uncertain dispatch.
- **Idempotent settlement**: Reconcile only with verified actual provider usage (`superagent_ledger_settle`). Matching totals succeed idempotently; conflicting totals fail closed; exceeding `inputBound` or `outputBound` permanently blocks the run.

## Steps

1. **Inspect existing state** before creating or mutating any run:
   - Call `superagent_ledger_status` with `runId` (or `superagent_get_status`).
2. **Initialize a new isolated pilot run** (only when creating a fresh run):
   - Only initialize a run explicitly prepared by the operator. Use the bound run ID and cap. Never provision, switch, or reset a budget from the agent.
3. **Reserve atomically before dispatch**:
   - Call `superagent_ledger_reserve_dispatch` with unique `requestId`, `provider` (`openai` or `gemini`), verified `model`, `inputBound`, `outputBound`, and canonical `payloadDigest` (64-char hex SHA-256) or non-secret `payloadMetadata`.
4. **Reconcile outcome**:
   - On verified provider usage: call `superagent_ledger_settle` with exact `actualInput` and `actualOutput` (for Gemini, `actualOutput = candidatesTokenCount + thoughtsTokenCount`; cached input is already inside `promptTokenCount`).
   - On timeout / missing usage / transport failure: call `superagent_ledger_mark_unknown` and halt further dispatches until audited reconciliation.

## Verification

Run the local offline test suites (zero API calls):

```sh
node --test tests/plugin-shared.test.mjs
python3 -m unittest discover -s budget -v
```
