# Calibration labels

One JSON object per line: `id`, `human`, `judge`, and `source`.

- `source: "declared"` means the label was written with the case fixture as
  the expected verdict, before the probes ran. It is not an independent human
  review.
- `source: "owner"` means the master labeled a sampled episode blind. This is
  the stronger label and the target for the next run.

Score a file with:

```text
node scripts/eval-kappa.mjs --labels evals/agentic/labels/<file>.jsonl
```
