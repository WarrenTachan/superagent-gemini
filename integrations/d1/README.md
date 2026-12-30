# Isolated D1-shaped pilot ledger
This is a NEW isolated test schema, not a replacement or migration of SuperAgent V17 D1. Never create a parallel production budget: that would double the allowed spend. Use only on a fresh test database. No credentials, provider calls, Cloud publishing or connection to Token Rust. The JS contract uses D1 prepare/bind/first and single conditional SQL writes; tests exercise actual local SQLite through a D1-shaped binding, not Cloudflare D1 itself.

Run Node 22.13+:
    node --test integrations/tests/d1-ledger.test.mjs

Trusted server must verify user/run authorization, model, consent, rate and cost limits, payload digest over exact request, conservative input/output/thinking bounds before reserve. Positive claim response only grants a single dispatch; never replay after a timeout, lost response, or process crash. Unknown claims hold funds and block both providers. Only authoritative provider usage can reconcile. An over-bound settlement blocks subsequent work. A frozen ledger does not undo a charge. Single active dispatch per run is intentional. All callers must use the same authoritative DB; no fallback to a second ledger. No public endpoint or client access. Never log raw request payload or keys.

Before production integration, retrieve original Site source and schema, test on a separate staging copy of the actual D1 binding, confirm all existing V17 budget paths use one atomic ledger, preserve approval caps/IDs and existing Secret values, and test timeout/recovery/rollback. Do not apply schema.sql to the actual Site as-is. The standalone prototype cannot satisfy the production deploy gate.

D1 reference: https://developers.cloudflare.com/d1/sql-api/sql-statements/
