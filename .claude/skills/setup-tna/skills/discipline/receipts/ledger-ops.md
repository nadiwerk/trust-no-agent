# Ship Log — ledger operations (lazy-loaded depth)

Loaded when writing recipes/rulings, rotating the ledger, or running a tracked ledger. The writer contract lives in `SKILL.md`.

## Recipes (workflow memory)

The `Recipe:` line mines the completed chain into a reusable prior: `task_type` (a category like "add-validation" — no project entities) + 2-8 generalizable steps that would apply to the same task type in any project (no task-specific names). Append each recipe to the project's private `.trust/recipes.md` (create on first entry, one `## <task_type>` section per recipe). Recipes accumulate the process data the ledger can't: the ledger is chronological, recipes are retrievable by task type. The lookup is grep on the task type — the markdown-native recall (AGENTS.md §8 lookup ladder).

The entry carries the smallest set of information required to continue correctly — the next session inherits the state of the work, not a retelling of the conversation.

## Rulings

Any architecture/scope decision the agent made on its own (not a user order) is recorded. To keep this alive instead of silently dead, the lightweight form is the default: a `Ruling:` fragment on the entry's own lines — `Ruling: <decision> — <why>` — is enough when the cost of being wrong is obvious or small. Use the full three-part form below only for weighty calls, and record it **at the time it's made**, inside the entry:

```
Ruling: <decision> — <why> — <cost if wrong>
```

A ruling recorded in conversation but absent from the ledger was made in secret — the ledger line is what makes it count. When a ruling must outlive one developer (a team repo, a shared decision), it is **promoted explicitly** — with the user's sign-off — to a tracked artifact: an ADR, a glossary term, a tracker ticket, per the memory-modes doctrine in `docs/design.md`. Never publish the private ledger itself.

## Rotation (keeping recovery cheap)

The recovery rule ("re-read the ledger") reads the whole live ledger — so the live ledger must stay small enough that the read is cheap. Append-only means **never delete history**, not keep it all in one hot file:

- When the live ledger passes ~100 KB or holds entries older than ~30 days, rotate: append the older **completed** entries — anything with an open `Next:` stays live — to `.trust/archive/YYYY-MM.txt`, and replace them in the live file with a one-line pointer: `### Archive - <month>: N entries, see .trust/archive/2026-08.txt`.
- The pointer section keeps one line per rotated entry (title + Verification + commit ref, oldest first); full text lives in the archive.
- Archives are append-only too and are read **only on demand** ("when did we fix X?") — routine recovery reads the live file only.
- Log the rotation itself as an entry (`Recipe: task_type = ledger-rotation`) so the act is part of the history it reshaped.

## Tracked ledgers (project-root convention)

The default `.trust/progress.txt` is private and gitignored — kept that way so history stays private. Some projects track a `progress.txt` at the repo root instead, so the history ships with the code. A legitimate convention — but a tracked ledger under parallel writers faces hazards a private one never does:

- **Union-merge it.** Add `progress.txt merge=union` (and `progress-archive-*.txt merge=union`) to `.gitattributes`. Two writers appending to one tracked file produce a conflict on every merge otherwise, and a manual resolve can silently drop the newest entries.
- **Keep `* text=auto eol=lf` in `.gitattributes` too.** Windows `core.autocrlf` exports CRLF shebangs (`bash\r`) into tracked shell/hook scripts that silently break on POSIX CI/deploy (measured: a production cron died to exactly this). One line in `.gitattributes` normalizes both directions.
- **After resolving a ledger conflict, grep for the newest entries' titles before committing the resolve.** Line count and file size prove nothing — a `checkout --theirs`/`--ours` pick can drop entries written minutes ago with no trace.
- **Restore/snapshot scripts must treat the ledger and its archives as append-only.** A `cp snapshot ledger` restore truncates history whenever the snapshot predates the file (measured: 53 entries deleted in one restore). Restore missing files only; on diverged content, print a `WARN` plus the exact recovery command — never overwrite.
- **A duplicate entry is a finding, not history.** Entries whose heading AND body repeat byte-for-byte are merge artifacts (measured: ~29 on a real adopter ledger after a 3-way ledger merge). `scripts/ledger-lint.mjs` reports them — deduplicate by deleting the copies, keeping the earliest position.

## Why append-only

The ledger is the anti-compaction mechanism: after a long session is compacted or a fresh session starts, reading the ledger restores the full picture. Deleting old entries destroys the only memory that survives. Keeping it under a gitignored path (`.trust/`) means the work history stays private even as the repository is shared. Rotation serves the same invariant — it moves entries between files, it never drops one.
