# Evidence claims — what the records prove and what they do not

The results gate classifies every current record mechanically
(`node scripts/eval-gate.mjs --check` prints the EVIDENCE line;
`--json` carries `evidence.liftClaims`). This doc applies that
classification to the claims the repo may make.

## Claim classes

| Class | Records | What it may support | What it may NOT support |
|---|---|---|---|
| Labeled + fully priced | 6 (3 expect-fail, 3 root-cause; model deepseek-v4.1-flash, tier unverified) | Quality direction on this model, descriptive token/cost totals | Universal quality claims, strong-model claims, per-adopter savings |
| Historical unattributed (`historical: true`) | 6 (claude -p --bare predating model capture) | Quality direction only (pass counts were measured; must-pass coverage preserved) | Attribution, efficiency or cost claims — the model and price were never captured and cannot be backfilled |
| Historical lifts without price | 2 (subset of historical; verdict treatment-better) | Quality direction only | Any efficiency or cost claim |

Rule: a `treatment-better` verdict supports an **efficiency** claim only
when the record is both model-labeled and fully priced
(`efficiencyClaim: true` in the JSON output). A lift without price is a
quality observation, never a savings number. Current `eval-gate --check`
output is the source of truth: it prints 6 labeled, 6 fully priced, 6
historical records, and 2 historical lift claims; those two are the historical
`expect-fail` records above, are not active cost-gap warnings, and are not
backfilled.

## Unmeasured (measured: nothing — do not claim)

- Strong-tier behavior: models.json declares no strong-tier model; no
  record runs on one.
- Second model: every labeled record runs on the same model.
- Live effect of the 2026-12-20 skill compaction: no post-compaction arm
  has been run.
- Universal phrasing coverage: routing tests cover the tested bilingual
  phrasings only.

When one of these becomes measured, move it into the table above with the
record that proves it; never delete the unmeasured entry silently.
