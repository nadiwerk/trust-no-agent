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

## Closure (2026-12-20)

**P3 — payload audit: closed as a documented decision.** All 8 payload roots
are referenced by their loaders: `NESTED_PAYLOAD_CANDIDATES` in
`scripts/onboarding.mjs` declares `.agents/skills/setup-tna`,
`.claude/...`, `.opencode/...`, `copilot/.agents/...` and `skills/setup-tna`;
`payloadShapeComplete` requires skills/discipline, skills/veto-hooks and
scripts/onboarding.mjs; the `plugin.json` manifests for claude/codex/copilot
declare their skills/hooks; `sync-payloads --list` confirms zero drift.
The ~88% duplication between mirrors is the distribution contract — each
installation must be standalone — not waste. Nothing was deleted.

**P4 — ledger overwrite detection target-bound: shipped in v0.1.71.** Verified
live on this branch: `node scripts/receipt-enforcement.test.mjs` passes, which
proves the target-bound veto of ledger edits.

**P5 — enforcement surface meter and ceiling: shipped in v0.1.71.** Verified
live: `node scripts/enforcement-surface.mjs` passes at 26,309 of 26,313
pinned lines; growth beyond the ceiling requires a re-pin with a stated
reason. The meter suggestion (−4 lines) was declined rather than re-pinned:
the ceiling is a guard, not a target.
