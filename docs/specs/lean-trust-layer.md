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

**P5 — enforcement surface meter and ceiling: shipped in v0.1.71.**
The initial audit measured 26,309 lines against a 26,313-line ceiling.
Episode capture raised the ceiling to 26,365 lines, then Droid telemetry
raised it to 26,397. At `8d95791`, `node scripts/enforcement-surface.mjs`
reports 121 scripts and 26,397 lines, exactly at the ceiling. Further
growth requires offsetting reductions or a documented baseline change.

**Documented re-pin 2026-12-26 (T4 attestation and chat-consent surface).**
The T4 work added two enforcement scripts (`t4-matrix.mjs`,
`done-gate-antigravity.mjs`) and grew the existing gate surfaces for live-host
attestation, natural-reply consent capture, denial cues, and per-harness
readiness. `node scripts/enforcement-surface.mjs` measures 130 scripts and
28,706 lines; the ceiling is re-pinned to that measurement because the
alternative would delete shipped T4 enforcement. Further growth still needs
offsetting reductions or another documented decision.

**Documented re-pin 2026-12-26 (approval revocation CLI).** Withdrawing an
unspent approval needed a canonical exit beside prepare/record/cancel, so
`action-approval.mjs` gained `revokeApproval` and `would-deny.mjs` gained
`--revoke-approval`; the same-day re-pin now measures 130 scripts and 28,752
lines. The growth is the revocation path and its fail-first tests; further
growth still needs offsetting reductions or another documented decision.

**Documented re-pin 2026-12-26 (release guard read-only fix).** Read-only
tool payloads on release paths no longer reach the release write guard, and
Droid Edit payloads carry `new_str`; `gate-veto.mjs` grew 28 lines and its
file-budget ceiling was re-pinned with the same mirrors. The re-pin now
measures 130 scripts and 28,780 lines; further growth still needs offsetting
reductions or another documented decision.

**Documented re-pin 2026-12-26 (one-step approval and relaxed wording).**
The owner removed rigid phrase rejection and the two-step approval round:
`action-approval.mjs` now records a same-turn instruction in
`.trust/tna-turn-instruction.json`, accepts approval sentences without the
old length/two-verb rejections (explicit refusals, holds, questions,
corrections and dislikes still refuse), and every adapter carries the same
rule. The file-budget ceiling is re-pinned for the core modules, the four
mirrored adapter copies and their tests; enforcement surface measures 130
scripts and 28,897 lines. Further growth still needs offsetting reductions or
another documented decision.


**Documented re-pin 2026-12-28 (action-approval removal).** The owner removed the action-approval system: `action-approval.mjs`, `would-deny.mjs`, and `release-surface.mjs` are gone, covered actions open on fresh test evidence directly, and no `PENDING APPROVAL` or natural-reply capture remains. Enforcement surface measures 132 scripts and 29,595 lines after the clean-release evidence-only hardening (content-bound evidence required, legacy timestamp-only state rejected, state writes protected, recorder accepts only self-run runner summaries); the baseline was re-pinned to hold the result. Earlier re-pin notes above are historical records of the now-removed mechanism.
