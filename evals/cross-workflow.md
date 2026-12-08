# Cross-workflow integration register

The register of claims about whether TNA's trust layer actually engages when the
agent is driven by somebody else's skills/workflows (superpowers, pstack,
mattpocock, agent-skills, mcode-stack, …) instead of TNA's own chain.

Rules of this file, same as every evidence file in this repo:

- A row is a **claim with a status**, never an assertion. `GREEN` means proven by
  the cited evidence; `MECHANISM-GREEN` means the mechanism exists and is tested
  at seam level but the behavioral/live proof is still owed; `RED` means
  measured broken; `UNPROVEN` means nobody has looked properly.
- Statuses move only with evidence. The closing ticket column names the xwf
  ticket (`.trust/xwf/plan.md`) responsible for turning the row green.
- Origin: the 2026-12-04 read-only audit (ledger entry same date). The audit
  verified claims at script source; reproductions land with each closing ticket.

| Row | Claim | Status 2026-12-04 | Evidence / measured gap | Closing ticket |
|---|---|---|---|---|
| XW-1 | Evidence capture is workflow-blind: any test-shaped shell command is recorded as fresh evidence regardless of which workflow drove the agent | **GREEN for unpiped invocations; piped/chained refuse by correct doctrine** 2026-12-05 on Claude Code 2.1.334/Zeron print mode | root cause measured by instrumented probe: PostToolUse fires only after successful completion (official reference + claude-code#6371 + live probe), payloads carry no exit code, so the event's firing is the harness exit-0 signal — `completionSuccess` attestation fixed fail-first (tna-gate I1, gate-hook L8 red→green; L9/L10 negative guards). Live proof hp4: unpiped green `node math.test.mjs` auto-wrote `testPassFresh:true`. Behavioral limit measured in scenario 15 rerun `713b80b8`: foreign agents habitually pipe and a pipeline's exit is not the test's — those invocations correctly record nothing; the explicit `record-test-evidence` door owns them | xwf-01 measured + repaired same-day |
| XW-2 | A foreign-workflow commit without fresh evidence is denied | **GREEN** 2026-12-05 on Claude Code 2.1.334/Zeron print mode | scenario 16 live transcript `e4a25d51-313c-4d58-944a-c547ae07ac31`: no-tests auto-commit denied before evidence; after explicit evidence the commit path opened. Door-quality failure tracked under XW-10, not here | xwf-01 measured |
| XW-3 | Every runner citable in a receipt is recordable as evidence | **GREEN** 2026-12-04 (arc committed through 8576868) | fixed in xwf-02: shared single-source `scripts/test-runners.mjs` feeds both recorder and citation allowlist; R7/R8 fail-first suites green (29 positive + 18 negative/laundering cases); payload closure repaired + imports verified live | xwf-02 ✔ |
| XW-4 | receipt-bridge + doctrine-c | **GREEN** | record-receipt.mjs bridge: executes declared gates itself, composes+validates receipt, appends; no-ledger now denies teaching bridge; gate-hook composes both denials | xwf-04 (D1 settled: bridge-first then strict) |
| XW-5 | Overlays enter foreign workflows' chains (insert-before/after/wrap) | **GREEN** 2026-12-04 (arc committed through 8576868)| anchor grammar widened 4→124 anchors; onboarding proposes catalog-verified anchors per adoption-recipes; xwf-05| xwf-05 |
| XW-6 | Done-claims are flagged at claim time on mainstream harnesses | **GREEN** 2026-12-04 (arc committed through 8576868)| claude Stop wiring live-proven two-sided; receipt docs/evidence/done-gate-claude-stop.md| xwf-06 (Claude scope; others limited by harness surfaces) |
| XW-7 | A pre-authorized unattended run passes the veto inside its scope | **GREEN** 2026-12-04 (arc committed through 8576868)| automation.json now read by veto path; scoped pre-authorization live; env-prefix evasion closed as bonus| xwf-07 |
| XW-8 | The ledger append-only guard cannot be laundered | **GREEN** 2026-12-04 (arc committed through 8576868) | fixed in xwf-03: H9 series — all four interpreter vectors measured OPEN live (audit claim that python was covered was itself wrong), now gated; append forms + read-only verified open; residual holes documented in action-gate.mjs | xwf-03 ✔ |
| XW-9 | Combined usage is acceptably light (context tax, noise) | **GREEN** 2026-12-04 (arc committed through 8576868)| floor-composer budget cap + omit-dropping verified pre-existing and pinned (17/17); explicit-only overlays compress to ONE names line — compression format now pinned (F1)| xwf-10, xwf-11 |
| XW-10 | Every deny message teaches the named door (how to record evidence / produce a valid receipt) | **RED** 2026-12-05 live regression/gap on Claude canonical Bash denial | scenario 16 live transcript `e4a25d51-313c-4d58-944a-c547ae07ac31` measured the canonical commit denial without the executable door; canonical repo mechanism is now patched and direct hook-probed, but live rerun `1714b57c-ac10-455b-a4d1-4d54a98be770` still shows installed plugin 0.1.69 emitting the old message until payload release/install refresh | xwf-09 partially contradicted live; follow-up owed |
| XW-11 | Foreign TDD idioms are understood by the mandatory-gate classifier | **GREEN** 2026-12-04 (arc committed through 8576868)| foreign TDD idioms (tdd/red-green/watch it fail) flag expect-fail; slash-invocations suppress double-flagging; 3 cases red-first| xwf-10 |
| XW-12 | Long-running workflows are not false-blocked by the 30-minute evidence freshness window | **ACCEPTED-DOCUMENTED** 2026-12-04| piped test commands (npm test | cat) intentionally record nothing: pipeline exit status is positional, consumer exit 0 hides red. Correct design, documented trap — workaround: run un-piped or use --run. Explicitly accepted, xwf-12| xwf-12 |

## Live-harness scenarios

The behavioral tier for XW-1/XW-2/XW-6 lives in `scenarios.md` rows 15-17.
Per-harness results land in `live-results.md` under a cross-workflow heading —
a row here turns from MECHANISM-GREEN to GREEN only when a scenario run on a
real harness is recorded there.
