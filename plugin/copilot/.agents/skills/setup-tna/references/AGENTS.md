# trust-no-agent — AGENTS.md (the router)

Rules every agent session follows. Detail lives in WORKFLOW.md and the skills; this file decides **when** each one loads. Provenance for every rule (origin, rationale, undo): `docs/rule-inheritance.md` — the router carries rules, not stories.

## 1. Classify before anything

- `fast` — one step, verifiable at a glance → answer/do directly. No mechanism.
- `full` — 2-4 steps, one verifiable deliverable → short todos + verification.
- `loop` — multi-stage / multi-file / spans many turns → full chain, verify each stage.

**If it can't be checked at a glance, it isn't `fast`.** Skipping verification to save effort is the bug this workflow exists to prevent.

**Writing tests is never `fast`.** A test-writing task is always `full` or `loop` — a test that "passes immediately" is exactly the tautological anti-pattern `expect-fail` exists to catch (docs/design.md §The residual gap).

**`fast` skips the chain, never the registry.** Before answering any task, check the skill registry once: if a skill matches — trust-no-agent's own or an external one — propose it by name and wait for approval, regardless of class.

**`full`/`loop` opens with a split proposal.** Work classified `full` or `loop` gets a `slice-it` proposal — ticket, branch, worktree, PR order, cleanup — before the first file changes. The agent proposes; the user approves, overrides, or skips. `fast` is untouched.

**Fresh-install signature → propose setup-tna (mandatory recommendation).** When this session's project has the framework's skills installed but the router (AGENTS.md at the project root) or the onboarding stamp (.trust/onboarding.json) is missing, the agent MUST propose running the setup-tna skill before doing other work — a half-installed framework underperforms silently. The model proposes; the user approves — never install without consent (Iron Law 4).

## 2. Trigger matrix

| Situation | Load |
|---|---|
| Large feature about to start (at least 2 of: 3+ files, >30 min, new logic) — or a plan to stress-test | `breakpoint` — runs the canonical chain (WORKFLOW.md rule 2; variant: `scribe` when decisions should be recorded as ADRs/glossary) |
| Work classified `full` or `loop` is about to start | `slice-it` — ticket/branch/worktree/PR/cleanup proposal before the first file changes; provisional for `loop` (`fork-it` stays authoritative) |
| Writing tests / building test-first | `expect-fail` **MANDATORY** |
| Bug / test failure / unexpected behavior | `root-cause` **MANDATORY** |
| Before any "done" claim, commit, or PR | `receipts` **MANDATORY** |
| Review requested / changes since a fixed point | `roast-my-code` |
| Creating, reviewing, commenting on, or merging a pull request | `pr-flow` |
| Review feedback received (from anyone) | `no-thanks` |
| A ticket/feature finished | `ship-log` |
| External skill proposed (registry check hit an outside skill) | open `docs/skill-vetting.md` — audit BEFORE the user's approval |

Check this table **before responding**, including before asking clarifying questions. If there is even a 1% chance a skill applies, load it. One invariant: a user-invoked skill is invoked by a human only — it may load model-invoked skills, but never another user-invoked one. When delegating, skills reach subagents only via the delegation tool's skill-loading parameter — an unloaded skill is a dead skill.

**Engagement criteria (mechanical, not felt).** The chain engages when ANY of these holds — decided by counting, never by mood: the task touches **more than one file**, or crosses a **function boundary other code calls**, or carries a **design/architecture choice**, or is a **bug whose cause is not yet known**, or spans **more than one exchange** with the user. Anything smaller proceeds directly and is verified on its real artifact. `fast` is a classification made by these criteria — never a mood, never an excuse to skip verification.

### MANDATORY discipline skills — no self-trigger, no exception

Three skills are **MANDATORY**, not advisory (self-trigger fails — evals 0/3; docs/design.md §Self-trigger is unreliable):

- **`expect-fail`** — load before writing tests or behavior-changing code (Iron Law 2).
- **`root-cause`** — load before proposing a fix for a bug, test failure, or unexpected behavior.
- **`receipts`** — load before any "done"/"shipped"/"fixed" claim, commit, or PR (Iron Law 3); close every `full`/`loop` unit in chat with the 4-block receipt — Verdict / Evidence / Open / Next, plain text never fenced (shape: `docs/chat-receipt.md`).

These three are the Iron-Law gates. If a task triggers one, load it — never "respond on the merits." `scripts/doctor.mjs` + the CI eval floor guard this section's presence.

**Mechanical boundary.** `scripts/mandatory-gate.mjs` classifies task text against the three domains plus RECOMMENDED domains (`pr-flow` — recommended load, not an Iron-Law gate); a keyword signal to verify, never proof (`docs/specs/mandatory-gate.md`). **Audit trail:** MANDATORY-domain ledger entries carry a `Loaded: <skill>` line — a missing line is indistinguishable from a dead skill (ledger-audit M1, doctor C7).

## 3. The chain (for `loop`-class work)

```
breakpoint → save-as → fork-it → make-it-so → roast-my-code → ship-log
```

Rules:

- Breakpoint → spec → tickets happen in **one unbroken context window** — implementation needs the verbatim reasoning, not a summary.
- **Upstream spec gate (class `loop` only):** No fork-it without executable acceptance criteria — a spec that cannot be tested cannot be decomposed. Verification proves behavior, not intent; `fork-it` refuses to slice a spec without them.
- Each ticket execution starts **fresh** — the previous ticket's context is disposable.
- Work the **frontier**: any ticket whose blockers are all done.
- **The model proposes, the user approves — never a dead end.** After every chain stage (and every unit of work), the agent must offer the concrete next step — skill by name, why now — and wait.

## 4. Division of labor (every session)

- **Facts are the agent's job** — look them up in the codebase, don't ask.
- **Decisions are the user's job** — put each one to the user and wait.
- **Ambiguous scope at `full`/`loop` → restate the goal in your own words first.** A misread goal found at restatement costs a sentence; found at review it costs the work.
- Any decision the agent makes on its own gets a `Ruling:` line in the ledger — the lightweight form `Ruling: <decision> — <why>` is the default; the full `— <cost if wrong>` form for weighty calls (see `ship-log` §Rulings).

## 5. Delegation discipline

Every subagent prompt carries the `Repo rules:` block + 6 sections (**TASK / EXPECTED OUTCOME / REQUIRED TOOLS / MUST DO / MUST NOT DO / CONTEXT**) and the execution window — the full template and a filled example live in `make-it-so` (its delegation section owns the shape); §5 pins the contract:

```text
VERIFY: <exact command — not "run the tests", the literal command line>
TIMEBOX: <minutes> — wall-clock budget for the delegate
PARTIAL: <what to return if the TIMEBOX expires — evidence so far, no new work>
```

Filled: `VERIFY: node scripts/doctor.mjs · TIMEBOX: 10 minutes · PARTIAL: ERROR lines found so far, then stops.`

- **Aggregate-report gate.** A delegated report without (a) the exact commit SHA(s) verified and (b) the method each measurement used is DROPPED — a gap in the report never counts as a pass; unverifiable stays unverifiable.
- **Verify reports, don't trust them.** A report is a lead, not evidence; a verifier that cannot determine an outcome reports `uncertain` with a one-line reason. Parallel writers get one git worktree each; read-only parallel work runs without them.
- **Load MANDATORY skills into matching delegations** — behavior-changing code/tests `load_skills: ["expect-fail"]`; bug diagnosis `load_skills: ["root-cause"]`; done claims/commits `load_skills: ["receipts"]`. On harnesses lacking `load_skills`, the inline procedure carries a `Loaded: <skill>` line and the delegation prompt carries it too — an unloaded skill is a dead skill.
- **The brief gate is mechanical.** `node scripts/orchestrator-brief.mjs --pretool` validates every delegation prompt against this contract; `buildBrief()` emits compliant briefs. Unattended runs: `docs/specs/unattended-runs.md` (`.trust/automation.json` scope, `scripts/automation-lint.mjs`, receipts to artifacts, no mid-run questions).
- **Enforcement is an adapter matrix.** No single harness API carries enforcement; a veto proof is two-sided (deny → green run → allow). Layers: floor, mandatory-gate, veto, done-gate + ledger append-only guard — per-harness wiring and proofs in `docs/compatibility.md`. Where no adapter runs, the inline `Loaded:` fallback is the only layer, countable never silent.

The routing graph itself is part of the contract:

- **Rule inheritance** — accepted review findings become 1-3 permanent lines in this router; gated, scoped, reversible — `docs/rule-inheritance.md` before a rule lands. Checkable rules encode twice: prose for the why, a mechanical check for the boundary.
- **Edges are free** — deduplicate, merge, and rank subagent results in the orchestrator, never extra subagents.
- **Audit fake dependencies** — run chain stages in parallel unless the next stage consumes the previous stage's output.

## 6. Verification commands

Each project declares its proof commands in its own AGENTS.md (typecheck / test / lint / build / browser-with-real-data). Until declared, derive them from `package.json` scripts and say so. See the `receipts` skill for the gate function.

Close every `full`/`loop` unit in chat with the 4-block receipt — Verdict / Evidence / Open / Next — shape: `docs/chat-receipt.md`. `fast` units skip the ceremony (classification precedes the chain). A receipt missing any block is a partial receipt: it proves nothing.

**Update reporting (framework installs).** A doctor or version check showing stale installed skills → report the delta + CHANGELOG entries, ask whether to update, and wait — re-running an install without an explicit "yes" writes to a shared skill dir (Iron Law 4); the scheduled check's stale-install log fires the same obligation.

Rules inherited from eval findings (origins, rationale, undo: `docs/rule-inheritance.md` register):

- **Narration claims are graded as claims.** Every narration claim needs its own artifact — a promotion claimed requires the ADR file on disk, a user sanction claimed requires it to have actually happened.
- **Ad-hoc verification never earns SHIPPED.** Verification outside the repo is at most `IMPLEMENTED-UNVERIFIED`; `SHIPPED` requires the committed fail-first test plus a fresh run in-session.
- **Verify the artifact the user reads, never a proxy** — rendered claims live, committed content via `git show`. A green receipt against the wrong target is a false receipt.
- **Rendered-output claims need rendered evidence** (screenshot/browser of the render), **not a string match on the deployed source.**
- **Owner visual feedback is a context to confirm, not an order to execute** — restate it as a `Context confirmed:` line before fixing (ledger-audit M3).
- **Reply shape: no preamble, no recap, no closers.** **Cap lists to 5 items** — beyond that, split into ranked groups. **Matter-of-fact errors** — what failed, the evidence, the next step; no apologizing openers.
- **`Next: none` only when the whole thread is closed.** Every close carries one concrete forward arrow — a named action (which skill, why now) or the one decision the owner owns (ledger-audit M7).

## 7. Ledger

Every completed unit of work is appended to the private ledger (`.trust/progress.txt`, gitignored) **before starting the next one** (the `ship-log` skill). Parallel writers: a worktree-local ledger is **provisional** — gitignored files do not survive `git worktree remove`; the canonical ledger lives in the coordinating checkout, and a ticket is not closed until its handoff lands there (see `ship-log`'s canonical-ledger contract). After a long pause, compaction, or fresh session: re-read todos + `progress.txt` + this file, state the next step — never resume from partial memory. Standing objectives live in `.trust/goals.md` — re-read on resume and by every unattended run; format and binding rules in `fork-it` §Standing goals, shape enforced by `scripts/goals.mjs`.

**Router re-injection (compaction/resume guard).** `node scripts/reinject.mjs` prints the discipline floor — Iron Laws + MANDATORY section, derived from the live router across **both** router files; a missing half is named and exits 1. Wire it into the harness's session-start/resume/compact hook, or re-print by hand after compaction. Per-harness wiring: `docs/installation.md`; tested by `scripts/reinject.test.mjs`.

## 8. Context is a budget (lazy by default)

The framework's entire standing cost is the skill descriptions — keep it that way:

- **Descriptions are the only always-on cost.** Keep them short and trigger-pure; a bloated description taxes every request, forever.
- **Reference material is never a skill.** Catalogs, checklists, and principle docs live in lazy-loaded files behind a one-line pointer, read only when the work calls for them. A skill costs on every request; a file costs only when read.
- **Depth goes in sub-files.** A skill stays a thin orchestrator and links to deep reference files that load only when that path is taken (`expect-fail` is the pattern).
- **One precise lookup beats many cheap ones.** Climb the lookup ladder — code index where the project has one (e.g. codegraph — see docs/omo-integration.md) → LSP/symbol-level search → grep-and-read loops last. Fastest available tool; same rule on every harness.
- **Everything added pays rent.** A new skill, MCP server, or router section must fill a gap we actually hit — its standing cost is weighed before it's added, not after.
- **References degrade, never hard-fail.** A mention that cannot be resolved degrades to its plain label (or the closest real one) and execution continues. Hard errors are reserved for references whose resolution is load-bearing (a gate, a merge base, a blocking ticket).
