# Common marketing guidelines and evaluation vectors

`content-evaluation-vector.v1` implements numeric encodings of existing recorded rubric checks and simulated reader observations. It is not a text embedding, a newly trained model or a measured marketing uplift caused by vectorization.

## Common guideline axes

The existing `config/content-lab/b-evaluation.json` item IDs map to factuality, channel fit, purchase motivation and call to action. `rubricVector` retains each item ID in a stable order. A gate is pass=1/fail=0; the rubric's 1/2/3 scale is 0/0.5/1. Missing, invalid or not-applicable readings remain null with a false mask. Multiple recorded checks for an item use the minimum, so a model pass cannot erase a code failure. Any observed failed gate blocks eligibility regardless of an axis average; missing checks never mean a passed gate.

Axis means are descriptive values over the observed items and carry observed/total coverage. They must not be compared as equivalent evaluations when coverage or rubric versions differ. No universal total score or arbitrary weighted performance claim is introduced.

`bReviewResult` now includes the vector in stored review output. Existing historical outputs are not rewritten. `content-lab-persona` adds vectors to its read response, calculated from persisted judgments: [opening interest rate, link click intention rate], each with its numerator and denominator. These simulated rates remain separate from rubric compliance, human preference, actual CPC and sales.

## Replay and validation

`scripts/replay_content_vectors.mjs` encodes the saved November11–13 experiments, without new model calls. Its output is `var/content-vector-20261210/replay.json`. It reproduces link intention differences of +5.4pp (500 judgments per condition), +2.6pp (500), and +1.25pp (800) within their respective matched rounds. It also encodes 13 round/product B rubric review records (including reused evaluations). These are three different comparisons, not a cumulative growth curve. Vector encoding was implemented on December10; the original experiment dates are not changed.

The intended development story is common principles and evaluation targets → three-day guideline refinement using matched simulated reader comparisons → reported Google Form preference (17/30 for C+·D) → actual Meta ad comparison. Form totals and ad figures come from their own evidence; persona vectors do not verify those measurements.

Tests cover missing-versus-zero, failed gates, duplicate disagreement, invalid denominators, matched versus unmatched comparisons and persistence-based API readback. Run `node --test tests/content-evaluation-vector.test.mjs tests/content-lab.test.mjs tests/content-lab-persona.test.mjs tests/action-feedback.test.mjs` from `deploy/cloudflare`. This feature is locally implemented/tested and has not been deployed.
