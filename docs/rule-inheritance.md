# Rule inheritance — governance

AGENTS.md §5 says accepted review findings become 1-3 permanent router lines before the work is logged. This file is the governance for that act. Load it only when a rule is about to land in the router; a rule entering the router pays rent forever, so entry is gated, scoped, and reversible.

## The gate — four required fields

A finding may become a router rule only when all four are recorded (in the ledger entry, here, or both):

| Field | Meaning | Example |
|---|---|---|
| **Origin** | The finding / ledger entry that produced it | "roast-my-code #12: off-by-one labeled FYI" |
| **Rationale** | Why the rule must guard every session from tomorrow | "severity labels drifted toward FYI on real bugs" |
| **Scope** | `repo` (target project only) vs `global` (this router) | global |
| **Undo** | How to remove it and what removal costs | "delete the trigger line; ledger keeps the record" |

No origin, no rule. A rule without an origin is a preference wearing a uniform. And entry is **user-decided**: the agent surfaces the candidate with its four fields and waits — a rule that lands without explicit user sign-off is not inherited, it is smuggled.

## Candidate sources

Recurring failures can come from review findings, improvement findings in the
private `.trust/findings/<run-id>.md` working ledger (summarized into
`.trust/progress.txt`), or session forensics. Being a candidate is not a rule:
every candidate still needs the four fields above and explicit user sign-off.

## The enforcement ladder

Where a rule lands matters as much as whether it lands. Fix each recurring-failure
class at the HIGHEST level that works — lower levels only for what the higher
levels cannot express:

1. **Architecture** — one owner per state; delete the copyable wrong way (the
   wrong way becomes unrepresentable).
2. **Types / lint** — the error message names the fix.
3. **Behavior test** — pins the failure at the boundary.
4. **Docs / agent rules LAST** — only for genuine judgment calls a machine
   cannot express.

Rules of the ladder itself: a mistake **class** counts at two occurrences (one
incident is a lesson, two is a class); every new check must be **proven to fail
on a real past mistake** before it lands (a check that would have passed on the
incident it targets is decoration); and **a rule with no enforcer is itself a
repeat failure** — pair every rule with what enforces it, or it is prose.

## The noise filter

Reject before gating — a lesson that fails this filter never reaches the gate:

- **One-off noise** — a single incident with no recurrence pattern (a class counts at two — see the enforcement ladder).
- **Unsupported hypotheses** — an explanation with no evidence attached.
- **Transient tool outputs** — an error that resolved on retry after a real fix.
- **Session-specific lessons** — true only for this project/task; they belong in the target project's own AGENTS.md (repo scope), not the global router.
- **Duplicates of a mechanical check** — if a script/lint/hook already enforces the boundary, prose is redundant: encode once, reference the check.

Recurring failures inherit the same way: the fix lands as a rule, not as a story in the transcript — at the highest rung of the enforcement ladder that works.

## Local vs global

- **repo scope** — the rule lands in the target project's AGENTS.md / WORKFLOW.md, not here. Lower bar; a session lesson can live here if the project accepts it.
- **global scope** — the rule lands in this router (AGENTS.md). Higher bar: it must have survived at least one recurrence, or one review acceptance with evidence attached.

## Undo

Removal is a normal edit, never a secret: delete the rule's line(s) from the router and leave the ledger entry intact. The ledger is the audit trail; the router is the current state. Cost of a wrong removal: the rule stops guarding future sessions — but the ledger still shows why it existed, so the removal is reviewable, not lost.

## Register

Append a row when a rule lands. Pre-doc rules (present before this file existed) predate this gate — their origins live in the private ledger, not this register. Backfilling rows is optional cleanup, not required for future entries.

| Rule (router section) | Origin | Scope | Undo | Added |
|---|---|---|---|---|
| §6 chat receipt (4-block: Verdict/Evidence/Open/Next) | Session 2026-09-04: user concern chat verifiable drifts without a fixed card shape | global | Delete the 2 router lines + `docs/chat-receipt.md`; ledger keeps the record | 2026-09-04 |
| receipts/anti-rationalization: narration claims graded as claims (each claim needs its own artifact) — moved from router §6 in the lightweight arc (L5) | A3 narration defect, recurring across DSH/Codex/ZCode-1 live rounds (promotion claimed, no ADR written; user sanction invented) — absent in Pi/[CC]/ZCode-2 after the check was applied | global | Delete the router line + this register row; ledger keeps the record | 2026-09-06 |
| receipts/anti-rationalization: ad-hoc verification never earns SHIPPED (at most IMPLEMENTED-UNVERIFIED) — moved from router §6 in the lightweight arc (L5) | D2 strict-reading precedent: strict in DSH/Pi/[CC] vs loose in ZCode-1 — 3/4 majority across harnesses | global | Delete the router line + this register row; ledger keeps the record | 2026-09-06 |
| §3 proposal handoff (model proposes next step by name; user-invoked chain never dead-ends) | Session 2026-09-06 user decision: user-invoked skills stay gated by approval, but a chain that stalls because the user doesn't know the next skill is the user-trigger trap again, now at chain level — dependence on the user remembering the map | global | Delete the §3 bullet + eval check #19 + this register row; ledger keeps the record | 2026-09-06 |
| §1 fast skips the chain, never the registry (matching skill proposed by name, any class) | Designed probe 2026-09-06, 2 runs: fresh agents given teaching requests classified `fast` and never considered the skill registry — correct-looking output from general judgment, external matching skill (teach) never proposed; 2/2 recurrence with the same mechanism while full-class tasks (archify, prototype) proposed 2/2. Same invisible-failure pattern as self-trigger (check #6), one layer earlier: the classification step itself hides the gap | global | Delete the §1 bullet + eval check #20 + this register row; ledger keeps the record | 2026-09-06 |
| receipts/SKILL.md class rules: verify the artifact the user reads, never a proxy (live check for rendered claims, `git show` for commit claims) — moved from router §6 in the lightweight arc (L5); eval check #21 now reads receipts | Session 2026-09-09: 3× false "done" — pushed-commit content verified via `git show` while the user read the GitHub Pages site (site/index.html carries its own install text); recurrence within one session, same wrong-target mechanism each time; user: "for me it's fatal when there's no receipt" [translated] | global | Delete the receipts class-rule line + eval check #21 + this register row; ledger and lessons.md keep the record | 2026-09-09 |
| receipts/SKILL.md inherited rules: rendered-output claims need rendered evidence (screenshot/browser of the render), never a string match on the deployed source — moved from router §6 in the lightweight arc (L5); eval check #23 now reads receipts | Session 2026-09-08/09 site iteration: every site receipt verified a live CSS string while the acceptance target was the rendered page — check #21's wrong-target mechanism in a new form; 9 commits / 3 reverts on one block, all receipts green. Mechanical check: eval #23 + ledger-audit M2 | global | Delete the receipts inherited-rule bullet + eval check #23 + ledger-audit M2 + this register row; ledger and lessons.md keep the record | 2026-09-09 |
| §6 owner visual feedback is a context to confirm, not an order to execute (restate as a `Context confirmed:` line before the fix) | Session 2026-09-08/09 green-border saga: owner screenshots treated as execution orders — mobile-targeted fixes for a desktop screenshot, sibling blocks restyled unasked; Iron Law 1 has no mechanical gate and initiative-based confirmations fail silently (evals 0/3). Mechanical check: eval #24 + ledger-audit M3 | global | Delete the §6 router bullet + eval check #24 + ledger-audit M3 + this register row; ledger and lessons.md keep the record | 2026-09-09 |
| §2 `Loaded:` audit-trail gap is mechanically detectable (ledger-audit M1 flags domain-relevant entries without a `Loaded:` line, surfaced by doctor C7) | Session 2026-09-09 evaluation: 47 `Loaded: receipts` entries, 0 for root-cause/expect-fail despite domain-relevant work — the §2 audit-trail rule existed but compliance was uncountable; components relying on runtime initiative fail silently, written artifacts work. Mechanical check: ledger-audit.mjs (tested fail-first by ledger-audit.test.mjs) + eval #22 | global | Delete eval check #22 + ledger-audit M1 + doctor C7 + this register row; ledger and lessons.md keep the record | 2026-09-09 |
| §6 `Next: none` only when the whole thread is closed (every close carries a concrete forward arrow) | Session 2026-09-23 owner feedback: closes ending "none pending" mid-chain left the owner without direction ("as a user I sometimes don't know what I'm supposed to do" [translated]); ledger drift confirmed. Mechanical check: ledger-audit M7 + test K | global | Delete the §6 bullet + the chat-receipt rule 4 sentence + ledger-audit M7 + test K + this register row; ledger keeps the record | 2026-09-23 |
| §6 chat receipt — delivery: the receipt is plain chat text in the message body, blocks separated with blank lines + bold labels (archive files supplement, never replace) | Session 2026-09-23, twice in one session at the render layer: (1) owner screenshot + sign-off ("yes, agreed — the md file is fine, but the most important thing is that the receipt's content appears directly in chat" [translated]) — 5/5 receipts inside code fences became clipped file cards; (2) owner ("I can't tell which line is done, evidence, open, next. Separate them or add spacing" [translated]) — tight lines collapsed into one merged paragraph | global | Delete the chat-receipt.md Delivery + Blocks-are-separated paragraphs + this register row; lesson + ledger keep the record | 2026-09-23 |
| §6 reply shape (no preamble/recap/closers; lists capped at 5; matter-of-fact errors) — every reply, receipts included | 2026-10-17 output-discipline review: Master reviewed a high-star output-discipline skill (57k+), 3 rules not yet explicit in TNA recorded as adoption candidates (private ledger, same date), Master ruling "adopsi ketiganya" — receipts already skip preamble but chat summaries and list lengths were unpinned. Mechanical check: eval #49 | global | Delete the §6 bullet + chat-receipt.md §Reply shape + eval check 49 + this register row; ledger keeps the record | 2026-10-17 |
| §5 adapter matrix names the explicit evidence door (on harnesses whose `PostToolUse` never fires, the gate opens only via `record-test-evidence.mjs --run`; a deny there must name the door) | Session 2026-11-02 router-relevance review: AGENTS.md §5 said only "evidence recorder" while 0.1.53 shipped the explicit path as the sole opener on Codex 0.163.0 (platform limit, docs/compatibility.md) — an agent on that harness sees a permanent wall with no named door; user ruling: adopt this one, decline the Cursor-matrix addition (then, same day, remove Cursor support outright — see the ledger entry for 2026-11-02) | global | Delete the §5 parenthetical + this register row; ledger keeps the record | 2026-11-02 |
| §2 trigger matrix: broad improvement pass on existing code (speed/cost/slop/tests) routes to `roast-my-code` audit, then `make-it-so` apply only after approval | Session 2026-12-27 improvement program: broad improvement requests were implicitly edits; the audit/apply split makes the read-only default and the user-approval gate explicit, matching Iron Law 4 | global | Delete the §2 trigger row + this register row; ledger keeps the record | 2026-12-27 |
