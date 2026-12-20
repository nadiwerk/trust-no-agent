# Lean trust layer

Baseline: 64b5388. Measure source characters, not billed tokens. Reject
savings that weaken mandatory routing, approvals, evidence or recovery.

| Ticket | Acceptance | Verify |
|---|---|---|
| P0 | Initial context ≤14,400 chars, three mandatory bodies ≤16,000 chars; report fresh process costs separately | `node scripts/context-budget.test.mjs` |
| P1a | Audit mentions stay quiet; explicit installation and slash commands still route | `node scripts/skill-matcher.test.mjs` |
| P1b | Droid Read starts ≤2 commands; preserve delegation, command evidence and both commit vetoes | `node scripts/gate-hook-fastpath.test.mjs` and `node scripts/roast-first.test.mjs` |
| P2 | Keep mandatory procedures in core, move conditional material to shipped references; no weakening of existing checks | `node scripts/eval.mjs` and `node scripts/sync-payloads.mjs` |

No live billing, distribution changes or persistent services. A 15% reduction
in tokens per combined pass needs a separate authorized matched-model study
with independent outcome and process checks; local counters cannot prove it.
