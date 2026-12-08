# Engineering floor — the how-it-was-built baseline

Companion to the smell baseline in SKILL.md §3. Smells ask *does this code
smell bad*; this floor asks *was it built the right way* — the discipline
layer distilled from production incidents and the executor stacks an adopter
was carrying on top of this framework (distilled, not ported — the style
skills stay optional).

Same two binding rules as the smell baseline: **the repo wins** where a
documented standard endorses what this floor flags, and **skip anything
tooling already enforces**. Each item names the test a reviewer can apply.

## Boundaries

Validation, type narrowing, and defensive error handling live at system
boundaries — CLI args, config files, env vars, network, external APIs, DB
rows. Internal code trusts the types the boundary produced. Tests:

- Is this check defending data that already crossed a validated boundary? →
  redundant; delete it.
- Is raw external data flowing past the boundary unparsed? → add the parse
  at the edge, not scattered guards inside.
- Is a wire/transport/framework type re-exported through the public
  surface? → the boundary leaked; expose domain types only.
- Could this logic be a pure function the thin shell just calls? → extract
  it; logic in framework wiring can't be tested without the framework.

## Minimal diff / laziness

- The smallest change that solves the problem wins; fewer lines beat
  elegant boilerplate.
- One decision, one home: a choice repeated in several places belongs
  behind one source of truth, with consumers reading a simple flag.
- No speculative abstraction, indirection layer, or signal threading — the
  same class as Speculative Generality in the smell baseline, flagged at
  authoring time not just review time.
- **Subtract before you add:** dead code, redundant validators, and stub
  references come out before the new thing goes in. Design for observed
  usage, not imagined edge cases.

## Reader load

The metric is not LOC — it is **layers to trace** plus **state to hold**:
how many hops separate a question from its answer, and how much invisible
or mutable context a reader must carry while reading.

- Remove layers whose cost exceeds their benefit: wrappers with exactly
  one caller, adapters that pass everything through untouched, interfaces
  that conceal nothing.
- Shrink mutable scope: locals over fields, fields over module state,
  module state over globals. Derive values instead of syncing them.
- Name the invariant once, at the boundary — not repeated in every
  consumer.
- The test: hand the file to a reader who has never seen it — can they say
  *where X originates* and *what is allowed to mutate X* within half a
  minute? When they can't, there are too many hops or too much hidden
  state.

## Domain modeling

Encode the real domain in structure rather than spreading it through
branching logic — a state machine instead of booleans that must agree
with each other, a map/registry/discriminated union instead of the same
branch copied across files, a typed model instead of loose repeated shape
assumptions. The tells:

- A feature extending an existing if/else chain by yet another branch.
- A boolean whose validity depends on staying consistent with another one.
- Phase-named modules repeating the same domain rules per step (execution
  order is not ownership).

Do not force an abstraction: boring, clear, local code beats an abstraction
that adds indirection without removing branches, duplicated rules, or
invalid states.

## Type discipline (statically-typed languages)

- Make illegal states unrepresentable — define errors and special cases
  out of existence before adding handlers for them.
- Brand semantic primitives: two parameters sharing a primitive type but
  meaning different things (`UserId` vs `OrderId`) get distinct types;
  validate once at creation, trust downstream.
- Derive types from authoritative schemas (migrations, OpenAPI, protocol
  definitions) instead of hand-rolling parallel shapes that drift.
- Exhaust variants — an unhandled case should be a compile error, not a
  runtime surprise.

## Comments

- No comment restates what the code says — the comment rots, the code
  doesn't. A kept comment carries information code cannot: the *why* of a
  workaround, an external constraint, a non-obvious invariant.
- A constraint comment (`do not remove`, `do not change wording`, `talk to
  X before changing`) is an unenforced rule — the cheapest in-scope
  encoding (type, lint, runtime check, test) beats the instruction. If the
  lesson can't be encoded, make it more prominent with a failure example.
- Suppressions (`@ts-ignore`, lint disables, skip markers) are audit items,
  not decoration: each needs a named reason a reviewer can check.

## Idempotent operations

State-mutating operations converge to the same end state however many
times they run and wherever the previous run stopped — commands, lifecycle
steps, processing loops, restores. The tests:

- Run it twice in your head — does the second execution change anything
  the first one already achieved?
- Imagine a crash at each line of the first run — what does the next
  execution inherit, and can it finish the job from there?
- Can the next run distinguish stale leftovers from live state by
  evidence, never by guessing? (temp-file-then-rename beats partial
  writes; content comparison beats creation order)

## Tests

`expect-fail` owns the fail-first contract and stub honesty; the floor's
slice is the two imagined edits:

- **Break the behavior** (wrong value, skipped effect, doubled effect) —
  a test still green after that proves nothing: the assertion is looser
  than the contract, the expected value came out of the very code under
  test, or the assertion targets data the test constructed itself.
- **Change the internals** while observable results stay identical — a
  test going red after that is bolted to the implementation and will
  demand a rewrite on every refactor.

Assert the observable contract — return values, errors callers branch on,
effects outside the code — never internals, call order, or wording nobody
reads.

## AI tells in code

- Defensive checks on data that never crossed a boundary (see Boundaries).
- Grab-bag `utils` modules and symmetric boilerplate added "for symmetry".
- Comments narrating the diff (`// now validate input`) or restating the
  signature.
- Error handling that swallows — `catch` returning a default that hides a
  real failure a receipt would have to explain.
- Generality nobody asked for: options objects with one used key,
  plugin-shaped interfaces with one implementation.

## The ladder — decision order before writing code

Take the first rung that fully works (adapted from an MIT-licensed adopter
heuristic — measured in adopter routers):

1. Does it need to exist? Skip features/options/flexibility nobody asked
   for — and name what you skipped in one line.
2. Already in this codebase — a helper, component, service, pattern? Use it
   the way surrounding code does.
3. Standard library or platform feature? Use it, unless the project has its
   own.
4. An installed dependency? Use it. Never add one for a few lines.
5. Can it be one line a reader gets at a glance? One line.
6. Otherwise: the minimum code that works.

Never cut down to size: validation at trust boundaries, error handling that
prevents data loss, security, accessibility — those are not negotiable
(rungs 2-6 never justify dropping them). A shortcut with a known limit
carries the line `shortcut: <limit>, <when to upgrade>` at the code site.

## Exceptions carry an owner and an expiry

A floor that can never bend gets routed around; a floor that bends silently
rots. Any accepted exception to these rules is written down with **owner +
expiry date** (the constraint-driven-development pattern): it is reviewed
or removed when it expires — it never becomes a permanent hole by neglect.
And the floor itself is never weakened to make a change pass; it changes
only through review of the rule, not through the diff that violates it.
