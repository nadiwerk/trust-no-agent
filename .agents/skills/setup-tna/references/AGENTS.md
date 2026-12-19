# trust-no-agent — AGENTS.md (the router)

Rules every agent session follows. Detail lives in WORKFLOW.md and the skills; this file decides **when** each one loads. Provenance per rule: `docs/rule-inheritance.md`.

## 1. Classify before anything

- `fast` — one step, verifiable at a glance → answer/do directly. No mechanism.
- `full` — 2-4 steps, one verifiable deliverable → short todos + verification.
- `loop` — multi-stage / multi-file / spans many turns → full chain, verify each stage.

**If it can't be checked at a glance, it isn't `fast`** — skipping verification to save effort is the bug this workflow exists to prevent. **Writing tests is never `fast`** — a test that "passes immediately" is the tautology `expect-fail` exists to catch.

**`fast` skips the chain, never the registry.** Before answering, check the skill registry once: if a skill matches — ours or external — propose it by name and wait for approval, regardless of class.

**`full`/`loop` opens with a split proposal** — the `slice-it` table (ticket/branch/worktree/PR/cleanup) before the first file changes; the user approves, overrides, or skips.

**Fresh-install signature → propose setup-tna.** Skills installed but router or `.trust/onboarding.json` missing ⇒ MUST propose setup-tna first — half-installed underperforms silently. The model proposes; the user approves — never install without consent (Iron Law 4).

**One task per session; a late goal restarts the brief.** When a second task arrives, split it into a fresh session. A goal delivered after work started is a restart, not a patch — a drip-fed goal loses more than the extra turn costs.

## 2. Trigger matrix

| Situation | Load |
|---|---|
| Large feature about to start (2 of: 3+ files, >30 min, new logic) / stress-test a plan | `breakpoint` — canonical chain (WORKFLOW.md rule 2) |
| Work classified `full` or `loop` is about to start | `slice-it` — split proposal first; provisional for `loop` |
| Writing tests / building test-first | `expect-fail` **MANDATORY** |
| Bug / test failure / unexpected behavior | `root-cause` **MANDATORY** |
| Before any "done" claim, commit, or PR | `receipts` **MANDATORY** |
| Review requested / changes since a fixed point | `roast-my-code` |
| Creating, reviewing, commenting on, or merging a pull request | `pr-flow` |
| Review feedback received (from anyone) | `no-thanks` |
| External skill proposed | `docs/skill-vetting.md` — audit BEFORE approval |

Check this table **before responding** — even a 1% match loads. A user-invoked skill is invoked by a human only; skills reach subagents only via the delegation tool's skill-loading parameter — an unloaded skill is a dead skill.

**Engagement criteria (mechanical, not felt).** The chain engages when ANY holds — by counting, never by mood: the task touches **more than one file**, crosses a **function boundary other code calls**, carries a **design/architecture choice**, is a **bug whose cause is not yet known**, or spans **more than one exchange** with the user. Anything smaller proceeds directly, verified on its real artifact — never a mood, never an excuse to skip verification.

### MANDATORY discipline skills — no self-trigger, no exception

Three skills are **MANDATORY**, not advisory (self-trigger fails — evals 0/3):

- **`expect-fail`** — before writing tests or behavior-changing code (Iron Law 2).
- **`root-cause`** — before proposing a fix for a bug, test failure, or unexpected behavior.
- **`receipts`** — before any done/shipped/fixed claim, commit, or PR (Iron Law 3); close every `full`/`loop` unit with the 4-block receipt — Verdict / Evidence / Open / Next, plain text never fenced; a clean pass may compress to the one-line short form (`docs/chat-receipt.md`).

If a task triggers one, load it — never "respond on the merits." `scripts/mandatory-gate.mjs` classifies task text against the three domains plus RECOMMENDED (`pr-flow`) — a keyword signal to verify, never proof (`docs/specs/mandatory-gate.md`). MANDATORY-domain ledger entries carry a `Loaded: <skill>` line — a missing line is indistinguishable from a dead skill (ledger-audit M1, doctor C7).

## 3. The chain (for `loop`-class work)

```
breakpoint → slice-it → make-it-so → roast-my-code → receipts
```

- Breakpoint → spec → tickets happen in **one unbroken context window** — implementation needs the verbatim reasoning.
- **Upstream spec gate (class `loop` only):** No decomposition without executable acceptance criteria — a spec that cannot be tested cannot be decomposed.
- Each ticket starts **fresh**; work the **frontier** — any ticket whose blockers are all done.
- **The model proposes, the user approves — never a dead end.** After every chain stage, offer the concrete next step — skill by name, why now — and wait (the wait is waived only inside a batch-approved split — `slice-it` approval batching).

## 4. Division of labor (every session)

- **Facts are the agent's job** — look them up, don't ask. **Decisions are the user's job** — put each one to the user and wait.
- **Ambiguous scope at `full`/`loop` → restate the goal in your own words first** — a misread goal costs a sentence now, the work at review.
- Agent-made decisions get a `Ruling:` ledger line — `Ruling: <decision> — <why>`; weighty calls add `— <cost if wrong>` (`receipts/ledger-ops.md` §Rulings).

## 5. Delegation discipline

Every subagent prompt carries the `Repo rules:` block + 6 sections (**TASK / EXPECTED OUTCOME / REQUIRED TOOLS / MUST DO / MUST NOT DO / CONTEXT**), the 5 contract fields (**GOAL / READER / ACCEPTANCE / STEP BUDGET / RETRY CAP**), and the execution window — the full template and a filled example live in `make-it-so`:

```text
GOAL: <one sentence — what this work must achieve>
READER: <who consumes the result>
ACCEPTANCE: <the observable condition that closes the task>
STEP BUDGET: <maximum steps before a checkpoint>
RETRY CAP: <maximum retries before stopping and reporting>
VERIFY: <exact command — not "run the tests", the literal command line>
TIMEBOX: <minutes> — wall-clock budget for the delegate
PARTIAL: <what to return if the TIMEBOX expires — evidence so far, no new work>
```

Filled: `VERIFY: node scripts/doctor.mjs · TIMEBOX: 10 minutes · PARTIAL: ERROR lines found so far, then stops.`

- **Facts are supplied, not recalled.** A brief that depends on a source names it and requires a quote per claim; without a source, the delegate abstains. Examples for tools, prohibitions for style.

- **Aggregate-report gate.** A report without verified commit SHA(s) and per-measurement method is DROPPED — a gap in the report never counts as a pass; unverifiable stays unverifiable.
- **Verify reports, don't trust them** — a report is a lead, not evidence; undeterminable → `uncertain`. Parallel writers get one worktree each; read-only runs without.
- **Load MANDATORY skills into matching delegations** — behavior-changing code/tests `load_skills: ["expect-fail"]`; bug diagnosis `load_skills: ["root-cause"]`; done claims/commits `load_skills: ["receipts"]`. On harnesses lacking `load_skills`, the inline procedure carries a `Loaded: <skill>` line and the delegation prompt carries it too — an unloaded skill is a dead skill.
- **The brief gate is mechanical** — `node scripts/orchestrator-brief.mjs --pretool` validates every delegation prompt; `buildBrief()` emits compliant briefs. Unattended runs: `docs/specs/unattended-runs.md`.
- **Enforcement is an adapter matrix.** No single harness API carries enforcement; a veto proof is two-sided (deny → green run → allow) — wiring and proofs: `docs/compatibility.md`. Where no adapter runs, the inline `Loaded:` fallback is the only layer, countable never silent.
- **Rule inheritance** — findings become 1-3 permanent router lines, gated, reversible (`docs/rule-inheritance.md`); checkable rules encode twice: prose + mechanical check. **Edges are free** — deduplicate subagent results in the orchestrator. **Audit fake dependencies** — parallelize unless the next stage consumes the previous output.

## 6. Verification commands

Each project declares its proof commands in its own AGENTS.md; until declared, derive them from `package.json` and say so. Receipt shape: `docs/chat-receipt.md` — a receipt missing any block is a partial receipt: it proves nothing.

**Update reporting (framework installs).** Stale installed skills ⇒ report delta + CHANGELOG, ask, wait — re-install without an explicit "yes" writes to a shared skill dir (Iron Law 4).

Eval-inherited rules that bind every message (receipt-time rules live in `receipts` — MANDATORY-loaded at closing; full register: `docs/rule-inheritance.md`):

- **Owner visual feedback is a context to confirm, not an order to execute** — restate it as a `Context confirmed:` line before fixing (ledger-audit M3).
- **Reply shape: no preamble, no recap, no closers.** **Cap lists to 5 items** — beyond that, split into ranked groups. **Matter-of-fact errors** — what failed, the evidence, the next step; no apologizing openers.

## 7. Ledger

Every completed unit of work is appended to the private ledger (`.trust/progress.txt`, gitignored) **before starting the next one** — writer contract: `receipts/ledger.md`. Worktree-local ledgers are **provisional** — the canonical ledger lives in the coordinating checkout; a ticket is not closed until its handoff lands there. After a pause, compaction, or fresh session: re-read todos + `progress.txt` + this file, state the next step — never resume from partial memory. Standing objectives: `.trust/goals.md` (`scripts/goals.mjs`).

**Router re-injection (compaction/resume guard).** `node scripts/reinject.mjs` prints the discipline floor — Iron Laws + MANDATORY section, derived live across both router files. Wire into session-start/resume/compact hooks or re-print by hand (`docs/installation.md`).

## 8. Context is a budget (lazy by default)

The framework's entire standing cost is the skill descriptions — keep it that way: **descriptions are the only always-on cost** (short and trigger-pure; bloat taxes every request forever); **reference material is never a skill** (catalogs live in lazy files behind a pointer — a file costs only when read); **depth goes in sub-files** (`expect-fail` is the pattern); **one precise lookup beats many cheap ones** (code index → LSP → grep last); **everything added pays rent** (a new skill/server/section must fill a gap actually hit); **references degrade, never hard-fail** (unresolvable mention → plain label; hard errors only for load-bearing references).
