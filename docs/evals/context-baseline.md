# Context baseline — 2026-12-19

Measured by `node scripts/context-budget.mjs --report`. Estimator: chars/4,
the same coarse convention as `file-budget` and `agents-size`; this is not a
tokenizer count.

| Component | Chars | What it contains |
|---|---:|---|
| Router | 15319 | `AGENTS.md` + `WORKFLOW.md` |
| Skills | 1790 | names + frontmatter descriptions for the 10 top-level skills |
| Floor | 1564 | `buildReinject` output (Iron Laws + MANDATORY) |
| **Total** | **18673** | ~4668 estimated tokens |

The total is deliberately conservative: the floor is counted even when a
harness injects it only after compaction. The baseline pins every component,
so a shrink in the router cannot hide growth in the skill registry. Re-pin only
with a deliberate diff review.

This baseline was re-pinned during P0 after the brief-contract and one-task
router lines were added; the diff was reviewed as deliberate growth, not a
silent drift.

Harness-owned and therefore documented, not gated here: cache hit ratio, effort
level, compaction/clear policy, MCP deferral, and actual billable tokens. Those
are reported when the harness exposes them; the gate only owns what the repo
can measure from its own files.
