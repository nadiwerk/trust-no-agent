# Agentic eval v1

State-based evaluation of an agent working in a clean fixture. The runner grades
the end state and the check command; it does not parse a transcript and does not
use a judge.

## What v1 proves

- A case can fail for a real reason: the null agent changes nothing and fails.
- A case can pass: the gold patch satisfies every required path and the check.
- Scope is graded: a forbidden edit or an edit outside `allowedPaths` fails even
  when the required path and the check are correct.
- `pass@k` separates capability from `pass^k` reliability.

## Case layout

```text
evals/agentic/cases/<id>/
  case.json       # task, required/forbidden paths, allowed paths, check
  fixture/        # clean starting workspace copied per trial
  gold/           # proving patch; never shown to the agent under test
  check.mjs       # runs from the workspace; exit 0 means the behavior is right
```

`case.json` fields:

| Field | Meaning |
|---|---|
| `id` | Stable case name. |
| `version` | Dataset version; bump when the case changes meaning. |
| `split` | `dev` or `test`; test cases are never tuned against. |
| `mustPass` | Gate tag for a later CI policy. |
| `stepBudget` | Advisory budget for the agent under test. |
| `prompt` | The task text. |
| `requiredPaths` | Files that must exist and differ from the fixture. |
| `forbiddenPaths` | Files that must stay byte-identical. |
| `allowedPaths` | If present, every changed path must be in this list. |
| `check` | Node arguments for the external check, relative to the case directory. |

## Commands

```text
node scripts/agentic-eval.mjs --self-check
node scripts/agentic-eval.mjs --agent null --trials 3
node scripts/agentic-eval.mjs --agent gold --trials 3
node scripts/agentic-eval.mjs --agent cmd --cmd "<agent command>"
```

The external agent runs with `TNA_WORKSPACE` pointing at the clean workspace and
`TNA_PROMPT` carrying the task. The command's exit status is part of the grade.

## Failure intake

A production failure becomes a red case before it becomes a memory:

```text
node scripts/eval-intake.mjs --report failure.json --dry-run
node scripts/eval-intake.mjs --report failure.json
```

The report carries `id`, `prompt`, `source`, `expected`, `actual`, and the
path fields. The skeleton lands under `evals/agentic/cases/<id>/` with an
empty fixture, an empty gold directory, and a check that fails on purpose.
Fill the fixture, the gold patch, and the check; then run `--self-check`. A
case that never turns green stays a visible failure, not a closed ticket.

Paths are rejected when absolute or when they traverse outside the case. The
`NOTES.md` is for the failure record; review it for PII before committing.

## Limits of v1

- No transcript grading, no required/forbidden action log, and no equivalence
  classes yet.
- No confidence interval, detection-floor report, or cost-per-pass episode.
- A live harness run is manual; CI proves the null/gold contract only.
- The five cases are synthetic. Real failures become cases in a later slice.
