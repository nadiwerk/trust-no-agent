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
| "Different words so rule doesn't apply" | The rule binds the act, not the phrasing |

## Key Patterns

**Tests:**
```
✅ [Run test command] [See: 42/42 pass] "All tests pass"
❌ "That should be green now" / "Looks right to me"
```

**Regression tests (fail-first):**
```
✅ Write → Run (pass) → Undo the fix → Run (MUST FAIL) → Re-apply → Run (pass)
❌ "I've written a regression test" (without fail-first verification)
```

**Requirements:**
```
✅ Re-read spec → Create checklist → Verify each → Report gaps or completion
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
