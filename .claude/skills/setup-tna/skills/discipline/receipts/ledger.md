# The ledger — prove it, then record it

Lazy depth for `receipts`. Load when a unit closes and the ledger entry is written — the writer contract: entry format, recovery index, rotation and reflection, canonical-ledger handoff for worktrees. The verification gate itself lives in SKILL.md; this file owns what makes a verified close survive the conversation.


# Ship Log

Every completed unit of work gets a ledger entry — before starting the next one. A log that dies with the conversation was a decision made in secret: conversation memory does not survive compaction, but the ledger does.

## What it does

- Append a log of completed work to the project ledger at the private, gitignored path (default `.trust/progress.txt`).

## When to use it

- After finishing a file change, refactor, task, or bug fix
- After every code change — no exceptions
- Never for work that is still pending approval or waiting on user decisions

## How it works

1. Resolve the ledger path: `<project>/.trust/progress.txt` by default (create the `.trust/` dir and file on first use). Read it to see existing logs.
2. Append a new entry at the bottom of the file.
3. Never overwrite or delete old logs — this is the project's work history.
4. Confirm the ledger path is gitignored before relying on it as private.
5. Append the entry's one-line summary to the recovery index at `.trust/index.md` (see Recovery index).

**One-command close.** `node scripts/record-receipt.mjs --claim "<what changed>" --run "<declared gate>" [--loaded "<skills>"] [--doctor]` re-executes each declared gate itself, composes and validates the receipt, and appends the entry to the active ledger. Omit `--loaded` when no skill applies — the bridge writes `- Loaded: (not recorded)` instead of inventing a skill. With `--doctor` it runs the project doctor before appending and refuses closure on drift.

## Log Format

```markdown
## <YYYY-MM-DD>

### Session Summary - <short title>
- <Modified/Created/Fixed> '<path/file>' - <short description of the change>
- Harness: <the harness running this session — claude|devin|opencode|codex|omp|pi|dsh|...>
- Loaded: <MANDATORY skill used, e.g. "expect-fail"; omit only for work outside all three domains>
- Context confirmed: <required for fixes driven by owner visual feedback — restate display context (desktop/mobile), the exact block, and the symptom before the fix; audited by scripts/ledger-audit.mjs M3>
- Verification: <evidence, e.g. tsc EXIT 0; vitest 42/42 pass>
- Ruling: <required for agent-made architecture/scope decisions — decision — why; weighty calls add — cost if wrong>
- Next: <the single open action, or "none">
- Lesson: <required when the entry closes a repair — root_cause = <the specific broken feature> | correction = <one imperative sentence>; written here AND dated as the entry is, so the corrective tier can be matched to the repair (audited by scripts/ledger-audit.mjs M8)>
- Recipe: task_type = <type of task, e.g. "add-validation"> | steps = <2-8 generalizable steps, no task-specific entities>
- Tags: <2-5 short tags, comma-separated, e.g. "evals, harness, fail-first">

### Self-Review (4 Dimensions)
- [x] **Readability**: descriptive names, comments explain "why" not "what", no unexplained magic numbers
- [x] **Maintainability**: clear boundaries, no hardcoded values that belong in config, module structure contained
- [x] **Performance**: no N+1 in loops, no heavy synchronous work in render path
- [x] **Security**: no secrets in source, user input validated, no sensitive data in logs
```

The dimensions' floor lives in `roast-my-code/engineering-floor.md` (boundaries, minimal diff, reader load, domain modeling, type discipline, comments, idempotency, honest tests) — check against it when marking `[x]`; an unchecked floor item is a `[ ]` with a reason, not a rubber stamp.

**The `Harness:` line is mandatory on multi-harness projects** — attribution makes per-harness quality auditable (2026-11-19 audit: 82% unattributed before the line was required; `scripts/ledger-lint.mjs` reports coverage mechanically). Single-harness projects: recommended, not required.

**The `Loaded:` and `Next:` lines are mandatory; their absence is a finding.** A domain-relevant entry without `Loaded:` is the silent-drop signal (ledger-audit M1, AGENTS.md §2); without `Next:` it strands the next session (M7, docs/chat-receipt.md rule 4). The ledger audit reports template-level omissions, so they cannot silently return.

**A repair entry carries its lesson inline, dated as the entry is** — the corrective tier (`.trust/lessons.md`, one `Lesson: root_cause = … | correction = … [YYYY-MM-DD]` line per lesson) and its reader (ledger-audit M8) are matched by that date. An undated/unrecorded lesson is a finding, not a style choice; exit codes are not progress evidence — a repair unit is complete only when the `Lesson:` line is written with the fix.

**The date header is mandatory and load-bearing.** Every entry opens with `## <YYYY-MM-DD>` — same date as its index line; the ledger audit and corrective-tier grace check (scripts/corrective-tier.mjs) read dates from that header, so a missing one is an unprovable coverage gap. The date authority is the ledger, not `.trust/index.md`.

Mark `[x]` when checked, or `[ ]` + a one-line reason when skipped. Never skip silently. The four checkboxes compose into the verdict: the entry is **loggable only when every dimension is answered** — all `[x]`, or a `[ ]` that carries its one-line reason. A self-review with any unanswered dimension is a claim, not a record.

**Recipes & Rulings** — the `Recipe:` prior-mining line and the `Ruling:` decision record live in `ledger-ops.md`. Contract: an agent-made decision gets a `Ruling:` line in the entry; one that must outlive one developer is **promoted explicitly** to a tracked artifact with user sign-off — the private ledger is never published.

## Improvement findings ledger

An improvement audit (via `roast-my-code`) may keep its working findings,
rejected candidates, folders read, baselines, and open measurements in a
private working file `.trust/findings/<run-id>.md` (gitignored like the
ledger). It is a working file, not a second memory system: when the unit
closes, summarize its decisions — survivor baseline → after, rejected and
held-back findings with reasons, open measurements — into the canonical
`.trust/progress.txt` entry. In a worktree the findings file and worktree
ledger are **provisional** until handoff; write canonical findings to the
coordinating checkout's `.trust/findings/` so they survive worktree removal.

## Recovery index

Recovery after compaction or a fresh session must not require reading every full entry. The ledger keeps a companion index at `.trust/index.md` (gitignored like the ledger, created on first entry):

- **One line per entry**: `- <YYYY-MM-DD> <open|closed> - <short title>` — the same title as the ledger entry's `### Session Summary` heading, dated, with its status (an entry whose `Next:` is not "none" is open).
- **Index-first recovery**: on resume, read the index first to see what was done and what is still open, then read only the specific ledger entries that matter. The index answers "where are we?"; the ledger answers "how exactly?".
- **Rotation trims it in lockstep**: when ledger entries rotate to the archive, their index lines rotate with them (the archive keeps full text; the index keeps only live entries).

The index is redundant by design — it can be rebuilt from the ledger at any time — but redundancy is what makes recovery cheap: a one-line scan instead of a full-ledger read. The ledger audit (scripts/ledger-audit.mjs) mechanically guards this contract's markers.

**Rotation** — the ~100 KB / ~30-day rotation contract, the archive pointer format, and the tracked-ledger + union-merge conventions live in `ledger-ops.md` (append-only is the invariant: rotation moves entries, it never drops one).

## Reflection at rotation

Rotation is the one moment the whole ledger gets read — so it is where reflection belongs. While moving entries to the archive, scan the older entries for **recurring patterns**: the same lesson hit twice, the same kind of verification skipped, the same tool failing the same way. yith-archive calls this a reflection pass (`mem::patterns`); here it is a bounded scan, not a pipeline:

- For each recurring pattern found (2+ independent entries, not the same bug retold), prepare a **candidate rule line**: what recurred, the evidence (entry dates + tags), and the proposed 1-3 line rule for the router.
- Candidates go **to the user** — recurring findings are rule-inheritance candidates (`docs/rule-inheritance.md`), and rule entry is gated and user-decided. The agent never auto-lands a router rule from its own reflection.
- Record the pass itself in the rotation entry (`Tags: rotation, reflection`), listing candidates surfaced and the user's decision on each. A pass that finds nothing says so — silence is not a scan.

## Canonical ledger & worktree handoff

Gitignored files are per-worktree: a ledger written inside a git worktree dies with `git worktree remove` (proven empirically — a fresh worktree contains no `.trust/` at all). Since `slice-it` gives every parallel writer its own worktree, a worktree-local ledger is **provisional**, never "the project ledger":

- The **canonical ledger** is the coordinating checkout's `.trust/progress.txt` — the same directory as its lessons and recipes companions. Serial work is unchanged — there, the project path IS canonical.
- Before a worktree's ticket closes, append a bounded **handoff** to the canonical ledger: ticket ID + branch/commit, files changed, verification receipts (commands + exit results), rulings, self-review verdict, and the open `Next:` line. Handoff first, then worktree removal — that order is the contract.
- Canonical path unreachable ⇒ the ticket is **not closed**: keep the provisional ledger alive and report the blocked handoff. A memory that dies with its worktree is the decision made in secret this skill exists to prevent.
- Shared research notes (`slice-it`) follow the same rule: write to the canonical `.trust/`, outside every worktree, so all writers read one copy.

Provisional logs remain useful mid-ticket (crash recovery inside the worktree); they are simply not durable. Durable = canonical. The ledger audit (scripts/ledger-audit.mjs) mechanically guards this contract's markers.

## Closing forward arrow (M7)

- **`Next: none` only when the whole thread is closed** — every close carries one concrete forward arrow (ledger-audit M7).
