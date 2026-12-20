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

## Fourth run: test-first-order pilot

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
source before writing the test and now fails. The pilot still separates the
arms, but three runs per arm cannot resolve a general lift.

## Limits

- The skill is injected through the system prompt, not through the harness's
  own skill loader. A harness with automatic skill loading needs an isolated
  profile for the control arm, or the control is contaminated.
- One model and one prompt style. A cross-model claim needs its own run.
- The detection floor is large at three trials per arm. A small effect needs
  more cases or more trials, not a louder verdict.
- Six cases grade end state. `test-first-order` grades process through ordered
  actions, but only for the write forms the grader recognizes.
- A single discriminating case is a pilot, not a calibration. The floor is
  computed over all runs in an arm; one case at three trials cannot resolve a
  small effect.
- This is a first run, not a calibration. The report is descriptive.
