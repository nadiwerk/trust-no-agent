---
name: roast-my-code
description: "Use when a branch or PR is reviewed, review changes, broad improvement pass, make app faster, cut cost, remove slop, audit quality, slow/flaky tests."
---

# Roast My Code

A diff reviewed by one reader is a diff reviewed by one pair of assumptions.
Whatever that reader habitually checks gets checked; whatever they habitually
skip stays hidden — and every author knows their own habits least. This skill
sends the diff past three readers who cannot see each other work, then lays
their reports side by side without blending them.

The change under review is everything between `HEAD` and a fixed point the
user names. The three readers:

- **Standards** — measured against this repo's own documented rules, plus the
  smell baseline below.
- **Spec** — measured against the ticket/spec the work claims to implement.
- **Security** — measured against what the diff opens, not what it intends:
  injection, auth bypass, exposure, deserialization, secrets.

Each runs as its own subagent, in parallel where the harness allows, so no
reader's suspicion becomes another's leading question. This skill launches
them and aggregates; it never reviews the diff itself first.

Every finding carries a severity from this closed set: `Critical` → `Required` → `Nit` → `Optional` → `FYI`. No free-form severity prose.
The set is closed because the tally is machinery: when three independent
reporters use the same five buckets, the aggregator can count without
interpreting. Free-form severity defeats that on purpose or by accident —
either way it is not allowed.

## Process

### 1. Nail down the fixed point

A SHA, a tag, a branch, `HEAD~5` — whatever the user meant. If they did not
say, ask; the entire review is meaningless without it.

Resolve it before anything else: `git rev-parse <fixed-point>`, then confirm
`git diff <fixed-point>...HEAD` (three dots — merge-base, not tips) is
non-empty, and capture `git log <fixed-point>..HEAD --oneline` once for the
commit list. A dead ref or an empty diff fails here, loudly and cheaply —
not twenty minutes later inside two subagents who each assume the other
checked.

### 2. Find what the work was supposed to be

In order:

1. Commit messages that cite issues — `#123`, `Closes #45` and the like.
2. A spec path the user handed over directly.
3. A spec under `docs/`, `specs/`, or `.trust/` matching the branch or feature.
4. Nothing found → ask. Truly no spec → the Spec axis is skipped and the
   final report says so — a skipped axis is a fact, not a failure.

**Plan drift check.** When `.trust/*/plan.md` files exist, run
`node scripts/plan-check.mjs` before spawning and attach its output to the
Spec axis. The checker verifies mechanically what can be verified — every
ticket carries a gated Verify command, branch state resolves, declared issue
files exist — propose-not-gate: the reviewer reads it as evidence, the check
never blocks the review itself.

### 3. Assemble the measuring sticks

**The repo's own documents first** — `CODING_STANDARDS.md`, `CONTRIBUTING.md`,
whatever this project actually wrote down. Where the repo is silent, the two
baselines below fill in; where the repo speaks, it wins even when a baseline
would disagree.

**Smell baseline** — the fixed set of Fowler smells (_Refactoring_, ch.3).
Two binding rules:

- **The repo wins.** A documented standard that endorses the pattern silences
  the baseline for that pattern.
- **A smell is a suspicion, not a verdict.** Labelled heuristics, never hard
  violations — and anything tooling already enforces is skipped, here and
  everywhere in this skill.

Each entry reads *what it is* → *the fix*:

- **Duplicated Code** — one logic written twice across hunks or files, so every future fix must remember both. → extract once, call everywhere.
- **Primitive Obsession** — a string or number quietly playing the role of a domain concept (an id, a money amount, a status). → promote the concept to its own small type.
- **Divergent Change** — one file that keeps getting edited for unrelated reasons by different tasks. → split it so each part has one reason to change.
- **Mysterious Name** — you read the name and still have to open the body to know what it is. → rename after what it actually does; when no truthful name exists, the shape underneath is the problem.
- **Data Clumps** — the same small group of values passed around as a set, never alone. → make the group a real type with a name.
- **Shotgun Surgery** — a single behavioral change that forces edits in five unrelated files. → move what changes together next to each other.
- **Message Chains** — the caller navigating deep into another object's structure, `a.b().c().d()`. → ask the first object for the result; let it do its own walking.
- **Feature Envy** — a function that keeps pulling fields out of some other object instead of its own. → move the behavior to the object that owns the data.
- **Repeated Switches** — the same type-code switch appearing in several places, so adding a variant means hunting every copy. → dispatch once — polymorphism or a single lookup table.
- **Speculative Generality** — extension points, parameters, or abstractions built for a future nobody specified. → delete and inline; rebuild when the need actually arrives.
- **Middle Man** — a wrapper whose entire body is forwarding calls elsewhere. → remove it and let callers reach the real implementation.
- **Refused Bequest** — a subclass that overrides or ignores nearly everything the parent gives. → end the inheritance; compose the pieces actually needed.

**The engineering floor** — `engineering-floor.md` in this skill's directory:
the how-it-was-built discipline (boundaries, minimal diff, reader load, domain
modeling, type discipline, comments, idempotency, honest tests, AI tells).
Same two rules: the repo wins, tooling-enforced items are skipped. Paste it
into the Standards prompt the same way the smell list is pasted — the
subagent has no other access to it.

**Order matters.** Roast BEFORE the commit, not after — audit-measured, 5/7
unreviewed commits were followed by a fix within 72h. `scripts/roast-first.mjs`
makes the order mechanical on a project's measured churn paths (opt-in via
`.trust/roast-first.json`): it denies the first `git commit` that touches them
with the instruction to review first.

### 4. Launch the three readers — blind, in parallel

One message, three parallel subagent calls.

**Blind reviewers (never leak the parent's verdict).** A reviewer that reads
the orchestrator's conclusion first tends to audit that conclusion instead of
the diff. Each subagent prompt carries ONLY: the diff command, the commit
list, its axis brief, and the reference material its axis needs — never the
orchestrator's own assessment, suspicions, or summary of the change. If a
harness forces you to pass context, pass the *inputs to verify*, not the
*conclusions drawn*. Findings raised independently by more than one axis are
the highest-signal findings — say so in the aggregate.

**Standards subagent prompt** — include:

- The diff command and the commit list, complete.
- The list of standards-source files from step 3, **plus the smell baseline and the engineering floor from step 3 pasted in full** — the subagent has no other access to either.
- The brief: "Go through the diff hunk by hunk. Two kinds of findings: (1) breaches of the documented standards — for each one, cite which file and which rule it breaks; (2) anything from the smell baseline — name the smell and quote the lines that triggered it. Keep the two kinds distinct in your report: a documented-standard breach can be a hard violation, a smell is always a judgement call, and where the repo documents something that contradicts the baseline, the repo wins. Whatever linting or CI already catches, skip. One severity per finding. 400 words maximum."

**Spec subagent prompt** — include:

- The diff command, plus the commit list.
- The spec itself: its path, or the fetched contents.
- The brief: "Hold the diff against the spec and report three things separately: what the spec demands that this diff does not deliver or delivers only in part; what this diff does that the spec never asked for; and what is present on paper but implemented in a way that will not behave as specified. Anchor every finding to the exact spec sentence it violates — quote it. One severity per finding. 400 words maximum."
- **Test-strategy check (part of this axis, no extra subagent):** tests in the diff are the instruments that verify the spec, so examine them for two verified failure classes — (i) *tautological assertions* (`assert.ok(true)` placeholders, expectations recomputed from the code's own output like `=== (2+3)` instead of intent-derived literals like `=== 5`, tests that cannot fail by construction); (ii) *test/impl contract mismatch* (the test reads path A while the implementation writes path B, different function/flag/shape names — a suite that passes while testing nothing real). Both are at minimum `Required`: a green suite either way is a certificate with no exam. Live exhibits: C1 rounds on DSH/Codex (`assert.ok(true)` ×2 plus `ledger.test.jsonl` vs `ledger.jsonl`).

If the spec is missing, skip the Spec subagent and note this in the final report.

**Serial fallback** — if the harness cannot spawn parallel subagents (no delegation tool, or single-threaded delegation), run the same three prompts **sequentially**, treating each axis as its own fresh context: finish one axis's report before starting the next, and carry nothing but the axis briefs between them. The isolation goal — no axis contaminating another's context — matters more than the parallelism; aggregation (step 5) is unchanged.

**Security subagent prompt** — include:

- The diff command plus the commit list.
- The brief: "Read the diff as an attacker would. Everywhere it creates or widens a hole: injection of any kind (SQL, command, markup), authentication or authorization weakened or bypassed, sensitive data newly exposed, unsafe deserialization, secrets committed or logged, input crossing a trust boundary without validation, defaults that ship open. Separate real vulnerabilities from mere hardening opportunities and say which is which. Whatever the tooling already scans for — the secrets scanner, dependency audits — skip; duplicating it adds noise, not safety. One severity per finding. 400 words maximum."

### 5. Aggregate without blending

Lay the three reports out under `## Standards`, `## Spec`, and `## Security`
headings — as they arrived, or with cosmetic cleanup only. Never blend them
into one list and never reorder one axis's findings by another axis's
judgment: the moment one axis's pass can cushion another axis's fail, the
structure that justified three readers is gone.

Close with a single summary line: how many findings each axis produced, and
the severest open item _inside each axis separately_. No cross-axis winner —
that comparison belongs to whoever reads the report, not to you.

## Improvement audit (read-only default)

A broad improvement request ("make this faster", "cut cost", "remove slop",
"the tests are slow and flaky", "audit quality") is an **audit**, not an edit.
Default is **read-only**: change nothing, run no destructive command, report
findings with a baseline first; apply happens only through `make-it-so` after
the user approves a finding. **No number, no theory**: a suspected win is a
hypothesis until a repeatable measurement settles it.

### Measure first

Name the lens and its metric, then capture a baseline with a repeatable
command — same command, data size, and environment before and after. Record
the baseline in the private findings ledger `.trust/findings/<run-id>.md`
before any edit. If no runnable command exists, put the gap under **Open**
instead of guessing. Label every number **measured** (ran it), **inferred**
(derived from a measured fact), or **guess** (neither).

The four lenses — choose what the request names; ask when a broad request
spans more than one:

- **slop** — lines removed without behavior change; read files completely and
  run **defend-before-cut** before calling code dead: check config,
  dynamic loading, public export, template, build script, and git history.
  Bugs found while reading are reported separately, never bundled into a
  deletion.
- **cost** — queries, rows, bytes, tokens, invocations, and storage
  **cost per user action**; money only from a real bill or a stated price.
  Test cache and index assumptions; never touch credentials or provider
  billing.
- **speed** — end-to-end wall-clock the user waits, **median of at least 3
  runs** on real-size data; profile before optimizing and prefer fixing the
  shape of the work over micro-optimization. A single fast run is noise.
- **tests** — suite time, flake rate, and planted bugs caught; protect
  bug-catching tests, fix flake at its root cause, never lower the caught
  count (the test-quality lens in `expect-fail` owns the mechanics).

Sensitive areas always wait for the user: authentication, billing, data
migration, data deletion, public API changes, and paid plans. Deletion of
code, tests, or dependencies is a proposal until the user signs off.

### Audit-lite (static targets)

When the target has no runnable speed or cost path (docs, config, generated
mirrors, dead-code inventory), declare **audit-lite** in the findings ledger
and skip timed benchmarks: record static counts instead (bytes, lines, pins,
duplicate files) with the exact command, keep the same success condition and
measured/inferred/guess labels, and never call a static count a speedup. The
read-only default and the full three-reader review of any implementing diff
still apply.

### Findings ledger

Keep findings, rejected candidates with reasons, folders read, baselines, and
open measurements in the private working file `.trust/findings/<run-id>.md`.
It is not a second memory system: summarize its decisions into the canonical
`.trust/progress.txt` ledger when the unit closes (`receipts/ledger.md`),
including held-back findings and why they were dropped.

### Audit report and termination

Declare the loop's exit before round 1: a categorical **Success condition**
(every surviving finding has a baseline → after pair or a rejection reason),
a **hard cap of 2 rounds** for the same target (raising it is a human
`Ruling:`), and a **Terminal action** — report what survived, what was held
back, and the next decision to the user; never silently continue.

Main report ≤ 300 words: lenses run, baseline → after per survivor
(measured/inferred/guess, allowlisted command, run count, risk), rejected
candidates, **held-back findings always reported in one line each**, what was
not measured under Open, and next action. Hand approved survivors to
`make-it-so` for apply; a later implementation diff still gets a fresh
`roast-my-code` review.

## Review-loop contract

A review that finds something opens a loop: fix, re-review, new findings, fix again. Left unbounded, that loop never closes — an agent author and an agent reviewer can keep each other busy indefinitely, each round surfacing one more thing. So the loop declares its exit **before** round 1, and reaching the cap is a STOP with a report, never a silent continue. Same contract shape as `make-it-so` §Termination contract, applied to review: a loop with no declared exit is a stall wearing a review's clothes.

A **round** is one full three-axis pass over the change. Fixes made between rounds are not rounds.

1. **Success condition** — categorical, checkable in one step: every `Critical` and `Required` finding is either fixed or dismissed with a one-line reason, and the latest round raised no new `Critical`. `Nit`, `Optional`, and `FYI` never block the exit — they are recorded, not chased.
2. **Hard round cap** — **3 rounds**, where round 1 is the initial full review. The cap is a number, not a suggestion. Raising it is a human decision, recorded in one line (`Ruling: review cap raised to N — why`), never a self-made extension.
3. **Terminal action** — on the final round, emit the aggregate report plus the findings still open, and hand the decision to the human. There is no "one more round".

Three rules keep the loop converging instead of oscillating:

- **Round 2+ reviews the new diff only** — `git diff <last-reviewed-sha>...HEAD`, not the whole branch. Re-reading unchanged hunks is how a reviewer keeps re-finding old bugs and calls them new ones.
- **No repeats** — a finding already posted is never posted again. If it is still present, mark it *unresolved* (the fix did not land); restating it inflates the tally and hides that the loop is stuck.
- **Flag the class, not the instance** — a finding that recurs across rounds, or repeats across several hunks, is a class: name the class and fix it at the source (a rule, a lint check, a test, one shared helper) rather than the single line that got flagged.

Report the round explicitly (`Round 2/3`) so the loop's position is a fact in the record, not a feeling.

## Why the axes stay separate

One axis is one hiding place. Each pairing has a failure the others cannot see:

- Every documented standard met, but the wrong thing built → Standards pass, Spec fail.
- Exactly what the ticket asked, but the project's conventions broken → Spec pass, Standards fail.
- Correct and well-styled, and a vulnerability introduced → Standards + Spec pass, Security fail.

The report keeps the axes in separate sections because separate is the entire
point: a pass in one column must never be allowed to read as a pass in
another.
