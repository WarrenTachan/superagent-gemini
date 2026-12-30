---
name: superagent-provider-routing
description: >-
  Use this skill when auditing GPT and Gemini provider configuration, checking
  the SuperAgent /v1/models catalog, validating SA_POLICY_JSON freshness and
  token bounds, or running pre-dispatch provider selection without making live
  model calls.
---

# SuperAgent GPT + Gemini Pre-Dispatch Routing

Audit provider readiness and perform deterministic pre-dispatch selection using SuperAgent's fail-closed routing rules (`integrations/routing.py` and `integrations/backend/worker.mjs`).

## Core Rules

- **Priority order**: OpenAI (`gpt-*`) is preferred when configured and verified; Google Gemini (`gemini-*`) is the eligible fallback. Claude is optional and not required.
- **State distinction**: Never conflate these four states:
  - `configured`: API key env var is non-empty (NOT proof of valid credentials or network connectivity).
  - `verifiedPolicy`: `SA_POLICY_JSON` entry is fresh (`validUntilMs` in the future and <= 24 hours ahead) with all required flags explicitly `true` (`authorized`, `connectionVerified`, `healthy`, `boundsVerified`, `pricingVerified`, non-empty `reference`, valid `inputBound`, `outputCap`, `contextWindow`, `maxInputBytes <= 200000`, and for Gemini `combinedThinkingOutputBoundVerified: true`).
  - `selectable`: `configured && verifiedPolicy`.
  - `dispatchReady`: `selectable && liveEnabled && ledgerUnblocked && remaining >= inputBound + outputCap`.
- **No replay on uncertain send**: If `possiblySent` is `true`, routing MUST fail closed until reconciliation.
- **Antigravity**: Antigravity is the host runtime, never a sixth interchangeable model API.

## Steps

1. **Check redacted status**: Call `superagent_get_status` to confirm which secrets and live gates are present without exposing any secret values.
2. **Inspect model catalog**: Call `superagent_get_models` (optionally with an offline `policyOverride` for dry-run validation).
3. **Run pre-dispatch selection**: Call `superagent_select_provider` with `preferred` (`auto`, `openai`, or `gemini`), `textBytes`, and `possiblySent: false`.
4. **Diagnose failures**: If denied (`no verified eligible provider`), check:
   - Missing `OPENAI_API_KEY` / `GEMINI_API_KEY`
   - Expired or >24h `validUntilMs`
   - Missing `combinedThinkingOutputBoundVerified: true` for Gemini
   - `textBytes > maxInputBytes` or `inputBound + outputCap > contextWindow`

## Verification

```sh
node --test integrations/tests/backend.test.mjs
python3 -m unittest discover -s integrations/tests -p 'test_providers.py' -v
python3 -m unittest discover -s integrations/tests -p 'test_gemini.py' -v
```
