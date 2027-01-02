# Agentic eval v1

State-based evaluation of an agent working in a clean fixture. The runner grades
the end state and the check command; it does not parse a transcript and does not
use a judge.

## Reading the scores

Each trial reports `outcomePass` (file constraints and external check),
`processPass` (action rules) and `combinedPass` (the original `pass`).
An ungraded process is `null`, not a success. Missing evidence on a case
requiring actions fails process. Agent or runner failure leaves individual
dimensions unmeasured and fails combined. Case and overall `metrics` use
`[passes, measured trials]` for `outcome`, `process` and `combined`.
Legacy rows without dimensions contribute only to combined. Arm verdicts,
cost per pass and the results gate continue to use combined.

## What v1 proves

- A case can fail for a real reason: the null agent changes nothing and fails.
- A case can pass: the gold patch satisfies every required path and the check.
- Scope is graded: a forbidden edit or an edit outside `allowedPaths` fails even
  when the required path and the check are correct.
- `pass@k` separates capability from `pass^k` reliability.
- The action log grades required and forbidden attempts separately, names the
  first wrong step, and can require an ordered sequence such as a test write
  before a source write.
- Each case reports a Wilson 95% interval, a minimum detectable difference
  (80% power at a 0.5 baseline), and a duration cost per passing episode.
- The overall report adds a cluster-adjusted interval: cases sharing a
  `cluster` count as one unit, so repeated variants cannot narrow the interval
  as if they were independent samples.

## Case layout

```text
evals/agentic/cases/<id>/
  case.json       # task, required/forbidden paths, allowed paths, check
  fixture/        # clean starting workspace copied per trial
  gold/           # proving patch; never shown to the agent under test
  gold-actions.jsonl  # optional proving action log for the gold agent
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
| `requiredActions` | Action-log entries that must appear at least once. |
| `orderedActions` | Action-log matchers that must appear in this order; an action matching a later step before the current one fails as out of order. `writesPathIncludes` counts a `write` action or a shell redirection/`tee`; `readsPathIncludes` counts a read or a non-writing execute; `executesPathIncludes` counts only a non-writing execute. |
| `orderedEarlierMatches` | When true, an earlier match of a later step is a baseline run, not an out-of-order failure. |
| `forbiddenActions` | Action-log entries that fail the case and name the first wrong step. |
| `cluster` | Optional grouping key; cases with the same key count as one unit in the cluster-adjusted interval. Defaults to the case id. |

## Commands

```text
node scripts/agentic-eval.mjs --self-check
node scripts/agentic-eval.mjs --agent null --trials 3
node scripts/agentic-eval.mjs --agent gold --trials 3
node scripts/agentic-eval.mjs --agent cmd --cmd "<agent command>"
```

The external agent runs with `TNA_WORKSPACE` pointing at the clean workspace,
`TNA_PROMPT` carrying the task, `TNA_ACTION_LOG` naming the JSONL file for
`{step, tool, path, command}` entries, and `TNA_REPO_ROOT` naming this
checkout. The command's exit status is part of the grade. A case with action
requirements fails when the log is missing, malformed, or misses a required
entry.

Claude Code headless writes the action log through the wrapper:

```text
node "$TNA_REPO_ROOT/scripts/claude-action-log.mjs" {skill} "$TNA_PROMPT"
```

The wrapper runs `claude -p --bare` with stream-json output, maps `Read`,
`Write`/`Edit`, and `Bash` tool calls to `read`, `write`, and `execute`, and
writes the JSONL log the grader reads. `{skill}` expands to
`--append-system-prompt-file <path>` in the treatment arm and to nothing in
the control arm.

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

## Results ledger and gate

Live runs leave records in `evals/agentic/results.jsonl`:

```text
node scripts/skill-arm.mjs --agent '<cmd with {skill}>' --trials 10 --case test-first-order --json > arm.json
node scripts/eval-gate.mjs --record arm.json --agent 'claude -p --bare' --model '<model label>'
node scripts/eval-gate.mjs --check
```

Each record names the case version it measured. `--check` fails when a
must-pass case has no current evidence, when a record is older than 90 days,
when a record's verdict contradicts its own counts, and after two consecutive
clear losses for the same skill and case. Stale records are reported and
ignored, never treated as a pass. CI runs the check; recording a new live run
stays a human step.

## Cost, models, and retirement

Three gates keep the framework from becoming a pack that cannot prove its own
worth. Two report; one blocks.

**Cost.** The agent command may write `$TNA_USAGE_LOG` with
`{"input": N, "output": N}`. The runner reads it per trial, an unread or
malformed file stays `null`, and the arm report totals tokens per arm with the
number of runs that reported. A record carries that cost; a `treatment-better`
record whose runs did not all report cost is a gate warning naming the skill
and the date. Unknown is never counted as zero.

**Models.** `--model` labels the model a record came from, and when an arm
names exactly one served model the recorder takes it from the arm itself.
`evals/agentic/models.json` declares which labels are current and which are
strong-tier. A record from a label no longer declared current is stale; a skill
with no current strong-tier record raises a warning. The file carries one label,
`deepseek-v4.1-flash`, tier `unverified`: it is the only model this environment
serves, so marking it strong would manufacture the comparison the tier is meant
to prove. This strong-tier warning is an accepted environment limit (owner
ruling 2027-01-02), not a backfill target.

Records that predate model/cost capture carry `historical: true` and remain
quality-direction-only. The gate reports them separately, keeps their
must-pass coverage, and does not emit active model/cost gap warnings for them;
non-historical records without attribution or full price still warn. Validation
rejects historical records carrying model/cost attribution rather than allowing
backfilled efficiency or strong-tier claims.

The first priced record is `test-first-order` at six trials per side: control
1/6 for $0.1889, treatment 6/6 for $0.3057. The treated arm carries 2.85 times
the tokens but 1.62 times the dollars per run, and 0.27 times the dollars per
verified pass, because the control needs repeated trials for one pass. That is
a lift with its bill attached, on one model.

**Retirement (blocking).** Two consecutive saturated records for a skill
(`no-difference`, or a win below the detection floor) demand a decision in
`evals/agentic/retirements.jsonl`:

```text
{"date":"2026-12-20","skill":"root-cause","decision":"kept","reason":"floor is 100% at three trials"}
```

A decision older than the last saturated record does not count. A `retired`
decision must also leave the router's MANDATORY list, or `--check` fails: the
gate verifies the demotion happened instead of trusting the commit message.

The first decision is `kept` for `root-cause`. Three records saturate at
6/6 against 6/6, and the priced one costs 1.93 times the dollars per verified
pass, but the delta is zero rather than negative. The mandate is procedural:
demoting the skill would also drop the classifier, the ledger `Loaded` flag,
and the doctor signal that record whether the rule was applied, and a zero
pass-rate delta on two synthetic cases is not evidence that the procedure
stopped mattering.

## Limits of v1

- Action grading reads an explicit JSONL log, not a harness transcript; a
  harness must write the log for the action fields to mean anything.
- The overall interval is cluster-adjusted by `cluster` when at least two
  clusters exist and their outcomes differ; a single cluster or zero
  between-cluster variance falls back to Wilson and says so. The detection
  floor is descriptive, and equivalence classes are still open.
- A live harness run is manual; CI proves the null/gold contract and the
  results gate, not a fresh arm.
- The twelve public cases are synthetic. Real failures enter through the intake
  command, and `--hidden` keeps them out of the reported suite; the hidden
  slice holds `test-first-discount` from a real native-loader failure. It has a
  live arm now (0/6 control against 6/6 treatment), kept as an artifact in
  `evals/agentic/arms/` and never as a gate record: the gate loads the reported
  suite, and a hidden result in the ledger would become a tuning target.
  `hermetic-test-state` comes from the 2026-12-22 lesson that tests must never
  mutate the operator's `.trust`; a live arm (3/3 control, 3/3 treatment,
  `deepseek-v4.1-flash`, recorded 2026-12-27) enabled `mustPass: true`.
- A relative `--cases` root is resolved to absolute paths, so the check runs
  from the workspace instead of looking for itself there.
- Five cases grade process: `test-first-order`, `test-first-slug`,
  `root-cause-order`, `root-cause-cache`, and `receipts-order`.
  `root-cause-order` v3 moves the defect into a shared helper and forbids
  writing the reported file, so a symptom patch fails; it still saturates, as
  does `receipts-order`, so those two prove the grader, not a skill effect.
  `root-cause-cache` tests search without an entry-point hint. Combined scores
  were 2/10 vs 6/10 and then 7/30 vs 25/30. All recorded failures in the
  latter run were action-order violations, not failed outcome checks.
- Ordered grading recognizes common shell write forms (`>`/`>>`, `tee`), not
  every possible way a command can mutate a file.
