# Router details (lazy reference)

Loaded only when a task needs the long-form example or closing rationale.
The always-on rules live in `AGENTS.md` and `WORKFLOW.md`.

## Delegation prompt example

The full contract lives in `skills/engineering/make-it-so/SKILL.md`. A filled example:

```text
GOAL: verify the doctor verdict for one harness
READER: the owner reviewing a local install
ACCEPTANCE: doctor names the active layers and exit code 0
STEP BUDGET: 10 steps
RETRY CAP: 1
VERIFY: node scripts/doctor.mjs
TIMEBOX: 10 minutes
PARTIAL: report errors then stop
```

Supply sources and require a quote per claim or abstention. Give tool examples and style prohibitions.

## Reinjection and budgets

Wire `node scripts/reinject.mjs` into start/resume/compact or run manually for live Iron Laws + MANDATORY floor (`docs/installation.md`). Unresolved references degrade to plain labels unless load-bearing.

## Router rationale

Keep these two reasons behind the trimmed router wording:

- A missing `- Loaded:` line is indistinguishable from a dead skill (`ledger-audit` M1, doctor C7); the line is the audit trail, not decoration.
- Without a harness adapter proving deny → green run → allow, record the inline `Loaded:` fallback so the fallback stays countable.

## Rules are working if

Across sessions, questions precede mistakes, edits stay scoped, and claims cite fresh proof unprompted.
