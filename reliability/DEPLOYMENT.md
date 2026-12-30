# Production integration gate — NOT DEPLOYED

The existing SuperAgent Cloud source/DB and deployment API are not exposed to
this session; no source/production data was overwritten. The original local
main and Rust experiment branches remain unchanged. This is a candidate patch,
not an export of the deployed Cloud service. Do not replace the live site with
the demo. Do not send API keys in chat. The approved real benchmark cap is 100,000
tokens total; the fixture's SQLite ledger is independent and simulated.

Before deployment, retrieve the existing Site source and export its DB/config
via the authorized owner workflow. Back up and verify restore; retain existing
App/plugin IDs, access permissions, project IDs and schemas. Implement server-
owned provider capability/consent allowlists, verified output limits and input
bounds, and per-provider quota and rate limits. Never use Antigravity as a
provider without a supported authorized adapter; the six mock labels are not
proof of API connectivity. API status currently reports OpenAI/Claude unconfigured.
Use one distributed transactional budget and persistent request/checkpoint/outbox
state; commit checkpoint and settlement consistently (the mock harness stores them
separately and denies restart of any dispatched run). Persist leases, idempotency,
provider outcome and verified reconciliation across restart. Never auto-release
ambiguous dispatch; do not automatically retry or fail over an uncertain charge.
Only route known-unsent/definitively reconciled work, with fresh reservations.
Test real transient failure, 429 retry-after, jittered exponential backoff, network
partitions, capability incompatibility, cancellation, crash and multi-worker
contention. Actual health detection, shared rate limiter, provider adapters and
production failover are not implemented by the offline fixture. Keep live model
calls disabled until checks pass and approved budget is enforceable.
Use authenticated, bounded SSE with persistent sequence/outbox, no secrets,
coalesced snapshots, and reconnect; preserve terminal/audit events. UI must label
stale/unverified and simulated usage. Measure p50/p95/p99 queue, network and
provider latency independently; no claim of real speed improvement from mock ticks.
Deploy a canary behind a feature flag; verify readback, metrics, backup restore
and rollback before promoting; no live API calls required for initial validation.
