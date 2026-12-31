# WORKFLOW.md — core rules

Non-negotiable. Procedure detail lives in AGENTS.md and the skills.

## The four principles

1. **Surface assumptions before building.** Resolve ambiguity and name alternative readings before coding.
2. **Simplicity first.** Solve today's problem; no speculative abstractions.
3. **Surgical changes.** Match local style, no drive-by edits. Remove only orphans your change created; report pre-existing dead code.
4. **Verifiable goals.** Specify observable results and a check per step; reproduce bugs before fixing. For improvement work, state the baseline metric and conditions before editing, then prove the after measurement — a green suite alone proves correctness, not improvement.

## Rules

1. **Classify first** (`AGENTS.md` §1). `fast`: at a glance; `full`: todos + proof; `loop`: verify every stage. Always check the registry and await approval for matches.

2. **Large features run the canonical chain** (at least 2 of: 3+ files, >30 min, new logic). No coding before spec & tickets exist:

   ```
   breakpoint → slice-it → make-it-so → roast-my-code → receipts
   ```

   Placement: classify sits before the chain; `fast`/`full` skip it. Recording is a breakpoint variant, not a separate skill: record ADRs/glossary as decisions land.

3. **The four Iron Laws**:
   - No acting until the user confirms shared understanding.
   - No production code without a failing test first.
   - No completion claims without fresh verification evidence; an improvement claim (faster, cheaper, fewer lines/queries, more bugs caught) also needs a measured baseline → after.
   - No expensive, irreversible, or shared-system action (commit, push, publish, delete, destructive migration) without the user's explicit sign-off. The agent proposes; the user authorizes. The dry-run form for this gate — proposed action, predicted effects, irreversibility rubric, hard-cap rule — lives in `make-it-so`'s Dry-run gate section.

4. **Facts are the agent's, decisions are the user's.** Log agent decisions as `Ruling:`. Never self-authorize Iron Law 4.

5. **Every subagent prompt** requires repo rules + 6 sections and §5 contracts. Verify reports independently; promote accepted findings to gated, reversible router rules.

6. **Log hard rule**: append each completed unit to the private ledger before the next (`AGENTS.md` §7).

7. **Recovery**: after a pause reread todos, ledger, WORKFLOW.md and AGENTS.md; state the next step.

8. **Verification is honest**: one gate and receipt per claim; tests prove only what they check; limits mean stop, not success. Before retry classify missing capability, wrong instruction, environment, or context gap; fix the class and prove a change first.

9. **Session hygiene**: cut near 3 hours or 150 messages. On stalled retries/timeouts stop delegation, record state, resume fresh via rule 7.
