# Receipts — red flags, rationalizations, key patterns (lazy-loaded depth)

Loaded when a verdict smells like an excuse. The gate itself lives in `SKILL.md`.

## Red Flags — STOP

- Any sentence containing "should", "probably", or "seems to"
- Satisfaction expressed before verification ran ("Great!", "Perfect!", "Done!")
- A commit/push/PR about to happen on unverified work
- Verification treated as authorization — a fresh receipt proves the work; the commit/push/PR itself still rides Iron Law 4's human sign-off (make-it-so: commit is never a self-serve action)
- An agent's success report taken at face value
- Verification that covered only part of the claim
- The thought "just this once"
- Visual or subjective quality asserted from an automated receipt — a deterministic receipt proves the check ran; visual sign-off is a separate gate
- **ANY wording implying success before verification has run**

## Rationalization Table

| Excuse | Reality |
|--------|---------|
| "Should work now" | Then RUN it and watch it work |
| "I'm confident" | Confidence is a feeling; evidence is an output |
| "Just this once" | The exception is where the discipline dies |
| "Linter passed" | A linter never compiled anything |
| "Agent said success" | Read the diff yourself |
| "Partial check is enough" | A partial receipt proves a partial claim — i.e. nothing |
| "The wording differs, so the rule can't reach this" | A rule binds the act itself, never the vocabulary chosen to describe it |

## Key Patterns

- **Narration claims are graded as claims** — every narration claim needs its own artifact: a claimed promotion requires the ADR file on disk, a claimed user sanction requires it to have happened.
- **Ad-hoc verification never earns SHIPPED** — verification outside the repo is at most `IMPLEMENTED-UNVERIFIED`; `SHIPPED` requires the committed fail-first test plus a fresh run in-session.


**Tests:**
```
✅ [Run test command] [See: 42/42 pass] "All tests pass"
❌ "That should be green now" / "Looks right to me"
```

**Regression tests (fail-first):**
```
✅ Write the test → run it green → revert the fix → the same run MUST go red → restore the fix → green again
❌ "I've written a regression test" — claimed without ever watching it fail
```

**Requirements:**
```
✅ Open the spec again → derive a checklist from it → verify item by item → report what passes and what doesn't
❌ "Tests green, so this phase is wrapped"
```

**Agent delegation:**
```
✅ Subagent says success → Read the VCS diff → Verify the changes → Report the true state
❌ Trust agent report
```

**Behavioral / UI evidence (per-assertion record):**
```
✅ test_start → assertion: passed / failed / untested (with reason — never silently skipped)
   → state the exact commit + branch tested
❌ "Tested it, works" — no per-assertion record, no commit named
```
