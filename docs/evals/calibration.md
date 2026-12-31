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

## Label sheet

The owner gets an empty sheet from the sample ids, fills both columns, then
scores it:

```text
node scripts/eval-kappa.mjs --template sample-ids.txt > labels.jsonl
node scripts/eval-kappa.mjs --labels labels.jsonl
```

An unfilled row is refused (`human label must be non-empty`), so a template is
never mistaken for a calibration run.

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

## First run: declared labels

`evals/agentic/labels/2026-12-20-declared.jsonl` is the first calibration run.
Its labels are the case author's declared expectations, written with the
fixtures before the probes ran, not a fresh human review. Ten probes were
graded by the real checks: four acceptable end states (gold and an alternative
correct fix per case) and six rejectable ones (null, caller-only, comparison
tweak, raw-sign check, partial slug fix).

The judge agreed with every declared label: observed agreement 1.0, expected
0.52, kappa 1.0, n 10. The file keeps the label source on every row so a later
reader cannot mistake it for a human panel.

## Limits

- Kappa is closed-set; weighted variants cover ordinal distance, not an
  arbitrary cost matrix.
- A small label set is noisy; report n beside kappa, never kappa alone.
- A judge from the same model family as the responder is a known bias; a
  cross-model judge remains an open control.
- The first run uses declared labels, not independent human labels. It proves
  the grader matches the spec it was built from; it does not prove a human
  would agree. A labeled human panel stays open.
- A calibration run is stored beside the eval result it calibrates; a label
  set without its probes is a score with no subject.
