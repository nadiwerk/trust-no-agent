# Mental models for agentic systems — adoption record

Date: 2026-12-05. Status: accepted as selective adoption, not as a twelve-item feature list.

Source: the user-supplied "12 Mental Models for AI Engineering & System Architecture" document. This record is the decision artifact. It is reference material, not always-on router context.

## The requirement made smaller

The source document translates ideas from games, interface design, and distributed systems into agent engineering. Literal adoption would duplicate invariants that trust-no-agent already has and would pull a harness-independent trust layer into interface decisions it does not control.

The useful core is smaller. A trust layer must make progress possible, must not call an empty validation run a success, must degrade deliberately, must make high-stakes refusals readable, and must keep trust state consistent. Those five ideas earn a place here. The rest either already exists or stays outside the trust layer.

## Adopted invariants

| Source model | Decision | Meaning inside trust-no-agent |
|---|---|---|
| Liveness | Adopt | A gate must allow progress with valid evidence, deliberately fail open or closed, or teach a working recovery door. A permanent wall is a defect, even when the refusal is secure. |
| Vacuously true | Adopt mechanically | A validator, eval, or test harness that executes zero checks must not report success. "0 failures" is not evidence when nothing ran. |
| Graceful degradation | Adopt as explicit architecture | Every trust layer names its degradation mode: fail open, fail closed, inert, or fallback. The mode is a design decision, never an accident of a missing hook or payload. |
| Hitstop, impact frame, and information scent | Merge and adopt as critical signal clarity | A high-stakes denial or approval must be unmistakable and must name the exact recovery door. Detail that is not needed for the decision stays behind verbose output or progressive disclosure. |
| Linearizability | Adopt as vocabulary | After trust state changes, later reads must see that state. Canonical ledger entries, append-only position, and fresh evidence state already implement the principle. |

## Narrow or existing adoption

| Source model | Decision | Boundary |
|---|---|---|
| Coyote time | Already embodied, no timed grace on gates | Undo, retreat planning, dry runs, and non-destructive staging provide recovery. Security gates do not gain a timed ambiguity window. |
| Perceived latency | Narrow adoption | Long verification chains may emit concise progress or heartbeat output. Cosmetic activity noise is rejected. |
| Progressive disclosure | Already embodied | Lazy skills, compressed flags, and context budgeting already keep depth out of the standing context. |
| Deadlock freedom | Already embodied for current scope | Ticket dependency validation, bounded repair loops, worktree isolation, and automation scope prevent the current deadlock classes. Runtime multi-agent orchestration can revisit the model when that system exists. |

## Rejected for trust-critical state

Optimistic UI is rejected for trust-critical state. trust-no-agent's core rule is the opposite: do not present success before verification. Optimistic updates may be acceptable in cosmetic interface state outside the trust layer, but they must never represent a receipt, a test result, a commit gate, a ledger write, or an irreversible action.

## Operational consequences

1. A denial that cannot tell the user how to proceed is a wall. Treat it as a defect.
2. A zero-check success is a failure. Prefer a loud error over a clean but empty pass.
3. A missing adapter, hook event, or payload must have a named degradation mode.
4. High-stakes refusals must name an executable recovery path, not only the rule that fired.
5. Trust state needs one canonical writer or a documented promotion path. Later reads must not depend on stale working memory.

The live cross-workflow closeout supplied evidence for these rules. Scenario 16 showed that a correct denial still left a foreign workflow searching through source when the message did not name `record-test-evidence.mjs --run`. Scenario 15 showed that automatic evidence capture can be inert when the harness does not deliver `PostToolUse`; the explicit recorder is the fallback path, not an optional extra.
