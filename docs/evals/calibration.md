# Grader calibration

A judge that nobody calibrates is an opinion with a score. The first calibration
contract is Cohen's kappa over closed-set labels: one human label and one judge
label per case.

## Labels

One JSON object per line:

```json
{"id":"case-1","human":"pass","judge":"pass"}
{"id":"case-2","human":"fail","judge":"pass"}
```

Ids must be unique; both labels must be non-empty; a label outside the declared
class set is rejected. `kappa` is reported as `null`, never guessed, when the
expected agreement is 1 and the coefficient is undefined.

## Command

```text
node scripts/eval-kappa.mjs --labels labels.jsonl
node scripts/eval-kappa.mjs --labels labels.jsonl --weighted linear
node scripts/eval-kappa.mjs --labels labels.jsonl --weighted quadratic --json
```

The report carries n, classes, observed agreement, expected agreement, kappa,
and the confusion matrix. Weighted kappa treats the class set as ordered and
charges linear or quadratic distance for a near miss. Calibration is still a
human task: this command computes agreement, it does not create labels.

## Limits

- Kappa is closed-set; weighted variants cover ordinal distance, not an
  arbitrary cost matrix.
- A small label set is noisy; report n beside kappa, never kappa alone.
- A judge from the same model family as the responder is a known bias; a
  cross-model judge remains an open control.
- This is the calibration contract, not a calibration run. A run needs human
  labels and is stored beside the eval result it calibrates.
