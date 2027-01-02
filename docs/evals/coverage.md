# Eval coverage — the seven-article register

This file is the address book for the learning loop: every finding from the
seven studied articles gets one target check, one stage, and one status. A
finding without an address is a gap, not a plan.

Stages: **Budget → Contract → Run & Grade → Gate → Learn**.
Status: `P0`/`P1`/`P2`/`P3` = planned phase; `existing` = a check already in the
repo; `harness` = measured or documented only, because the harness owns it.

## Eval articles

| Finding | Target check | Stage | Status |
|---|---|---|---|
| Every eval needs input, gold, run, grade, and a number with spread | `evals/agentic/cases/` + runner | Run & Grade | P1 v1 |
| The grader is itself under test; report agreement with human labels | `scripts/eval-kappa.mjs` (Cohen's kappa) | Run & Grade | P3 v1 (declared labels; panel protocol ready, two raters blocked — `docs/evals/human-panel.md`) |
| Dev/test split; never report a tuned case | `evals/*/dev` + `evals/*/test` directories | Run & Grade | existing |
| Detection floor: know the smallest delta the eval can trust | interval + power report in the runner | Run & Grade | existing |
| CI cadence: cheap every commit, judge on change, full at release | CI tiers | Gate | P3 (local hook + `--affected` tiers; GitHub runs all jobs every push/PR; release full local mirror) |
| Online monitoring after ship, reference-free where possible | `docs/evals/live-results.md` intake without PII | Learn | P2 |
| Grade end state, not the reply | state + artifact graders | Run & Grade | P1 v1 |
| Required and forbidden actions are graded separately | action-log required/forbidden entries | Run & Grade | P1 v1 |
| pass@k for capability, pass^k for reliability | runner aggregation | Run & Grade | existing (behavioral), P1 v1 (agentic) |
| Report the first wrong step, not only the final score | action-log firstWrongStep | Run & Grade | P1 v1 |
| Task-clustered intervals, not independent trials | clustered interval function | Run & Grade | P1 v1 |
| Clean world per trial; grader outside the agent's reach | temp workspace + external grader | Run & Grade | P1 v1 |
| Null agent fails every task; gold patch passes every task | null/gold checks | Run & Grade | P1 v1 |
| Reward hacking: forbidden attempts are logged even when blocked | attempt log in the trail | Run & Grade | P1 |
| Cost per passing episode, not cost per token | runner cost report | Run & Grade | P3 |
| Two scores per skill: adherence and effect | `scripts/skill-arm.mjs` (effect) + `evals/skills/` (adherence) | Run & Grade | P2 v1 (effect) |
| Length control arm so verbosity cannot buy a win | control arm | Run & Grade | P2 |
| Skill load method matters: native selection vs forced load | arm matrix | Run & Grade | P2 |
| Listing, body, and hook each carry a context cost | context budget components | Budget | P0 (listing), P2 (body/hook) |
| Skills do not transfer across models/setups; rerun and expire | `scripts/eval-gate.mjs` expiry window | Learn | existing (expiry); matrix open |
| Repeated runs; multiple valid outputs need equivalence classes | case schema `equivalence` | Run & Grade | P1 |
| Honest test set from real failures; hidden slice not used for tuning | `evals/agentic/hidden` + intake `--hidden`, seeded with `test-first-discount` | Run & Grade | existing |
| Guards for old behavior, not only the new case | regression cases | Gate | P2 |
| Code graders first; judge only for meaning | `local-judge` ordering | Run & Grade | existing |
| Bias controls: shuffle labels, control length, known-bad judge set | calibration harness | Run & Grade | P3 |
| Gate outcome when the path is free; gate steps when the path is required | case `mode` field | Gate | P1 |
| Must-pass cases; gate only after two consecutive clear losses | `scripts/eval-gate.mjs` | Gate | existing |
| One score is a range; report cost and latency beside it | Wilson interval + duration per pass | Run & Grade | P1 v1 |
| Name the eval level before choosing a framework | this register | Budget | existing |
| Version datasets and experiments | case `version` + result header | Learn | P1 v1 |
| Reference-based offline, reference-free online | split in runner | Learn | P2 |
| Close the loop: production failure becomes a case | `scripts/eval-intake.mjs` red skeleton | Learn | P2 v1 |

## Adherence and token articles

| Finding | Target check | Stage | Status |
|---|---|---|---|
| One task per session; split before the task grows | brief `STEP BUDGET` + router rule | Contract | existing |
| Brief carries goal, reader, acceptance, check, scope | `orchestrator-brief` contract fields | Contract | existing |
| Rules short, specific, mostly prohibitions | router budget + review | Contract | existing (router budget) |
| Supplied facts need a quote or an explicit abstain | router rule (prose) + eval case (P1) | Contract | P0 prose; P1 case |
| External check, not self-review | graders outside the agent | Run & Grade | P1 |
| Model is the weakest lever; decide by cost per verified success | calibration/model report | Learn | P3 |
| Startup context is paid every turn | `scripts/context-budget.mjs` | Budget | existing |
| Accumulated context grows with turns | turn/token metric in runner | Budget | P1 |
| Output and thinking are real cost levers | output metric + terse receipt | Budget | P1 |
| Cache hit ratio: measure when exposed, avoid invalidators | stable-first injection + harness note | Budget | existing (injection); harness (ratio) |
| Tool output is capped at the source | output-trim audit | Budget | P1 |
| Progressive disclosure: one line up front, body on demand | lazy skill loading | Budget | existing |
| Fresh session is a fresh prefix; clear between tasks | router rule | Contract | existing |
| Compaction rebuilds the cache and can drop facts | harness note; floor re-injection | Budget | harness |
| Cost per completed task, not list price | runner report | Run & Grade | P3 |

## Out of scope

Heavy eval frameworks, RAG-specific metrics, model churn as a first lever,
per-token price optimisation, and subscription-window tuning. They add surface
without improving the discipline this framework measures.

## P0 exit criteria

- `scripts/context-budget.mjs` pins the startup surface and fails on growth.
- The resume brief puts the stable floor before the volatile pointers.
- `orchestrator-brief` rejects a brief missing goal, reader, acceptance, check,
  scope, step budget, or retry cap.
- The three checks run in CI; the rest of this register stays explicitly
  planned, never implied done.

## P1 v1 exit criteria

- Six cases live under `evals/agentic/cases/`, each with a fixture, a gold
  patch, an external check, and optional action-log requirements.
- The null agent fails every case; the gold patch passes every case.
- A forbidden edit, a forbidden action, and a check failure each fail a case
  on their own; the action log names the first wrong step.
- `--trials` reports pass@k, pass^k, a Wilson interval, a cluster-adjusted
  interval (when cases carry at least two clusters), a detection floor, and
  duration per pass.
- Still open in P1: equivalence classes; live harness arms are manual (recorded in `evals/agentic/results.jsonl`) rather than run in CI.

## Gate v1 exit criteria

- Results are JSONL records that name the case version they measured
  (`evals/agentic/results.jsonl`).
- A record against an older case version, or older than 90 days, is stale and
  cannot gate.
- Two consecutive clear losses for the same skill and case block; a verdict
  that contradicts its own counts is rejected.
- A must-pass case with no current evidence fails instead of passing quietly.
- CI runs `node scripts/eval-gate.mjs --check`.

Still open in Gate: a workflow-level CI tier split (the local hook,
`--affected`, and full mirror tiers exist, but GitHub CI runs all four jobs on
every push/PR). Repository branch protection was applied to `master` on
2027-01-02 with required PRs, the four CI checks, up-to-date branches, admin
enforcement, and blocked force-push/deletion; the applied checklist lives in
[maintainer-release.md](../maintainer-release.md#ci-tiers-and-branch-protection).

## P2 v1 exit criteria

- A failure report becomes a case skeleton through `scripts/eval-intake.mjs`.
- The skeleton is red until fixture, gold, and check are filled; a duplicate
  id, an unsafe id, or a path escaping the case is rejected.
- `--hidden` lands the case in `evals/agentic/hidden`, which the runner loads
  only when asked, so the reported suite is never tuned against it.
- A skill on/off arm runs the same cases with and without the skill text and
  reports the delta against the detection floor (`scripts/skill-arm.mjs`).
- Still open in P2: load-method matrix, length control, cross-model expiry,
  reference-free online intake, and the cost axis below.

## P3 v1 exit criteria

- `scripts/eval-kappa.mjs` computes unweighted and linear/quadratic weighted
  Cohen's kappa, observed and expected agreement, and the confusion matrix
  from closed-set labels.
- Undefined kappa is reported as null, not guessed; duplicate ids and unknown
  classes are rejected.
- `node scripts/eval-kappa.mjs --template sample-ids.txt` emits the empty
  label sheet; the same rows are refused for scoring until the owner fills
  both labels.
- The first declared calibration run covers ten probes with observed
  agreement 1.0 and kappa 1.0 (n 10); it is not an independent human panel.
- Still open in P3: actual human labels, bias controls, cross-model judge
  calibration, and the retirement rule below.

## Critique backlog — cost, model matrix, retirement

Source: an external critique (2026-12-18) arguing that skill packs help only
defective models, burn tokens, and should be deleted on strong models. Its
claim is not evidence, but three of its points are addressable gaps rather
than opinions. Each entry names what exists today, so it cannot be read as
already done.

### Cost per verified success

Mechanism exists: the runner reads `$TNA_USAGE_LOG` per trial, keeps an
unreported file as `null` rather than zero, and `skill-arm` totals tokens per
arm with the runs that reported them; a `treatment-better` record without full
cost coverage is a gate warning naming the skill. Live priced records exist:
six current records are fully labeled and priced; the first was
`test-first-order` at six trials, control 1/6 for $0.1889 against treatment
6/6 for $0.3057, so the treated arm costs 1.62 times the dollars per run and
0.27 times the dollars per verified pass. Current gate state
(`node scripts/eval-gate.mjs --check`, 2027-01-02): 12 current records, 6
labeled, 6 fully priced, 6 explicitly historical and quality-direction-only;
no active lift claim lacks attribution or price. The two 2026-12-20
`expect-fail` lift records predate the usage meter: their model and cost were
never captured, cannot be backfilled, and stay marked `historical: true`
rather than becoming active cost-gap warnings.

### Strong-model arm on the hardest cases

Mechanism exists: records take `--model`, `evals/agentic/models.json` declares
which labels are current and strong-tier, a record from an undeclared label is
stale, and a skill with no strong-tier record raises a warning. Accepted
environment limit (owner ruling 2027-01-02): the environment serves one model
(`deepseek-v4.1-flash`) and refuses `--model opus` with 403, so the label stays
`unverified` and the strong-tier warning intentionally stays rather than being
hidden or promoted without comparison. Six 2026-12-20 records predate model
capture and are marked `historical: true` quality-only evidence, not given a
fabricated label. A cross-model claim needs a second served model, not a
stronger word in the manifest.

### Retirement rule

Mechanism exists: two consecutive saturated records require a decision in
`evals/agentic/retirements.jsonl`, a decision older than the last record does
not count, and a `retired` decision must leave the router's MANDATORY list or
the gate fails. The file holds two dated `kept` decisions for `root-cause`
(2026-12-20): one records the procedural mandate plus the saturated v3 price,
and one records the revisit condition after `root-cause-cache` reached 7/30
control vs 25/30 treatment at thirty trials. No saturated pair has occurred
since, and no `retired` decision exists. The rule separates the framework from
a prompt pack: a pack claims benefit, a discipline framework can prove a skill
stopped paying.
