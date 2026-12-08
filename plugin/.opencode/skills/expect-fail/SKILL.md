---
name: expect-fail
description: "Test-driven development — write the failing expectation first, then make it pass. Use when the user asks to write tests, verify behavior, or prove something is correct."
---

# Expect Fail

```js
expect(feature).toFail(); // write this first. then make it a lie.
```

A test written after the code can only ever confirm what the code already
does — including its bugs. A test written before the code is a witness that
wasn't in the room when the crime happened: it has no bias toward the
implementation, so when it finally goes green, green means something. This
skill is the discipline of writing the witness statement first.

The cycle is three moves: expect the failure, watch it fail for the right
reason, make it pass. What separates lasting tests from theater is knowing
what a good test is, where tests attach, which shapes rot, and which rules
govern the cycle — applying all four every time, not reading them after.

Before writing anything, look for `CONTEXT.md` in the project — if it is
there, borrow its vocabulary: your test names should sound like the domain
the team already speaks, and any ADR covering the area you touch outranks
your defaults.

## Iron Law

```
NO PRODUCTION CODE WITHOUT A FAILING TEST FIRST.
```

The law is the sequence, not the test. A test written second is not a slow
version of the same artifact — it is a different artifact with a different
evidential value, and no amount of care after the fact upgrades it.

### The upstream cousin (class `loop` specs)

```
NO FORK-IT WITHOUT A FAILING ACCEPTANCE TEST PER REQUIREMENT.
```

For class `loop` work, every requirement in the spec must map to an
acceptance criterion (written at spec export — the breakpoint depth file
`spec-export.md` — enforced at `slice-it`) that can be expressed as a test
able to FAIL — before tickets are sliced. This is the same fail-first
discipline moved one stage upstream: a requirement that cannot be stated as
a failing acceptance test per requirement is a requirement the
implementation will guess at. See `spec-export.md` §Acceptance Criteria for
the format.

## What a good test is

A good test speaks to the public interface and says what the software
*does*, not how it is shaped inside: "password reset email is sent with a
valid token" survives any refactor that keeps the capability, because it
never mentions how the capability is built. The test you want is one where
rewriting every internal line leaves it green — and breaking the behavior
is the only way to turn it red.

Examples live in [tests.md](tests.md); mocking guidance is in
[mocking.md](mocking.md).

## Seams — where tests attach

A **seam** is the public boundary a test can observe behavior through
without reaching inside. Tests attach at seams, never to internals.

**Agree the seams before any test exists.** Write down which seams are
under test and get the user's confirmation on that list — then hold to it;
nothing gets tested at an unconfirmed seam. Total coverage is a mirage; the
point of agreeing seams up front is that testing effort lands on critical
paths and gnarly logic instead of spreading thin across every edge case.

Settle this before writing the first test: which boundaries are public, and
of those, which few are worth pinning down?

## The impractical-test valve

Iron Law 2 has exactly one documented exit, and it is a finding, not a skip.
When **no correct seam exists** — every available seam is too shallow to
exercise the real bug pattern at the call site — a regression test there
would certify nothing, and that itself is the finding: the architecture is
what prevents the behavior from being locked down. The loop then closes as:

1. **State the missing-seam finding** — what the behavior needs that no
   seam provides (multiple callers, a real chain, a boundary the code does
   not expose).
2. **Record a `Ruling:`** — `no correct seam for <behavior>; regression
   test deferred — architecture work needed; cost if wrong: the bug class
   stays untestable`. A valve without a recorded cost is a silent skip
   wearing the valve's name.
3. **Route the finding forward** — it belongs in the review stage
   (`roast-my-code`) or the next spec, as architecture work, not lost in
   the transcript.

What the valve never covers: "a test would be slow", "the code is simple",
"I'll test it manually" — those belong to the rationalization table, not
here. The valve exists because a test at the wrong seam certifies nothing;
it does not exist to make testing optional.

## Shapes that rot — the anti-patterns

- **Implementation-coupled** — mocks internal collaborators, reaches into
  private methods, or verifies through a back door — reading the
  database directly rather than asking the interface what happened. The tell: a refactor that changes no
  behavior still breaks the test.
- **Tautological** — the assertion recomputes its expectation the same way
  the code computes its output (`expect(add(a, b)).toBe(a + b)`), meaning it
  passes by construction and is incapable of ever contradicting the code.
  An expectation is only independent when it comes from somewhere the
  implementation cannot reach: a worked example, a literal everyone agrees
  on, the spec itself.
- **Certifying the bug** — testing pre-existing code against values copied
  from its observed behavior. `sum(1,2)` returned 4, so the test asserts 4
  — now a bug ships with a passing test as its alibi. Derive the expected
  value from intent — the name, the spec, the user's stated requirement —
  and if intent contradicts observed behavior, the behavior is the bug.
  Say so before the test runs, not after it passes.
- **Horizontal slicing** — writing all the tests before any implementation.
  A pile of pre-written tests encodes guesses about shape rather than what
  users see, goes numb to real change, and locks test structure in before
  one line of implementation has taught you anything. Build in vertical
  slices instead: one behavior, one test, one implementation, then the next
  behavior — every test informed by what the previous cycle actually taught.

## Rules of the cycle

- **Fail before pass.** The red comes first; then you write the smallest amount of code
  that turns it green — nothing for future tests, nothing for imagined
  requirements.
- **One slice per cycle.** A single seam, a single test, the minimum
  implementation that turns it green — then stop.
- **Refactoring is not part of the cycle.** It belongs to the review stage
  (the `roast-my-code` skill), not the fail → pass loop.

## Rationalization table

| Excuse | Reality |
|---|---|
| "This is too trivial for a test" | Trivial is exactly what tests cost least on — a two-line behavior gets a two-line test |
| "I'll add the test once it works" | Written after, the test can only ratify what the code already does — it loses the power to say what the code should have done |
| "It went green on the first run" | A newborn test that never goes red proves nothing was added — either the behavior predates it or the test is not exercising what you think |
| "I got the expectation by running the implementation" | That is the bug receiving a certificate — expectations derive from intent (spec, name, requirement), never from the output of the thing under test |
| "No correct seam exists, so no test" | The valve, not a skip: state the missing-seam finding, record the `Ruling:` with its cost, route the finding to review — never stop silently |
