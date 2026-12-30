# SuperAgent global budget controller (offline integration reference)

Approved benchmark cap: **100,000 tokens shared across both teams**, not per team. No network calls or live Cloud changes are included. Python 3 standard library only. The SQLite file is a real database and transactions use BEGIN IMMEDIATE. This is a single-host reference: use the same database file on durable local storage, not independent per-agent files or a network filesystem. For distributed Cloud workers, implement the same state machine in the existing shared database with serializable transactions or a locked run row and transactional reservations. Test that backend separately. Do not replace existing production storage.

## Run the tests

```sh
python -m unittest -v
```

## Integration contract

1. Authenticate the user and authorize the approved benchmark run. Bind both project IDs and every worker to the same server-owned run ID and immutable cap. Do not let clients create new budgets or supply arbitrary counts. Production initialization, project membership, secrets and audit access belong to the trusted backend.
2. Create the final stateless text-only request with `prepare` using a server-side verified model policy. Count the exact input with the same provider/model/settings. For OpenAI Responses use `/v1/responses/input_tokens` (omit `max_output_tokens` from count). For Claude use `/v1/messages/count_tokens` and require an independently verified conservative input upper bound; the estimate alone is not a hard bound. No live adapter is provided. Disable provider automatic retries, tools, continuations, stateful conversation and background execution in the pilot. Check actual model access and context window before enabling the adapter. The count request itself must follow the approved data/provider policy.
3. Call `reserve_prepared` with trusted count data and the final payload. A unique request ID and payload digest bind the reservation. Use the same cap in both database and generation request. The server must not modify the payload after reservation. Keep credentials in the host secret manager only.
4. Commit `claim` before network dispatch, and only the successful claimer may send the exact payload. No retry after an ambiguous dispatch; retain the reservation. Each new call, including fallback and retry, needs a new reservation. A crash after claim leaves the reservation held; reconciliation requires verified provider evidence. On an ambiguous result call `mark_unknown` to freeze the run, keeping funds reserved. Only release a never-claimed request. No automatic timeout release.
5. Normalize provider usage to non-overlapping total input and output tokens. For OpenAI include all reasoning in output without double-counting; for Claude include applicable cache creation/read input tokens plus uncached input, and output including thinking. If usage is missing or ambiguous, freeze and keep the reservation. Call `settle` with verified actual totals. A breach of either bound freezes the run and records actual usage; it cannot undo a request already billed. `settle` is idempotent only for matching totals. Manual recovery/review is deliberately not implemented.
6. A/B: keep budget checks ON on both arms; only compression differs. Use the same model and output cap for each paired task. Log actual usage and end-to-end latency separately. Start only after production verification and user authorization. No API request is sent by this module.

## Documented output limits (checked 2026-12-28, not proof of account access)

- OpenAI `gpt-4.1-mini`: 32,768 (deprecated); https://developers.openai.com/api/docs/models/gpt-4.1-mini
- OpenAI `gpt-6-luna`: 128,000; https://developers.openai.com/api/docs/models/gpt-6-luna
- Claude `claude-sonnet-5-6` and `claude-opus-5-6`: 128K; https://platform.claude.com/docs/en/build-with-claude/thinking/reference/configuration
- OpenAI output cap and input counting: https://developers.openai.com/api/docs/guides/token-counting
- Claude count estimation caveat: https://platform.claude.com/docs/en/build-with-claude/token-counting

These are model ceilings, not the benchmark allowance. Configure a substantially smaller per-call cap to fit the approved shared budget. Test fixtures use 2,000 output tokens to exercise the controller; that number is not an approved allocation for all 66 benchmark calls. Choose smaller caps based on actual input counts and paired trial requirements. No live model policy is auto-enabled.

## Limitations

Not a deployable Cloud service; no actual Site source/database access, auth middleware, provider credentials, network adapter, request scheduler, or production migration included. Local tests prove reservation accounting within one database under the tested conditions, not a guaranteed upper bound for unverified provider usage or a distributed cloud backend. Production should fail closed until all model-specific accounting and usage reporting are validated. No latency or AI answer quality benchmark is performed here.
