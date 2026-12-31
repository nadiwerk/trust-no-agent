# Skill use cases

Every skill has one page: what it's for, 2-3 concrete scenarios, a sample moment, and how it chains into the rest of the workflow.

## The chain

```
breakpoint → slice-it → make-it-so → roast-my-code → receipts
```

Classify sits before the chain (the router decision, WORKFLOW.md rule 2 — not a stage).

Bug path: `root-cause` → `expect-fail` → fix → `receipts` (verify + ledger close)

## Pages

### Engineering

| Skill | One-line pitch | Page |
|---|---|---|
| `breakpoint` | The agent interviews you before it's allowed to act | [breakpoint.md](breakpoint.md) |
| `make-it-so` | Build test-first at agreed seams, bounded repair loop | [make-it-so.md](make-it-so.md) |
| `expect-fail` | No production code without a failing test first | [expect-fail.md](expect-fail.md) |
| `root-cause` | No fixes without root-cause investigation first | [root-cause.md](root-cause.md) |
| `roast-my-code` | Three-axis review: Standards, Spec, Security | [roast-my-code.md](roast-my-code.md) |
| `pr-flow` | PR lifecycle — open, review, watch, merge, each verified | [pr-flow.md](pr-flow.md) |
| `slice-it` | Split proposal before full/loop work — ticket → branch → worktree → PR → cleanup | [slice-it.md](slice-it.md) |

### Discipline

| Skill | One-line pitch | Page |
|---|---|---|
| `receipts` | No "done" claim without fresh verification evidence | [receipts.md](receipts.md) |
| `no-thanks` | Receive review feedback with rigor — never "thanks" | [no-thanks.md](no-thanks.md) |

### Meta

| Skill | One-line pitch | Page |
|---|---|---|
| `setup-tna` | One chat command onboards the framework — router, consent, mapping, proof | [setup-tna.md](setup-tna.md) |

## Which entry point do I start at?

- **Starting a big feature** → `breakpoint` (its recording variant writes ADRs/glossary as decisions land — same gate, extra paperwork)
- **Spec ready, need tickets** → `slice-it` (its decomposition depth owns the spec gate and ticket graph)
- **Tickets approved, time to build** → `make-it-so`
- **Something is broken** → `root-cause`
- **Existing code needs a broad improvement pass** → `roast-my-code` (read-only audit) then `make-it-so` (apply after sign-off)
- **Agent just said "done"** → `receipts`
- **Review feedback just arrived** → `no-thanks`
