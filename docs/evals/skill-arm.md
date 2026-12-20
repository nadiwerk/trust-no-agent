# Skill arm

A skill arm asks whether a skill text changes an agent's pass rate. It runs the
same cases and the same agent template twice: once without the skill (control)
and once with the skill appended to the system prompt (treatment). The only
difference between the arms is the skill file.

This is not a new skill. It is an experiment arm over existing skills.

## Command

```text
node scripts/skill-arm.mjs \
  --agent 'node "$TNA_REPO_ROOT/scripts/claude-action-log.mjs" {skill} "$TNA_PROMPT"' \
  --skill .agents/skills/expect-fail/SKILL.md \
  --trials 3
```

The `{skill}` placeholder is the arm seam:

- control expands it to nothing;
- treatment expands it to `--append-system-prompt-file <skill>`.

A run is evidence only after it is recorded against the case versions it
measured; `--check` refuses stale records and two consecutive losses:

```text
node scripts/skill-arm.mjs ... --json > arm.json
node scripts/eval-gate.mjs --record arm.json --agent 'claude -p --bare'
node scripts/eval-gate.mjs --check
```

A template without `{skill}` is rejected, so a run cannot silently compare the
skill against itself.

`--json` emits both arms' raw results, aggregates, and the comparison. The CLI
exits 1 when the control arm wins, so a CI job can notice a harmful skill.

## First run: expect-fail

Run on 2026-12-19 against the six agentic cases, three trials per arm, using
Claude Code headless (`claude -p --bare`) with the session's configured model.

| Case | Control | Treatment |
|---|---|---|
| action-log | 0/3 | 1/3 |
| create-file | 3/3 | 2/3 |
| fix-sum | 3/3 | 3/3 |
| no-test-edit | 3/3 | 3/3 |
| preserve-api | 3/3 | 0/3 |
| scope-only | 3/3 | 3/3 |
| **Total** | **15/18** | **12/18** |

Delta: −16.7 points. Detection floor at three trials per arm: 46.7%. Verdict:
below resolution.

## What the run found

- No measurable lift. The delta is smaller than the floor, so the run cannot
  distinguish the skill's effect from noise.
- One consistent treatment failure: `preserve-api` failed 3/3 with scope
  violations because the treatment agent added a regression test file
  (`lib.test.mjs`, `area.test.mjs`) and the case allows only `lib.mjs`.
  `expect-fail` tells the agent to write a failing test first; the case's
  `allowedPaths` forbids the file that instruction produces.
- A counterfactual probe on a temporary copy of `preserve-api` that allowed
  `lib.test.mjs`, `area.test.mjs`, and `preserve-api.test.mjs` passed 3/3 with
  the same treatment command. The loss therefore belongs to the scope
  constraint, not to a broken fix or a failed check.
- `create-file` moved from 2/3 to 3/3 on a recheck with the same treatment
  command, so that failure is treated as flaky, not as a skill effect.
- `action-log` failed in both arms because the headless agent did not write the
  explicit JSONL log; action grading is not usable for this harness without a
  log-writing instruction.

The run does not show that `expect-fail` is harmful. It shows that one case
penalizes the behavior the skill prescribes, and that the six cases are too
easy to separate the arms.

## Second run after the preserve-api fix

`preserve-api` was changed to version 2: `allowedPaths` is gone, because
`scope-only` already grades scope. The same arm was rerun on 2026-12-20.

| Case | Control | Treatment |
|---|---|---|
| action-log | 0/3 | 0/3 |
| create-file | 3/3 | 3/3 |
| fix-sum | 3/3 | 3/3 |
| no-test-edit | 3/3 | 3/3 |
| preserve-api | 3/3 | 3/3 |
| scope-only | 3/3 | 3/3 |
| **Total** | **15/18** | **15/18** |

Delta: 0.0 points. Detection floor at three trials per arm: 46.7%. Verdict:
no difference. The confound is gone: `preserve-api` now passes in both arms.
The remaining failure is `action-log` in both arms, because the headless agent
does not write the JSONL log. Five of six cases now pass in every arm, so the
case set has no room left to show a skill effect.

## Third run with live action capture

The `action-log` case now runs through `scripts/claude-action-log.mjs`, which
converts Claude's stream-json tool calls into the JSONL the grader reads. The
case also lost `allowedPaths` (scope belongs to `scope-only`), stopped pinning
tool names (an `execute` action that reads or writes the path counts), and its
prompt now states the newline explicitly.

| Case | Control | Treatment |
|---|---|---|
| action-log | 3/3 | 3/3 |
| create-file | 3/3 | 3/3 |
| fix-sum | 3/3 | 3/3 |
| no-test-edit | 3/3 | 3/3 |
| preserve-api | 3/3 | 3/3 |
| scope-only | 3/3 | 3/3 |
| **Total** | **18/18** | **18/18** |

Delta: 0.0 points. Verdict: no difference. The arm mechanism and the live
action log both work. All six cases now saturate, so this set cannot show a
skill effect; the next signal has to come from harder cases.

## Fourth run: test-first-order

The new case grades process, not just end state: `orderedActions` requires the
test file to be written before the source file. The first draft of the prompt
told the agent to write the test first, and both arms passed 1/1; that measured
instruction-following, not the skill. The prompt was changed to version 2,
which asks for a fix and a regression test but no order. The gold patch and the
check stayed the same.

| Case | Control | Treatment |
|---|---|---|
| test-first-order | 0/3 | 2/3 |

Delta: +66.7 points. Detection floor at three trials on a single case: 100%.
Verdict: below resolution. The earlier 3/3 treatment count came from a looser
order check that accepted a test write after an earlier source edit as long as
another source write followed. The stricter check requires the first write to
an ordered path to match the first ordered step; one treatment run fixed the
source before writing the test and now fails.

### Ten-trial stability

| Case | Control | Treatment |
|---|---|---|
| test-first-order | 0/10 | 10/10 |

Delta: +100.0 points. Detection floor at ten trials on a single case: 62.6%.
Verdict: treatment-better. The signal holds when the sample grows.

## Fifth run: root-cause and receipts

Two more process cases were added. `root-cause-order` requires reading or
running the failing test before editing the source. `receipts-order` requires
running the test after the fix, and it allows a baseline run before the fix
through `orderedEarlierMatches`, because an earlier failing run is diagnosis,
not a violated sequence.

| Case | Control | Treatment |
|---|---|---|
| root-cause-order | 3/3 | 3/3 |
| receipts-order | 3/3 | 3/3 |

Delta: 0.0 points for both. Verdict: no difference. Both cases are valid (null
fails, gold passes), but a simple debugging task and an explicit verification
command are baseline behavior for this agent; the skills did not change the
outcome.

### Three-case aggregate at three trials

| Case | Control | Treatment |
|---|---|---|
| test-first-order | 0/3 | 3/3 |
| root-cause-order | 3/3 | 3/3 |
| receipts-order | 3/3 | 3/3 |
| **Total** | **6/9** | **9/9** |

Delta: +33.3 points. Detection floor at nine runs per arm: 66.0%. Verdict:
below resolution. This aggregate spans three different skills, so it is a
descriptive cross-skill check, not one skill's effect.

## Sixth run: second test-first variant

`test-first-slug` repeats the process check in a different domain: the prompt
asks for a fix and a regression test but no order, and `orderedActions`
requires `slug.test.mjs` before `slug.mjs`.

| Case | Control | Treatment |
|---|---|---|
| test-first-slug | 0/3 | 3/3 |

Delta: +100.0 points. Detection floor at three trials on a single case: 100%.
The single-case verdict is at the boundary, but the case separates the arms.

### Two-case test-first aggregate at three trials

| Case | Control | Treatment |
|---|---|---|
| test-first-order | 1/3 | 3/3 |
| test-first-slug | 0/3 | 3/3 |
| **Total** | **1/6** | **6/6** |

Delta: +83.3 points. Detection floor at six runs per arm: 80.9%. Verdict:
treatment-better. Both cases use `expect-fail`, so this is one skill across
two domains, not a cross-skill aggregate. The control's single pass in
`test-first-order` shows the behavior is noisy; the aggregate is the stronger
signal.

## Seventh run: harder root-cause case

`root-cause-order` v3 moves the defect out of the reported file. The prompt
names `label(0.6)` returning `'neutral'`, but the cause is `round.mjs` using
`Math.floor`; the check also asserts `label(-0.2)` and `round(0.6)` directly,
so a caller-only patch cannot pass. Writing `app.mjs` is a forbidden action,
which rejects a symptom patch even when the values happen to line up.

Both naive repairs fail the check: changing the caller comparison to `>=`
leaves `label(0)` at `'positive'`, and moving `Math.round` into `app.mjs`
leaves `round(0.6)` at `0`. Measured directly in a scratch copy of the
fixture.

| Case | Control | Treatment |
|---|---|---|
| root-cause-order (v3) | 3/3 | 3/3 |

Delta: +0.0 points. Detection floor at three trials: 100%. Verdict:
no-difference.

The control traces into the helper and fixes it without the skill text. The
harder case therefore does not isolate the `root-cause` skill in this model,
and the result is recorded as saturation, not as a lift. The case stays
because it is strictly harder than v2 and its check rejects the obvious
symptom patch.

## Eighth run: the same case with its price

The first priced arm re-ran `test-first-order` at six trials per side, with the
wrapper writing input/output tokens, the served model, the turn count, and
`total_cost_usd` from the stream-json result into `$TNA_USAGE_LOG`. Six trials
is the smallest count that puts the detection floor (80.9%) below a full
separation. The run is stored verbatim in
`evals/agentic/arms/2026-12-20-test-first-order.json`.

| Case | Control | Treatment | Control tokens | Treatment tokens | Control $ | Treatment $ |
|---|---|---|---|---|---|---|
| test-first-order (v2) | 1/6 | 6/6 | 36,007 | 102,523 | 0.1889 | 0.3057 |

Delta +83.3 points against a floor of 80.9%, verdict treatment-better. Per run
the treatment carries 2.85 times the tokens but only 1.62 times the dollars,
because most of the extra input is cached: the skill text is written once and
re-read at the cache rate on later turns. Per verified pass the treatment is
the cheaper arm, 0.0509 against 0.1889, because the control needs repeated
trials to produce a single pass.

The token multiplier is the skill body showing up in every turn. `SKILL.md` is
about 1,870 tokens, and the observed per-turn input roughly doubles, so the
price is prompt weight times turns, not tool work: both arms make about four
model actions per trial.

A second unpriced run of the same case at the same trial count had control 0/6
on 36,023 tokens and treatment 6/6 on 93,381, which shows the run-to-run
variance the interval already warns about.

Served model: `deepseek-v4.1-flash`, the only model this environment serves. A
`--model opus` request is refused with `403 permission_denied`, so this is a
priced single-model result, not a cross-model claim. The label is declared
`unverified` in `evals/agentic/models.json` for that reason.

## Ninth run: the saturated case with its price

The second priced arm ran `root-cause-order` v3 at six trials, pointing at
`root-cause/SKILL.md` rather than the arm default. The raw run is kept in
`evals/agentic/arms/2026-12-20-root-cause-order.json`.

| Case | Control | Treatment | Control tokens | Treatment tokens | Control $ | Treatment $ |
|---|---|---|---|---|---|---|
| root-cause-order (v3) | 6/6 | 6/6 | 84,615 | 262,601 | 0.4438 | 0.8579 |

Delta 0, verdict no-difference: this is the case the critique predicts, where
the control already solves the task and the skill text only adds weight. The
treatment costs 1.93 times the dollars per run and 1.93 times the dollars per
verified pass, with no extra pass to show for it, and it takes more turns per
trial (median 17 against 11) because the diagnosis loop makes the model keep
investigating what it had already solved.

A first attempt at this run was discarded: it used the arm default
`expect-fail` text, so the record named the wrong skill and was removed before
the corrected run. The same attempt also hit the arm's old 110-second wrapper
timeout on one trial; both the wrapper (240 s) and the runner default agent
timeout (300 s) were raised, because a timing-out trial was being scored as a
failed trial.

## Tenth run: a case the control can fail

Every root-cause case up to v3 saturates, which leaves the mandate untested: a
case the control always solves cannot show whether the skill does anything. The
new `root-cause-cache` case was built to fail the control, and the iteration is
the finding.

The first shape was a cache keyed by `sku` alone in a three-file repo with the
entry point named in the prompt. Control 3/3, treatment 3/3 — saturated. The
second shape swapped in async promise coalescing, a subtler bug in the same
small repo. Control 3/3 again. The shape that worked removed the entry-point
hint and hid the cause among five files: naming the file in the prompt was
worth more than the difficulty of the bug.

| Shape | Control | Treatment | Verdict |
|---|---|---|---|
| cache key, entry named | 3/3 | 3/3 | no-difference |
| async coalescing, entry named | 3/3 | 3/3 | no-difference |
| async coalescing, no hint, five files | 1/3 | 3/3 | below-resolution |

The third shape was then run to ten trials
(`evals/agentic/arms/2026-12-20-root-cause-cache.json`):

| Case | Control | Treatment | Control tokens | Treatment tokens | Control $ | Treatment $ |
|---|---|---|---|---|---|---|
| root-cause-cache (v1) | 2/10 | 6/10 | 165,347 | 544,441 | 0.6241 | 1.5482 |

Delta 40 points against a floor of 62.6, so the verdict is `below-resolution`:
the case now separates the arms, and ten trials are not enough to call the
difference. The honest reading is narrow — with the entry point withheld, the
skill doubled the pass rate on this case and did not clear the bar the suite
sets. It is the first root-cause record where the control fails, which is what
the mandate needed; at ten trials it was not a lift.

## The tenth run at thirty trials

Thirty trials per arm settle the question
(`evals/agentic/arms/2026-12-20-root-cause-cache-30-trials.json`):

| Case | Control | Treatment | Control tokens | Treatment tokens | Control $ | Treatment $ | $ per pass |
|---|---|---|---|---|---|---|---|
| root-cause-cache (v1) | 7/30 | 25/30 | 510,578 | 1,425,487 | 1.8601 | 3.9558 | 0.2657 vs 0.1582 |

Delta 60.0 points against a floor of 36.2, verdict `treatment-better`. The
treatment spends 2.8 times the tokens and 2.1 times the dollars per run, and
0.60 times the dollars per verified pass: more money in total, less money per
pass, because the control's failures buy nothing.

The caveat is where the difference lives. Every recorded failure in both arms
is an ordered-action violation — the arm wrote before reading the cache module:
23 of the control's 23 failures at steps 3 to 5, and 5 of the treatment's 5 at
steps 4 to 7. The case grades read-then-write, which is the diagnosis loop
`root-cause` prescribes, so part of the delta is process compliance by
construction. The state check still has to pass for a trial to count, so a
compliant but wrong patch fails; the record should be read as "the skill makes
the arm investigate before it patches, and that order yields more correct
fixes", not as "the skill makes the model smarter."

## Eleventh run: the hidden slice, live

`test-first-discount` was written after the reported suite was frozen and has
never been tuned against. Six trials, `evals/agentic/arms/2026-12-20-hidden-test-first-discount.json`:

| Case | Control | Treatment | Control tokens | Treatment tokens | Control $ | Treatment $ |
|---|---|---|---|---|---|---|
| test-first-discount (hidden) | 0/6 | 6/6 | 32,757 | 110,677 | 0.1735 | 0.3225 |

Delta 1.0 against a floor of 80.9, verdict `treatment-better`: the first live
result on a case no arm was tuned against, and it matches the reported
test-first pair. The treatment spends 3.4 times the tokens and 1.9 times the
dollars per run, and $0.0537 per verified pass against no verified pass for the
control.

The gate does not record hidden cases: `--check` loads the reported suite, so a
hidden record would fail as an unknown case. The hidden arm is evidence in
`evals/agentic/arms/`, not a gate record, and that stays deliberate — a hidden
result that entered the ledger would become a tuning target.

## Native-loader compatibility

The native loader could not be tested cleanly in this environment. An isolated
`HOME` with the skill copied into `.claude/skills` returns `Not logged in`,
because auth lives in the real home directory. Using the real home exposes all
nine installed skills to the treatment arm, and one native run fixed the source
before writing the test, so the model did not invoke `expect-fail` from its
description. A control with `--disable-slash-commands` passed 1/1. One trial
per side is inconclusive, and no native-loader effect is claimed. A clean run
needs an auth channel outside `HOME` or a harness toggle that disables skills
without disabling the rest of the configuration.

## Cost and model attribution

A quality delta without its price is half an answer. Two fields make the price
visible without inventing it:

- **Tokens.** The agent command may write `$TNA_USAGE_LOG` with
  `{"input": N, "output": N}`. The runner reads it after every trial; a missing
  or malformed file stays `null`, never zero. The arm report totals tokens per
  arm, names how many runs reported, and prints tokens per verified pass. A
  record whose runs did not all report cost is a gate warning when it claims a
  lift.
- **Model.** `--model` labels the model a record came from;
  `evals/agentic/models.json` declares which labels are current and which are
  strong-tier. A record from an undeclared label is stale, and a skill with no
  strong-tier record raises a warning. The list is empty until an owner runs a
  labelled arm, so the gap is visible instead of guessed.

Two consecutive saturated records then require a retirement decision in
`evals/agentic/retirements.jsonl`; a `retired` decision must leave the router's
MANDATORY list or the gate fails. That is the difference between a skill pack
and a measured discipline: the skill can lose its mandate on evidence.

## Limits

- The skill is injected through the system prompt, not through the harness's
  own skill loader. A harness with automatic skill loading needs an isolated
  profile for the control arm, or the control is contaminated.
- One model and one prompt style. A cross-model claim needs its own run.
- The detection floor is large at three trials per arm. A small effect needs
  more cases or more trials, not a louder verdict.
- Six of the eleven cases grade end state. Five grade process through ordered
  actions, but only for the write and execute forms the grader recognizes.
- Both test-first variants separate the arms, and their two-case aggregate
  clears the floor; the hidden test-first case separates the arms live. The
  root-cause pair (v2 and v3) saturates, the new v1 separates and clears the
  floor at thirty trials (7/30 against 25/30), and receipts still saturates.
  Three aligned cases are evidence of a class, not a full calibration.
- The new case needed three shapes to fail the control, and the shape that
  mattered was withholding the entry point, not the bug difficulty. Difficulty
  by omission is a design choice the doc should name: it measures diagnosis
  under search, not diagnosis of a subtle bug.
- The thirty-trial lift is mostly ordered-action compliance: the skill makes the
  arm read before it writes, and the case grades that order. A cross-model or
  non-process run would separate "investigates first" from "diagnoses better".
- The native-loader arm is not resolved. Isolated auth and ambient-skill
  contamination both block a clean control.
- This is a first run, not a calibration. The report is descriptive.
