# receipts

> Iron Law: **NO "DONE" CLAIM WITHOUT FRESH VERIFICATION EVIDENCE.** Receipts or it didn't happen. An improvement claim (faster, cheaper, fewer lines or queries, more bugs caught) additionally requires a measured baseline → after.

## When this is the skill you need

1. **The agent just said "done."** Before accepting any success claim — "done", "fixed", "shipped", "tests pass" — the gate demands the proof: identify what command proves the claim, run it *fresh in this message*, read the full output, check the exit code. A memory of a past run is not evidence; "should pass" is a confession.
2. **You're about to commit or open a PR.** The same gate, self-applied: no commit, no PR, no "it's ready" without fresh verification of typecheck, tests, lint, build. The gate is categorical, not vibes — five booleans (constraints satisfied, evidence fresh, scope held, subject verified, fail-first proven) compose into the verdict; those five evidence lines live in the private ledger receipt, while the chat receipt stays exactly four blocks (Verdict, Evidence, Open, Next). All yes → "done with evidence". Any no → *not* done, with the disproving evidence named.
3. **An improvement claim needs its own proof.** "Faster", "cheaper", "fewer lines", "fewer queries", or "more bugs caught" needs a measured baseline → after pair from the same allowlisted command and conditions, with run count, risk, and measured/inferred/guess labels; a single run, a green suite, or a gain inside noise is not proof. The working findings live in `.trust/findings/<run-id>.md`, summarized into `.trust/progress.txt` at close.
4. **A gate passed and you're tempted to over-claim.** Gate semantics keep claims honest: "tests pass" proves the tests ran green — it does not prove the task is done, the requirements are met, or the UI looks right. Each is its own gate with its own receipt. Reaching a round cap or token budget is a stop, not a success.

## What it looks like

> **Claim:** ticket 3 (dead-letter + alert) is done.
> **Receipt:** `vitest run deadletter` → 12/12 pass, exit 0 (ran this message) · `tsc --noEmit` → exit 0 · fail-first proven: the dead-letter test was observed failing before implementation · scope held: no drive-by changes in the diff.
> **Verdict:** done with evidence — for the code path. UI alert rendering is a separate gate, not yet run.

## Chaining

- The gate between **`make-it-so`** execution and commit / PR — every completion claim in the main loop passes through it, and its ledger close is the loop's record.
- The bug path ends here too: `root-cause` → `expect-fail` → fix → **`receipts`** (verify + ledger close).
- Loaded by delegation via `load_skills` on any subagent that will claim done or commit.
- Failure handling (what happens *after* a failed gate) lives in `make-it-so`'s repair-receipt contract; receipts governs the claims.

## Not for

- Work still in progress — receipts governs success claims, not status updates.
- Skipping the uncomfortable run — if no command can prove the claim, the claim can't be made.
