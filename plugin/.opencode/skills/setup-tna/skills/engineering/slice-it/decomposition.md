# Decomposition — the deep path

Lazy depth for `slice-it`. Load when a spec needs authoritative decomposition into tickets — the spec gate, tracker publishing, parallel orchestration, standing goals, and frame semantics. The proposal-table lifecycle stays in SKILL.md; this file owns what happens when slicing goes deep. The vertical-slice rules are inline in SKILL.md — cited at proposal time, not repeated here.

## Process

### 1. Gather context

Start with what the conversation already holds — slicing on partial context produces tickets shaped by guesses. When the user hands over a reference — a path to the spec, an issue number, a tracker URL — pull the whole thing in: body, comments, linked discussion. The comments are where requirements hide.

### 2. Explore the codebase (if not done yet)

If the codebase is still unsurveyed, survey it now — ticket text written in ignorance of the real module layout rots before the first implementation starts. Names in titles and descriptions come from the project's own domain glossary, and ADRs covering the touched area outrank your defaults.

Check `.trust/recipes.md` if it exists — start from the most-similar recipe as a prior instead of from scratch. A recipe is a prior, not a straitjacket: adapt it to this spec, don't force the spec into it. A missing recipes file means no prior — work from first principles.

Watch for prefactoring opportunities — restructure first where it makes the real work trivial: "Make the change easy, then make the easy change."

### 3. Draft the slices

**Spec gate — before slicing:** for class `loop` work, tickets must not be drafted from a spec that lacks the `## Acceptance Criteria` section. If the spec has none, stop and return it to the spec export (`breakpoint` §spec-export) — do not invent criteria yourself while slicing; criteria invented at slicing time are implementation wishes, not requirements. Each ticket must trace to at least one numbered criterion in the spec (cite it), and every criterion must be claimed by at least one ticket or explicitly ruled Out of Scope. This gate is what makes the upstream discipline bind: a spec that cannot be tested cannot be decomposed, so it is fixed before decomposition, not after.

Every ticket then declares its **blocking edges** — the tickets that must finish before it may begin. No blockers means the ticket is free to start now.

**Vertical slicing yields to exactly one exception: the wide refactor.** A **wide refactor** is one mechanical sweep — a renamed column, a retyped shared symbol — whose **blast radius** covers the codebase: applying it in one edit breaks every call site at once, so no vertical slice can ever land green. Forcing it into a tracer bullet produces one giant red ticket; sequence it as **expand–contract** instead: (1) *Expand* — introduce the new form next to the old, breaking nothing; (2) *Migrate* — shift call sites over in batches proportioned to the blast radius (one package or directory at a time), each batch a ticket blocked by the expand, CI green between batches because the old form still exists; (3) *Contract* — remove the old form once the last caller is gone, in a ticket blocked by every migrate batch. When even single batches cannot stay green, run them against a shared integration branch: every batch blocks one final integrate-and-verify ticket, and green is only promised there.

### 4. Quiz the user

Present the breakdown as a numbered list — each entry carrying:

- **Title**: a short, descriptive name
- **Blocked by**: the tickets (if any) that must land first
- **What it delivers**: the user-visible behaviour that works once this ticket lands

Then interrogate the plan with the user:

- Is the granularity right? (too coarse / too fine)
- Do the blocking edges hold — does each ticket depend only on tickets that truly gate it?
- Any ticket that wants merging or splitting?

Keep refining until the user signs off — the breakdown is theirs, not yours.

### 5. Publish to the issue tracker

- **Local files** → each ticket gets its own file at `.trust/<feature-slug>/issues/<NN>-<slug>.md`, numbering starts at `01` and follows dependency order (blockers first). Never combine tickets into one shared file.
- **Validate the graph before work starts** → run `node scripts/tickets.mjs` against the issues dir. Every ticket must carry at least one acceptance criterion cited from the spec (an unfilled placeholder is not a criterion), every blocker must resolve to an existing ticket, numbering must stay blockers-first, and the graph must be acyclic. A red validator means the breakdown is malformed — fix the edges or the criteria, don't start the tickets.
- **A real tracker (GitHub, Linear, …)** → one issue per ticket in dependency order; use the platform's native blocking/sub-issue relationship where it has one. Apply the `ready-for-agent` label unless told otherwise. **Publish only after the user signs off on the breakdown** — the sign-off is what authorizes the tracker writes (Iron Law 4).

**Project schema precedence:** if the project already tracks tickets with its own schema, template, or linter, that contract wins for FORMAT — publish tickets in the project's shape. The semantics below stay mandatory regardless: vertical slices, declared blockers, acceptance criteria, and approval before work starts.

Execution starts at the **frontier** — any ticket whose blockers have all landed. A purely linear chain just runs top to bottom.

Never close or edit a parent issue from this skill.

<local-ticket-template>

# <NN> — <Ticket title>

**What to build:** the behaviour that works end-to-end when this ticket lands, written as the user would experience it — never a layer-by-layer implementation checklist.

**Blocked by:** the gating tickets' NN numbers (titles optional beside them), or "None — can start immediately". Numbers are mandatory — `node scripts/tickets.mjs` resolves blockers by NN.

**Status:** ready-for-agent

- [ ] <criterion 1 — cited from the spec>
- [ ] <criterion 2 — cited from the spec>

</local-ticket-template>

Keep concrete file paths and code out of tickets — both rot quickly and then mislead the implementer. One exception stands: a prototype-born snippet that states a decision more exactly than sentences can — quote it inline and say it came from a prototype.

## Orchestration note (parallel subagents)

Three or more independent tickets (no mutual blocking edges) may be executed in parallel by background subagents — whatever your harness's async delegation mechanism is. Tickets that WRITE files in parallel must each get their own git worktree; **merging into the shared branch routes through the host skill's dry-run gate** (make-it-so: irreversibility ≥ 4 or severity `block` ⇒ human sign-off). Read-only parallel work runs without worktrees.

Parallel tickets need a defined output shape — files touched plus the acceptance criteria that gate them. Free-text results are only readable by a human; shaped results merge deterministically. And the convergence step that gathers parallel outputs must genuinely consume every one of them — a synthesis that ignores an input is itself a fake dependency, and the work feeding it was wasted.

Before dispatching, scan for hidden shared resources — the same files, tables, or environment state touched by two tickets. Fake independence produces merge conflicts, not speed. Same-shape micro-tickets batch into one dispatch instead of paying per-ticket overhead.

When several tickets need the same codebase or external research, run one exploration pass before dispatch and save the findings as shared notes (e.g. `.trust/<slug>/research.md`, outside every worktree) — implementers receive a pointer to it instead of repeating the work. Research done once is free to every ticket; research done per-ticket is a duplicated cost with no shared memory.

### Standing goals — `.trust/goals.md`

A goal that outlives one session is a file, not a memory. Standing objectives live in `.trust/goals.md` (gitignored, beside the ledger) — one block per goal:

```text
## Goal: <name>
Status: active | paused | done
Accepts: <executable criterion>[, <executable criterion>...]
Scope: <paths/systems this goal may touch>
Never: <actions this goal never authorizes — even unattended>
```

- **Re-read on every resume and every unattended run** — the file is the state; memory of it is not.
- **`Accepts` criteria are executable** — a command or observable check, the same bar as spec acceptance criteria.
- **`Scope`/`Never` bind automation** — an unattended run may only work a goal whose `Scope` covers its task and whose `Never` list does not intersect its actions (docs/specs/unattended-runs.md).
- **Status changes are user decisions** — the agent may propose "done" with evidence; only the user closes a goal (Iron Law 4).
- `node scripts/goals.mjs` validates the shape — a malformed block is worse than no file, because a half-parsed scope is a silent authorization.

### Deferred queue — blocked work is held, never cancelled

When execution pauses or blocks (a gate, a human decision, an external dependency), work that has **not yet started** is **deferred**, not discarded: record the pending tickets, their blocking edges, and the position in the chain, and hold them. On resume, execution continues from the deferred queue — the held tickets are picked up where the pause happened, not restarted from the beginning. A pause that forgets its queue is a restart in disguise; the resume point is defined by what was written down at pause time, never by memory.

### Iteration vs loop — two different frame semantics

Parallel ticket batches and repair/retry loops look similar but have different isolation rules:

- **Iteration (parallel batch)** — each item runs in its own **isolated frame**: its own copy of the shared state (worktree, outputs, ticket context). Items cannot see each other's intermediate state; results are **aggregated** into an ordered output at the end. This is the semantics of parallel worktree tickets — isolation is the point.
- **Loop (repair/retry, sequential repeat)** — each pass runs in a frame that **shares** the parent state: the loop body sees the accumulated results of earlier passes, and the loop exits on a declared **break condition** (or round cap), not on item count alone. This is the semantics of repair rounds — convergence is the point.

Choose by what the work needs: if passes must not contaminate each other, iterate (copy the state); if each pass must see the last pass's output, loop (share the state). The two are not interchangeable — picking the wrong one either leaks state between parallel items or starves the loop of its own progress.
