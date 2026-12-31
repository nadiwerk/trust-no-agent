---
name: expect-fail
description: "Test-driven development — write the failing expectation first, then make it pass. Use when the user asks to write tests, verify behavior, or prove something is correct."
---

# Expect Fail

Before writing anything, read project `CONTEXT.md` if present. Use its
domain vocabulary for tests; relevant ADRs outrank defaults.

## Iron Law

```
NO PRODUCTION CODE WITHOUT A FAILING TEST FIRST.
```

Test the public behavior first. Run it and observe the expected failure
for the right reason. Then make it pass. A test added after implementation
cannot retrospectively establish the red step.

### The upstream cousin (class `loop` specs)

```
NO FORK-IT WITHOUT A FAILING ACCEPTANCE TEST PER REQUIREMENT.
```

Before `slice-it`, map every requirement to a falsifiable acceptance
criterion at spec export (`breakpoint` → `spec-export.md` §Acceptance
Criteria). No decomposition until each has a failing acceptance test.

## What a good test is

Assert what users observe, not how internals work. It should survive a
behavior-preserving rewrite and fail when the behavior breaks.
Use [tests.md](tests.md) for examples and [mocking.md](mocking.md) before
choosing test doubles.

## Seams — where tests attach

A seam is an observable public boundary. **Agree the seams before any test
exists.** List the critical paths and difficult logic, get user confirmation,
then test only those approved seams. Avoid private methods, internal mocks
and back-door checks such as direct database reads instead of public results.

## The impractical-test valve

The sole documented exception is **no correct seam exists**: every available
boundary fails to exercise the actual bug at its call site. In this case,
that itself is the finding, not permission to claim coverage.

1. **State the missing-seam finding** and the needed chain or callers.
2. **Record a `Ruling:`** — `no correct seam for <behavior>; regression
   test deferred — architecture work needed; cost if wrong: the bug class
   stays untestable`.
3. **Route the finding forward** to `roast-my-code` or the next spec.

Slowness, simplicity or manual checks never qualify. Load
[test traps](test-traps.md) for the full valve and counterexamples if in doubt.

## Shapes that rot — the anti-patterns

- **Implementation-coupled**: a refactor alone must not break the test.
- **Tautological**: never recompute expectations using the tested algorithm.
- **Certifying the bug**: use independent literals, worked examples or user
  intent, never copied observations. Report contradictions before the run.
- **Horizontal slicing**: don't prewrite all tests; learn from each vertical slice.

## Test-quality lens

When improving tests (audit via `roast-my-code`, apply via `make-it-so`), treat
test protection as measurable:

- **Protect bug-catching tests.** Any test that caught a real bug is protected
  by default; classify remaining tests keep, trim, or delete.
- **Plant 10–20 realistic bugs.** Plant 10-20 realistic bugs in a scratch copy
  (inverted condition, off-by-one, dropped await, wrong column, missing
  validation), run the suite, and record which test caught each. Do not commit
  planted changes; report missed bugs and propose tests for the gaps.
- **Caught count never drops.** Suite time, flake rate, and planted bugs caught
  are reported before → after; never lower the caught count to buy speed.
- **Flake root cause.** Fix flake at the root cause — shared state, real
  clocks, order dependence, network access, fixed ports; retries and sleeps
  hide it.
- **Break-code check and sign-off.** Before deleting a test, break the behavior
  locally and confirm another test fails; deleting tests or test
  infrastructure requires explicit user sign-off. In audit mode report the
  classification instead of deleting.

**Behavior-preserving refactor clarification.** Bug fixes and behavior changes
stay fail-first. A behavior-preserving refactor uses the existing suite or a
characterization test written first; `fail-first proven — n/a` is valid only
when behavior truly does not change.

## Rules of the cycle

- **Fail before pass.** If green immediately, check for existing behavior or
  a vacuous test. Demonstrate red before claiming new behavior.
- **One slice per cycle.** One public behavior, one failing expectation,
  minimum implementation, rerun green. No speculative additions.
- **Refactoring is not part of the cycle.** Defer it to `roast-my-code`.

For examples of shortcuts and their corrections, read [test-traps.md](test-traps.md).

## Rationalization table

| Excuse | Reality |
|---|---|
| "No correct seam exists, so no test" | Record the missing seam, cost and review action. Never skip silently. |
