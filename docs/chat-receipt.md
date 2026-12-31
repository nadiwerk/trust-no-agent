# Chat receipt — the one-screen card that closes every verifiable unit

Every verifiable unit closes in chat with these 4 blocks, in this order. Chat = live evidence (run fresh THIS message); files = archive. The ledger/tickets quote the run — they never replace it.

**Delivery: the receipt is plain chat text in the message body** — its content must appear in chat itself, readable without opening or scrolling anything (owner: "the most important thing is that the receipt's content appears directly in chat" [translated]). Never wrap it in a fenced code block: chat UIs render a fence as a clipped, scrollable file card, which defeats the skim test below. Archive files (ledger entries, `evidence.md`) are fine — they supplement the in-chat receipt, never replace it.

**Blocks are separated, not run together** — each block starts its own paragraph (a blank line between blocks) with a bold lead: the verdict line bold as a whole, `Evidence:`, `Open:`, `Next:` bolded as labels. Markdown chat renderers collapse single newlines into one merged paragraph, so four tight lines arrive as one unreadable lump (owner, 2026-09-23: "I can't tell which line is done, evidence, open, next. Separate them or add spacing so it reads" [translated]). Spacing is the skim test's rendering prerequisite.

## Shape

```md
**<✅ DONE | ❌ NOT done> <ticket-id> — <short title> | <command>: <result + exit>**

**Evidence:** <pre-impl FAIL> → <post-impl PASS> | <ACs satisfied>

**Open:** <what was not proven, or "none">

**Next:** <one action / none> — <archive location>
```

The four block labels — **Verdict, Evidence, Open, Next** — are fixed
English tokens: they are the contract's names, never translated, so every
receipt is skimmable by the same shapes regardless of the language around
them. The body text of each block follows the user's language (an
Indonesian body under English labels is the intended form, not a defect).
Never append a translation in parentheses to any label (no "Bukti
(Evidence)") — the label is the label, written exactly like this.

The chat receipt is exactly these four blocks. The five boolean evidence
lines (`constraints satisfied`, `evidence fresh`, `scope held`, `subject
verified`, `fail-first proven`) belong only to the enforced ledger receipt
below; never paste them into chat.

## Block rules

1. **Verdict** — first line = verdict + exit code. The result is known without scrolling.
2. **Evidence** — verbatim output pasted in chat, not "see file X". For behavioral units (code change, test), the fail-first cycle must be visible (FAIL before, PASS after). For non-behavioral units (docs, config, typo) that honestly have no pre-impl FAIL: fill with existence evidence or the relevant verification exit code; never invent a FAIL to fill the template.
3. **Labeled claims** — every prose claim carries its evidence or its label (measured / inferred / guess) in the same sentence: "measured: 38/38 gates green", "inferred: the drift came from the rebase". An unlabeled assertion is an opinion wearing a receipt's clothes.
4. **Open** — every receipt states what remains unproven (e.g. browser check with real data). Never empty unless it says "none".
5. **Next** — the smallest next action + archive location. A receipt missing any block is a partial receipt: it proves nothing. An action is concrete or it is not a Next: "want me to X?" is a hanging offer, not an action — either do X (when it needs no approval) or name the single thing the reader does/decides. `none` is a value, not an absence: it means the whole thread is closed and nothing waits anywhere — never "this unit is done while the next one sits".
6. **Skim test** — the receipt is built to be read at a skim: a reader who reads only the first line and the last line must know (a) what just happened (verdict + verification result) and (b) what happens next (one concrete action). Check both lines before sending; if either fails, the receipt is rewritten, not annotated.

## The clean-pass short form (lightweight-tna L6)

When the pass is clean — no deviation occurred, Open is honestly `none`, and the evidence is one allowlisted command whose result fits a line — the receipt may compress to a single line instead of the four blocks:

```md
**<✅ DONE> <unit> — <command>: <result + exit>** — archive: <ledger/specimen location>
```

The compression is a privilege of cleanliness, never a default. Any of these forces the full 4-block, no exceptions: a deviation anywhere in the unit, a non-empty Open, a behavioral fail-first cycle the reader must see (FAIL before / PASS after), or evidence that needs more than one command. A compressed receipt with anything hidden is a partial receipt: it proves nothing.

## Length budget (the skim test's teeth)

The skim test failed in practice (2026-09-12, chain-closing receipt): completeness pressure from `receipts` outranked readability, and the reader got a wall of internal terminology with the decision buried in the last paragraph. The rules above govern *what* a receipt contains; this budget governs *how much* — because a receipt the user will not read proves nothing to anyone:

- **Verdict line:** one sentence, plain language, no internal skill/criterion names (AC3, C5, Iron Law 4 mean nothing to a skimming reader).
- **Evidence:** at most ~5 lines. Quote the single most load-bearing output; everything else lives in the ledger/archive and is pointed to, not pasted. Detail is not truncated — it is *relocated*.
- **Open:** at most 3 items, each in one plain sentence.
- **Next:** one concrete action, one sentence.
- **Audience rule:** write for the user who was away from the screen, not for the agent who did the work. Internal vocabulary (ticket IDs, check numbers, severity labels) stays in the ledger entry; the chat receipt carries the outcome in the user's terms.

The four-block shape is mandatory; this budget binds its size. A receipt over budget is not "more thorough" — it is a partial receipt wearing extra words, and it is rewritten, not annotated.

## Reply shape (every reply, not just receipts)

The receipt is the floor, not the ceiling — the same discipline governs the whole message:

1. **No preamble. No recap. No closers.** Open with the answer or the next action — never a "Great question!" opener; never restate what the previous message already established; never close with "Hope this helps!" or a hanging offer. The Next line is the close.
2. **Cap lists to 5 items.** A longer list splits into ranked groups ("do now" vs "later", "must" vs "nice to have") — five ranked items beat ten scattered ones.
3. **Matter-of-fact errors.** An error is stated plainly: what failed, the evidence, the next step. No apologizing openers ("Unfortunately..."), no softening that buries the failure — an error dressed up is an error hidden.

## Example

```md
**✅ DONE T01-login-guard | tsc EXIT 0; vitest 1/1**

**Evidence:** pre-impl FAIL (500) → post-impl PASS (401) | AC1 ✔

**Open:** browser check with real data

**Next:** proceed to T02 — ledger `.trust/progress.txt` updated
```

## Source per block

| Block | Source skill |
|---|---|
| Verdict | `receipts` — verdict + cited gate result |
| Evidence | `expect-fail` + `make-it-so` repair receipt |
| Open | `receipts` gate semantics |
| Next + archive | `receipts` ledger close (ACs quoted from the spec export) |

## The enforced shape (validator-backed)

The four blocks above are the chat shape; the ledger's receipts carry the enforced shape — the five booleans each with their own evidence line (`scripts/receipt-enforcement.mjs`, eval check 45): a blanket "all five hold" is not a verdict. The template and the rules the validator enforces (the repo-gate allowlist for cited commands, the fast one-line receipt, the 14-day staleness window with re-verification before gating, and the commit veto on a receipt-less newest entry) live in the `receipts` skill — this doc is the chat-side shape, that skill is the enforced ledger-side shape.

**The receipt bridge.** `node scripts/record-receipt.mjs --claim "<what changed>" --run "<declared gate>" [--loaded "expect-fail, receipts"] [--doctor]` re-executes each declared gate itself, validates the composed receipt, and appends it to the project ledger. Omit `--loaded` when no skill applies: the entry records `- Loaded: (not recorded)` rather than claiming a skill loaded. `--doctor` runs the project doctor before the append and refuses closure on drift.
