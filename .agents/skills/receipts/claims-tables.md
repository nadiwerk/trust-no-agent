# Receipts — claim/proof tables (lazy-loaded depth)

Loaded only when a specific claim class needs its proof shape. The gate itself lives in `SKILL.md`.

## Common Failures

| Claim | What counts as proof | What never counts |
|--------|----------------------|---------------------|
| Tests pass | Fresh test output: 0 failures | Earlier run, "should pass" |
| Linter clean | Linter output: 0 errors | Spot check, extrapolation |
| Build succeeds | Build command: exit 0 | Lint green, logs look fine |
| Bug fixed | Original symptom re-tested: gone | Code changed, assumed fixed |
| Regression test works | Fail-first cycle verified | Test passes once |
| New production behavior works | Fail-first cycle observed (test failed pre-impl, passed post-impl) | Test passes immediately, "it's simple", confidence |
| Agent completed | VCS diff shows the changes | Agent reports "success" |
| Requirements met | Checklist walked line by line | Tests passing |
| UI renders correctly | Browser check with real data | Unit-test fixtures green |

## Delivery claims (merge, deploy, publish)

A delivery claim names a terminal state, not a command's exit. `gh pr merge` printing an error does not prove the merge failed — and a deploy log's exit 0 does not prove the feature works. Proofs:

| Claim | Proof required | Not sufficient |
|-------|----------------|----------------|
| PR merged | `gh pr view <pr> --json state,mergeCommit` — MERGED + the merge commit sha | `gh pr merge` exit code — its local fast-forward step fails AFTER the remote merge already succeeded |
| PR checks green | `gh pr checks` shows ≥1 check AND none pending/in-progress | "checks ran" — zero registered checks is not-started, not done; an empty rollup is a pending state |
| Deployed feature works | Probe the live artifact: HTTP status + rendered evidence (browser/screenshot) on the real URL, session-off for public routes | deploy log exit 0 — deploy success ≠ feature works: a public route behind auth middleware answers 307 while the deploy is green, and a day-level data hole shows only in the rendered UI |
| Watched monitor finished | The watcher emitted a declared terminal event (green / failed / conflict / timeout) | silence — a watcher that cannot observe failure is a dead gate; never write an ad-hoc polling loop, use the tested watcher (`scripts/pr-wait.mjs`) or the harness's native wait |

Class rules:

- **The watcher is a gate too.** A polling loop that can end without emitting — a missing parser binary on the host, an empty check list read as "all done", a state name that never arrives — reports success over a check that never ran. Any watcher you wait on must name its terminal condition and have a proven fail path BEFORE you wait on it; a loop with no timeout and no failure branch is a stall wearing a monitor's name.
- **Post-deploy is its own receipt.** For changes to UI or public routes, the receipt is not complete at merge — it closes on the production probe. If deploy verification is deferred to a later turn, `Open:` names it explicitly; the unit is not "done", it is "shipped, awaiting production probe".
- **Pre-push parity (conditional, not every push).** A push whose diff touches CI-facing surfaces — `ci.yml`, `scripts/*.mjs` the workflow calls, skill registries, mirror/payload copies — first runs `node scripts/tna-ci.mjs` (the validate job's `run:` steps verbatim, `--from` to resume). Environment diffs the local suite cannot see — untracked→tracked files, shallow clones, registry drift — are exactly the class that burns public CI; a push of docs or skill prose skips it.

## Improvement claims

An improvement claim compares a measured baseline to an after run under the
same conditions. A green suite proves correctness, not improvement; a single
run or a gain inside noise is not proof.

| Claim | Proof required (baseline → after) | Not sufficient |
|---|---|---|
| Faster | Median of at least 3 runs of the same allowlisted command before → after, real-size data, run count, risk | One fast run, best-of-N, micro-benchmark only |
| Cheaper | Cost per user action (queries, rows, bytes, tokens, storage) before → after, measured or inferred with stated price | Cheaper function alone, no per-action count |
| Fewer lines | Line count before → after with behavior-preserving check green and defend-before-cut evidence | Deleted code nobody checked for callers |
| Fewer queries | Query/invocation count per user action before → after with the same operation | Cached in a dev-only run, unmeasured estimate |
| More bugs caught | Planted-bug caught count before → after (10–20 planted bugs), flake rate, suite time | More assertions, passing suite without protection |

Class rules:

- Every number carries a label: **measured** (ran it), **inferred** (derived
  from a measured fact), or **guess** (neither — never a proof).
- Record the allowlisted command, run count, and risk for each claim.
- Speed uses the median of at least 3 runs with the same command and
  conditions; cost is per user action; a single run or noise is not proof.
- The working baseline and findings live in `.trust/findings/<run-id>.md`,
  summarized into `.trust/progress.txt` at close.

## Proof Command Template

Each repo declares its own proof commands in its own AGENTS.md. The table shape:

| Claim | The command whose output settles it |
|--------|------------------------------|
| Types clean | (e.g. `npx tsc --noEmit`) → exit 0 |
| Unit tests pass | (e.g. `npm test`) → all pass |
| Lint clean | (e.g. `npm run lint`) → 0 errors |
| Build succeeds | (e.g. `npm run build`) → exit 0 |
| UI/data renders | browser check with real data, not fixtures |

If the repo declares none, derive the commands from `package.json` scripts and say so.
