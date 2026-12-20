# Context baseline — 2026-12-20

Measured by `node scripts/context-budget.mjs --report`. Estimator: chars/4,
the same coarse convention as `file-budget` and `agents-size`; this is not a
tokenizer count.

| Component | Chars | What it contains |
|---|---:|---|
| Router | 9894 | `AGENTS.md` + `WORKFLOW.md` |
| Skills | 1790 | names + frontmatter descriptions for the 10 top-level skills |
| Floor | 1564 | `buildReinject` output (Iron Laws + MANDATORY) |
| **Total** | **13248** | ~3312 estimated tokens |

The total is deliberately conservative: the floor is counted even when a
harness injects it only after compaction. The baseline pins every component,
so a shrink in the router cannot hide growth in the skill registry. Re-pin only
with a deliberate diff review.

Compared with 64b5388, the standing estimate fell from 18,673 to 13,248
characters. The three mandatory skill entry files (not always loaded) fell
from 25,901 to 13,409 characters, including frontmatter. Conditional reference
reads cost extra. The context suite separately caps these at 14,400 and
16,000 characters. The four Iron Laws and mandatory reinjection remain intact.

## Droid Read benchmark

Run `node evals/agentic/bench-hooks.mjs` on a quiet machine. On this Linux
host (Node 20.20.2), 21 sequential Read events with fresh processes per hook
measured the following. Both rows use the same benchmark, before and after
combining the two PreToolUse commands. No model or network is involved.

| Manifest | Processes/Read | First ms | Median ms | P95 ms | Max ms |
|---|---:|---:|---:|---:|---:|
| 64b5388 | 3 | 232 | 227 | 282 | 305 |
| Combined | 2 | 210 | 153 | 191 | 210 |

This measures serial command time, not host scheduling or interaction latency.
The pre-tool entry checks churn before spending approval; a review denial
requires a retry that still faces the normal evidence and approval gates.
Post-tool recording is unchanged. Other harnesses keep their own dispatch.

Historical arm artifacts measured the earlier skill text. Do not attribute
their pass rates or costs to these shorter instructions. Compare both versions
on matched cases, model and trial count before claiming a per-pass saving.

Harness-owned and therefore documented, not gated here: cache hit ratio, effort
level, compaction/clear policy, MCP deferral, and actual billable tokens. Those
are reported when the harness exposes them; the gate only owns what the repo
can measure from its own files.
