---
name: receipts
description: "Use when work is done, shipped, fixed, finished, or completed, or before a commit or PR — verification first, then log the close in the project ledger. Receipts or it didn't happen."
---

# Receipts

## The Iron Law

```
NO "DONE" CLAIM WITHOUT FRESH VERIFICATION EVIDENCE
```

## The Gate Function

For each claim identify the proving command. Run it fresh, complete, in
THIS message. Read every output line, exit code and failure count. Verify
the actual target, not a proxy. Report only what the evidence supports.

## The INCONCLUSIVE verdict

An error, unreadable output, wrong target or wrong scope is INCONCLUSIVE,
not a pass. Name what remains unproven. Never gate on it. Tests prove only
their assertions, not general completion, deployment or rendered behavior.
Report a round, token or time limit as a stop, never a success.

## The chat close

Close every `full`/`loop` unit with four separate bold-led blocks, plain
text, never fenced: **Verdict**, **Evidence**, **Open**, **Next**. Chat is
exactly those four blocks — never paste the five ledger boolean lines into
chat; they belong only in the private ledger receipt below. Only a clean,
deviation-free pass with empty Open and one proving command may use the
short form (`docs/chat-receipt.md`). The fast one-line receipt still names
claim, allowlisted command and result.

## One receipt per claim

Emit one receipt for one completion claim, once. A later message that only
answers a question, restates the same result, or repeats the same claim does
not get a second receipt — the first one still stands. A new claim (different
deliverable or a changed result) gets its own receipt. A gate rejection is
not a new claim: amend the existing receipt or cite its evidence; never
re-emit the same four blocks to satisfy it.

## The ledger close — prove it, then record it

Before the next unit append completed work to private `.trust/progress.txt`
and update `.trust/index.md`. Never log pending approvals as completed.
Load `ledger.md` for format, required Harness/Loaded/Next/Lesson, self-review,
rotation and worktree handoff; `ledger-ops.md` for rulings and recipes.

## Categorical gate (deterministic picker)

Answer each boolean yes/no with independent evidence, not a blanket verdict.
All satisfied means done with evidence. Any no means NOT done: identify
the failed condition and exact disproof.

### Fail-first proven — the mechanical gate

The mechanical seam is observed red → green. For new behavior a yes requires an observed pre-implementation FAIL then
PASS. Immediate green is not fail-first. Missing red is a hard no, never
waivable. Only for claims without new production behavior use n/a with
a reason (documentation, configuration or behavior-preserving refactor).

## The enforced ledger receipt shape

This repo enforces the ledger receipt's shape (`scripts/receipt-enforcement.mjs`, pinned by eval check 45): the four blocks (Verdict / Evidence / Open / Next) with each of the five booleans carrying its own evidence line — a blanket "all five hold" is not a verdict and is rejected by name. The labels are fixed English tokens — never translated (Verdict / Evidence / Open / Next, plus the measured / inferred / guess markers); the body under each label follows the user's language.

This ledger-only template never appears in chat:

```
**Verdict** — <one-line summary>
constraints satisfied — <the constraint list / acceptance criteria checked>
evidence fresh — <literal repo-gate command + result, e.g. node scripts/doctor.mjs → OK, this turn>
scope held — <files in / out of scope>
subject verified — <the artifact checked, not a proxy>
fail-first proven — <RED evidence cited, or n/a with the reason>
**Evidence** — <the outputs cited above>
**Open** — <what remains>
**Next** — <one concrete forward arrow>
```

Rules the validator enforces:

- **The repo-gate allowlist**: a cited verification command must be a repo gate the PROJECT declares as its proof — a proof-commands fenced block in its AGENTS.md, else the run steps of its own `.github/workflows/*.yml`. The allowlist resolves from the project being graded, never from this framework's tree: a project that declares nothing gets an explicit "no proof commands declared" refusal, not a silent empty set. "tests pass" without a command is not evidence, and a non-allowlisted command is rejected.
- **The fast one-line receipt**: a `fast` unit still carries a receipt — one line: claim, one allowlisted command, its result. Nothing truly skips.
- **The staleness window**: a claim older than 14 days (RECEIPT_STALE_DAYS) is stale by computation and must be re-verified — its cited gates re-run through the hardened runner — before it may gate anything. Statuses: fresh / re-verified / stale / unverifiable; only fresh and re-verified may gate.
- **The veto**: the commit veto denies when the newest ledger entry lacks a valid receipt, or its claim is stale — bypassing the receipt cannot land.
- **Drafting aid**: `node scripts/receipt-draft.mjs` emits the scaffold — four blocks, five bare boolean lines, HEAD sha + the last recorded gate command cited. It is invalid-by-default: booleans ship without evidence lines, so the validator rejects it until each claim is filled. Fill it; never paste it raw.

**Claim/proof tables** — Common Failures, Delivery claims (merge/deploy/publish), the Proof Command Template: `claims-tables.md`, loaded when a claim class needs its exact proof shape.

## Operational claims

Claims about **systems**, not code — where "the command ran" is not "the state changed". Each needs its own receipt shape (live exhibit: a data-fix script whose filter matched 0 rows was reported as "migration applied"):

| Claim | Proof required | Not sufficient |
|-------|----------------|----------------|
| Migration applied | Query the target DB's own migration table: this tag/hash present, in monotonic order | SQL file exists, journal updated, migrate exited 0 |
| Data operation done | Before/after counts on the target system per affected table/row-set | Script exit 0 — a run that matched 0 rows is a no-op, and "fixed: 0" is a finding, not a pass |
| External side effect delivered | Operation identity (idempotency key / event ID) + the provider or target's terminal state + the declared delivery semantics | One successful invocation |
| Async job processed | The job's terminal state in the queue/worker store: completed / retried / dead-lettered | Submission acknowledgement |
| Environment state live | Connectivity/version probe against the exact target named in the claim | Config file present, code compiles |

Class rules:

- **Name the target identity** — which DB, branch, tenant, environment, commit. **Verify the artifact the user reads, never a proxy** — rendered claims live, committed content via `git show`. A green receipt against the wrong target is a false receipt.
- **Never claim "exactly once"** because one send succeeded. Either name the idempotency invariant, or state at-least-once with the duplicate-safety explicitly declared. Delivery guarantees are declared, never inferred from a happy run.
- **Receipt each part of a multi-part operation** — a fix spanning several tables/regions/channels is only "done" when every part shows its own state; a silently half-applied operation becomes the next incident's root cause.
- **Rendered-output claims need rendered evidence** (screenshot/browser of the render), **not a string match on the deployed source.**
- **Partial success gets a recovery decision on record** — complete the remainder, roll back, or accept-and-log; the choice is stated with evidence, not defaulted to silence.

## Labeled claims (prose discipline)

Each claim carries evidence in the sentence or a label: measured (ran it),
inferred (reasoned from evidence) or guess (speculation).

## Lesson capture

Before accepting a fixed/done/repair claim, verify a dated entry in `.trust/lessons.md` and
a matching inline `Lesson:` in the ledger. If missing, append the specific
feature's root cause and imperative correction now, regardless of which
skill handled the fix. See `ledger.md` for the exact format.

For red flags or tempting excuses, read `anti-rationalization.md`.
