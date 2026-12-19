# Reviewed observation ranking

Implemented locally in `deploy/cloudflare/action-feedback.mjs` and connected to the web chat event, Context, comparison cache and Jev result paths. This change has not been deployed. No production execution/review records have been invented or backfilled.

## Data flow

1. `prepareChatEvent` freezes the current observed state when a seller confirms an application.
2. A later explicit `reviewed` event can attach `feedback_case` only when it binds to that execution, a new snapshot and two complete seven-day order windows (excluding the application day).
3. `overviewFromDb` reads reviewed `cmo_chat_events` for the same store. Missing storage retains the original recommendation and exposes `calculation.feedback_memory.storage=storage_unavailable`.
4. `buildMvpV2` attaches eligible cases to `comparison_context.past_cases` and computed adjustments to `feedback_memory`. Both providers receive identical serialized Context. The changed Context changes the paid comparison cache key.
5. Model scores are preserved. A separate bounded `ranking_scores` orders the existing action pool. Kakao still applies its original raw Jev score ≥2 gate. Existing blocked, needs-data and catalog prerequisite rules remain in force.

## Engineering choices

- State vector: normalized recent order level, symmetric order change, ad spend, observed ad purchase presence, sale status. Missing dimensions are omitted; observed zero is retained.
- Action vector: exact catalog Action ID, represented as one-hot features. No inference between different action meanings.
- Similarity: `1 − RMS distance` across at least three commonly observed normalized state dimensions; threshold 0.7. Same-store, same-action cases only; top five cases.
- Case signal: `(after − before)/(after + before + 1)`. Defined for a zero baseline, signed for negative observations. It is an observational signal, not a conversion probability or causal reward.
- Case weight: similarity × 90-day half-life × evidence reliability (0.5 when concurrent changes are not recorded).
- Adjustment: `0.25 × Σ(weight × signal)/(2 + Σweight)`. The neutral prior shrinks sparse evidence. Magnitude is capped at 0.25 on the 0–3 ranking scale.
- Date, store, execution, review, snapshot and equal-window checks exclude future/unbound/incomplete observations. Duplicate executions count once. Code priority bands and Top3 product selection are not overridden.

These constants are initial design parameters, not calibrated uplift estimates. Validation demonstrates contract behavior and regression safety; it does not measure seller outcome improvement caused by the new ranking feature.

## Validation / operational boundary

Run from `deploy/cloudflare`:

```sh
node --test tests/action-feedback.test.mjs tests/chat-pilot.test.mjs tests/chat-storage.test.mjs tests/mvp-v2.test.mjs tests/mvp-v2-context.test.mjs tests/mvp-v2-compare.test.mjs tests/kakao-decision.test.mjs
```

The new end-to-end test uses explicitly synthetic execution and order data plus a mocked provider, and exercises application → reviewed observation → next Context → provider ranking. It never sends paid model requests or stores fictional cases in production.

Production read-only inspection on 2026-12-10 found `cmo_chat_events` absent from the collector `DB`. Deploying this web path requires installing the existing `chat-pilot.sql` on its intended record database. The owner Kakao pilot uses a separate `PILOT_DB`; its `applied` events alone are not explicit reviewed cases and are not silently treated as such. Connecting owner pilot review records across that service boundary is a separate rollout step. This local implementation must not be described as deployed self-learning.
