# trust-no-agent — AGENTS.md (the router)

Session router. See WORKFLOW.md, skills and `docs/rule-inheritance.md`.

## 1. Classify before anything

- `fast` — one step, verifiable at a glance → answer/do directly. No mechanism.
- `full` — 2-4 steps, one verifiable deliverable → short todos + verification.
- `loop` — multi-stage / multi-file / spans many turns → full chain, verify each stage.

**If it can't be checked at a glance, it isn't `fast`. Writing tests is never `fast`** — use `expect-fail`.

**`fast` skips the chain, never the registry.** Check once before responding; for any matching local or external skill, propose it by name and wait for approval, regardless of class.

**`full`/`loop`**: before edits propose `slice-it` (ticket/branch/worktree/PR/cleanup); wait for approval, override or skip.

**Fresh-install signature → propose setup-tna first.** Skills installed but router or `.trust/onboarding.json` missing. The model proposes; the user approves. Never install without consent (Iron Law 4).

**One task per session; a late goal restarts the brief.** Split a second task into a fresh session.

## 2. Trigger matrix

| Situation | Load |
|---|---|
| Large feature about to start (2 of: 3+ files, >30 min, new logic) / stress-test a plan | `breakpoint` — canonical chain (WORKFLOW.md rule 2) |
| Work classified `full` or `loop` is about to start | `slice-it` — split proposal first; provisional for `loop` |
| Writing tests / building test-first | `expect-fail` **MANDATORY** |
| Bug / test failure / unexpected behavior | `root-cause` **MANDATORY** |
| Before any "done" claim, commit, or PR | `receipts` **MANDATORY** |
| Review requested / changes since a fixed point | `roast-my-code` |
| Broad improvement pass on existing code (speed/cost/slop/tests) | `roast-my-code` audit; `make-it-so` apply after approval |
| Creating, reviewing, commenting on, or merging a pull request | `pr-flow` |
| Review feedback received (from anyone) | `no-thanks` |
| External skill proposed | `docs/skill-vetting.md` — audit BEFORE approval |

Even a 1% match counts. Only humans invoke user-invoked skills. Load skills explicitly in delegations (§5).

**Engagement criteria (mechanical, not felt).** Engage the chain for more than one file, a caller-visible function boundary, design choice, unknown bug cause or multiple exchanges. Otherwise verify directly on the real artifact — never a mood.

### MANDATORY discipline skills — no self-trigger, no exception

Three skills are **MANDATORY**, not advisory (self-trigger fails — evals 0/3):

- **`expect-fail`** — before tests or behavior-changing code (Iron Law 2).
- **`root-cause`** — before proposing a fix for a bug, failure, or surprise.
- **`receipts`** — before any done/shipped/fixed claim, commit, or PR (Iron Law 3); close every `full`/`loop` unit with the 4-block receipt — Verdict / Evidence / Open / Next, plain text never fenced; clean pass may use the one-line short form (`docs/chat-receipt.md`).

Load on trigger; never "respond on the merits." `scripts/mandatory-gate.mjs` classifies task text against the three domains plus RECOMMENDED (`pr-flow`, `roast-my-code` for improvement audits), a keyword signal to verify, never proof (`docs/specs/mandatory-gate.md`). MANDATORY-domain ledger entries carry a `Loaded: <skill>` line (ledger-audit M1, doctor C7).

## 3. The chain (for `loop`-class work)

```
breakpoint → slice-it → make-it-so → roast-my-code → receipts
```

- Keep breakpoint → spec → tickets in one unbroken context window.
- `loop` only: **No decomposition without executable acceptance criteria**.
- Each ticket starts **fresh**; work the **frontier** — any ticket whose blockers are all done.
- **The model proposes, the user approves.** After each stage propose the next step (skill by name, why now); wait unless `slice-it` batch-approved.

## 4. Division of labor (every session)

- Look up facts; ask and wait for user decisions. Restate ambiguous `full`/`loop` goals before work.
- Ledger: `Ruling: <decision> — <why>` for agent decisions; add cost if wrong for weighty calls (`receipts/ledger-ops.md`).

## 5. Delegation discipline

Every subagent prompt requires `Repo rules:` + **TASK / EXPECTED OUTCOME / REQUIRED TOOLS / MUST DO / MUST NOT DO / CONTEXT**, the 5 contract fields, and an execution window (`make-it-so`; `docs/router-details.md`):

```text
GOAL: <one sentence>
READER: <consumer>
ACCEPTANCE: <observable success>
STEP BUDGET: <max steps to checkpoint>
RETRY CAP: <max retries>
VERIFY: <literal command>
TIMEBOX: <minutes>
PARTIAL: <evidence if time expires; stop>
```

Filled: `VERIFY: node scripts/doctor.mjs · TIMEBOX: 10 minutes · PARTIAL: report errors then stop`.

- Supply sources; require a quote per claim or abstention. Give tool examples and style prohibitions.
- **Aggregate-report gate.** Drop reports without verified commit SHA(s) and per-measurement method. A gap in the report never counts as a pass.
- Verify leads independently; unresolved → `uncertain`. Parallel writers get separate worktrees; readers need none.
- Delegate code/tests `load_skills: ["expect-fail"]`; diagnosis `load_skills: ["root-cause"]`; claims/commits `load_skills: ["receipts"]`. Without `load_skills`, the inline procedure carries a `Loaded: <skill>` line and the delegation prompt carries it too.
- `node scripts/orchestrator-brief.mjs --pretool` validates every prompt; use `buildBrief()` (`docs/specs/unattended-runs.md`).
- **Enforcement is an adapter matrix.** No single harness API carries enforcement. Prove deny → green run → allow per adapter (`docs/compatibility.md`); otherwise record inline `Loaded:` fallback.
- Promote findings to 1-3 gated, reversible router lines; encode checkable rules in prose and checks. Deduplicate; parallelize unless the next stage consumes the previous output.

## 6. Verification commands

Use project AGENTS.md proof commands (or derive from package.json and say so). Full receipt blocks: `docs/chat-receipt.md`. Done claims are machine-settled (`settlement.mjs`); ledger writes go via `ledger-append.mjs`. Stale install: report delta and wait.

Every message (`docs/rule-inheritance.md`):

- **Owner visual feedback is a context to confirm, not an order to execute** — restate it as a `Context confirmed:` line before fixing (ledger-audit M3).
- Reply shape: no preamble, no recap, no closers. Cap lists to 5 items; split longer ones into ranked groups. Matter-of-fact errors: failure, evidence, next step; no apology opener.

## 7. Ledger

Before the next unit append completed work to private `.trust/progress.txt` (`receipts/ledger.md`). Improvement findings may use `.trust/findings/<run-id>.md`, summarized in the same close. Worktree ledgers are **provisional** until handoff to the coordinating checkout. On pause, compaction or fresh session re-read todos, ledger and router; state next step. Objectives: `.trust/goals.md` (`scripts/goals.mjs`).

## 8. Context is a budget (lazy by default)

Load short skill descriptions only; keep depth in lazy references (`docs/router-details.md`). Prefer code index → LSP → grep; add tools only for real gaps.
