---
name: root-cause
description: "Debugging — find the root cause before proposing any fix. Use when the user reports a bug, error, or failure: broken, error 500, sometimes fails, gagal deploy, kenapa gagal, why is this happening."
---

# Root Cause

## Iron Law

```
NO FIX WITHOUT A KNOWN CAUSE.
```

For every unexpected failure (red test, build error, wrong value, crash,
hang or intermittent behavior), investigate before proposing a fix. No
exception for urgency, obvious symptoms, tiny changes or previous attempts.
Name the mechanism in one sentence, not just a file or line.

## The loop

### Phase 1 — Capture the failure exactly as it is

Read the entire error. Before edits, reproduce twice and record the command,
input, output and environment. If it won't reproduce, build a reproduction
first. Save this failing state as the verification target.

### Phase 2 — Narrow the search space before forming theories

Read the relevant implementation before writing. Compare the last working
state (code, dependencies, config, environment). Instrument each component
boundary once: trace the input and output until the first divergence.
Contrast with a passing neighbor; account for small differences too.

### Phase 3 — One hypothesis, one test, one variable

Write “X happens because Y does Z to this input.” Use the smallest
discriminating probe, changing one variable only. Reject probes that pass
for the wrong reason. If disproved, derive the next hypothesis from the
result; never stack guesses. Return to phase 1 for a new symptom.

### Phase 4 — Fix once, at the mechanism

Use `expect-fail` to reproduce with a failing regression test first.
Correct the cause, not the caller's symptom. No unrelated cleanup.
Rerun the failing test, the rest of the suite and the exact original case
from phase 1. Close with `receipts` and record the lesson.

### Phase 5 — Three failed fixes means the map is wrong, not the driving

Count failed attempts. On the third, stop. Check whether local fixes break
other components or move the failure. Present the common assumption, the
evidence and a redesign that removes the class to the user. Do not attempt
fix #4 within the same assumptions.

## Improvement work

A broad improvement pass routes through `roast-my-code` (read-only audit) and
`make-it-so` (approved apply), not a new skill. When an improvement hunt turns
up a bug or a performance/cost anomaly, root-cause owns the mechanism before
any fix: a suspected hotspot is a hypothesis until reproduced and measured, and
an improvement claim needs a measured baseline → after (`receipts`).

## Stop-phrases — hearing these means return to step 1

“Quick fix first”, “just try X”, “probably X”, “several changes before
testing” or “one more fix” signal a reset, never permission to guess.
When pressure or repeated failures tempt a shortcut, consult
[diagnosis examples](diagnosis-examples.md) for the detailed probes and
rationalization table. The loop above always applies.
