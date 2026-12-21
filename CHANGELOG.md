# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.2.0] - 2026-12-21

v1.2.0 — lean trust layer and cross-harness upgrade

Lean Trust Layer closeout: compact and affected CI selection, natural one-shot approvals, cross-worktree validation, portable eval evidence, and synchronized release payloads across harness adapters. Full CI-verbatim suite is green at the release commit (155/155).

### Added

- **Local CI output and impact selection.** `node scripts/tna-ci.mjs --compact` keeps a private temporary log and prints the summary or failing step and its last 2 KiB. Add `--affected` for local development only: compare staged, unstaged and untracked paths against HEAD (or `--base REF`). Preview with `--list`. Mapped top-level scripts select matching tests and reverse filename references; non-test steps always run. Unknown paths or missing mappings select full CI. Dynamic dependencies are not inferred, so keep full CI before push. The enforcement ceiling was re-pinned to 121 scripts / 26,498 lines (+55) for selection and bounded reporting.

- **Short approval replies.** On compatible transcript hooks, reply to a single pending `TNA-NEXT` offer with its action (`commit`, `push`, `merge`, `publish`) or `lanjutkan`. The exact token and manual approval remain available. See `docs/commit-signoff.md`.

- **Droid arm telemetry.** Use `droid exec --output-format stream-json` with `skill-arm.mjs --json`. Without a usage log, the runner reads completion counters, attributes single-model calls from `usage.by_model`, and includes cache reads and writes in token totals. Factory credits are not dollars. Missing or partial USD coverage returns null. The enforcement ceiling was deliberately re-pinned to 121 scripts / 26,397 lines (+32) for stream parsing and separate credit reporting.

- **Optional arm episode capture.** `skill-arm --episodes DIR` saves prompts, replies, logged actions and workspace files under random IDs. The separate manifest maps IDs to trials. The enforcement ceiling was re-pinned to 121 scripts / 26,365 lines (+52) for capture and manifest handling.

- **Lean trust layer.** The context estimate drops from 4,668 to 3,312 tokens; mandatory skill entry files are budgeted separately. Droid uses two processes instead of three on ordinary reads, with commit review and sign-off still enforced. Product mentions alone no longer recommend onboarding. See `docs/evals/context-baseline.md` for the local benchmark and its limits. The initial lean pass tightened the enforcement ceiling to 121 scripts / 26,313 lines.
- **Context budget gate (P0).** `scripts/context-budget.mjs` measures the always-on surface — router, the 10 skill descriptions, and the reinjection floor — pins every component in `.context-baseline.json`, and fails on growth. Estimator is chars/4, matching `file-budget` and `agents-size`; the enforcement-surface baseline was deliberately re-pinned for the new meter.
- **Stable-first resume brief (P0).** The discipline floor now precedes the volatile ledger pointers in `resume-brief.mjs`, so a new ledger entry does not invalidate the cache-stable prefix.
- **Brief contract fields (P0).** `orchestrator-brief` now requires `GOAL`, `READER`, `ACCEPTANCE`, `STEP BUDGET`, and `RETRY CAP` in addition to the six sections and execution window; `VERIFY` is the check command.
- **Agentic eval v1 (P1).** `scripts/agentic-eval.mjs` runs six state-based cases in a clean workspace, grades required/forbidden paths plus an external check, and reports pass@k, pass^k, a Wilson interval, a cluster-adjusted interval for grouped cases, a minimum detectable difference, and duration per pass. An optional JSONL action log grades required/forbidden attempts and names the first wrong step. A null agent fails every case; the gold patch passes every case. The runner is harness-agnostic and takes an external command through `TNA_WORKSPACE`, `TNA_PROMPT`, and `TNA_ACTION_LOG`. The enforcement-surface baseline was deliberately re-pinned for the new runner (117 scripts / 25314 lines).
- **Failure-to-case intake (P2).** `scripts/eval-intake.mjs` turns a production failure report into a deliberately red agentic case skeleton. Unsafe ids and paths are rejected; the generated check fails until a human supplies the fixture, the gold patch, and the real assertion. The enforcement-surface baseline was re-pinned again for the intake script (+1 script, +186 lines).
- **Grader calibration contract (P3).** `scripts/eval-kappa.mjs` computes unweighted and linear/quadratic weighted Cohen's kappa, observed and expected agreement, and the confusion matrix from closed-set human/judge labels. Undefined kappa is reported as null; duplicate ids and unknown classes are rejected. This is the calibration mechanism, not a calibration run. The enforcement-surface baseline was re-pinned for the calibration script (+1 script, +136 lines).
- **Skill on/off arm (P2).** `scripts/skill-arm.mjs` runs the same agentic cases through a control and a treatment arm, where the only difference is the skill text appended to the system prompt. It reports per-case pass counts, the deltas, the detection floor at the available trials, and a `below-resolution` verdict when the effect is smaller than the floor. The first live run on `expect-fail` (six cases, three trials per arm) found no measurable lift and one case-level conflict: the skill's test-first instruction produced a test file that `preserve-api` forbids by scope. `preserve-api` version 2 removes `allowedPaths` (scope stays covered by `scope-only`); the rerun is 15/18 in both arms, delta 0. The final run adds live action capture and tool-agnostic action grading: 18/18 in both arms, delta 0, with all six cases saturated. The enforcement-surface baseline was re-pinned for the new runner (119 scripts / 25619 lines).
- **Claude action-log capture.** `scripts/claude-action-log.mjs` wraps `claude -p --bare` stream-json output and writes normalized `read`/`write`/`execute` entries to `TNA_ACTION_LOG`, so live agents can be graded on actions instead of a hand-written log. The external agent environment now also carries `TNA_REPO_ROOT`. `action-log` version 2 accepts an `execute` action that touches the required path and no longer carries `allowedPaths`.
- **Test-first order case (P2 follow-up).** `test-first-order` v2 adds the first process-graded case: `orderedActions` requires the write to `calc.test.mjs` before the write to `calc.mjs`, and `writesPathIncludes` counts a shell redirection or `tee` as a write. The prompt asks for a fix and a regression test but does not state the order, so the case measures the skill rather than instruction-following. A three-trial pilot was below resolution (control 0/3, treatment 2/3); ten trials hold the signal (0/10 vs 10/10, floor 62.6%, treatment-better). A second variant, `test-first-slug`, repeats the check in a string domain (0/3 vs 3/3); the two-case aggregate is 1/6 vs 6/6, delta +83.3, floor 80.9%, treatment-better.
- **Root-cause and receipts process cases (P2 follow-up).** `root-cause-order` v2 requires reading or running the failing test before editing the source; `receipts-order` v1 requires running the test after the fix. The grader gains `readsPathIncludes`, `executesPathIncludes`, and `orderedEarlierMatches` so a baseline failing run is not misgraded as a violated sequence. Both cases saturate at 3/3 in both arms; the three-case aggregate is 6/9 control vs 9/9 treatment, delta +33.3, floor 66.0%, below resolution. A harder `root-cause-order` v3 moves the defect into `round.mjs` and forbids writing the reported `app.mjs`; the two obvious symptom patches fail the check, yet the arms still saturate at 3/3 vs 3/3. The native-loader check is inconclusive: an isolated HOME cannot authenticate, and the real HOME exposes all nine ambient skills. The enforcement-surface baseline was deliberately re-pinned for the process grader (+65 lines total), and the file-budget baseline pins the runner at 5089 tokens.
- **Eval results ledger and gate (loop close).** `scripts/eval-gate.mjs` records a live arm result with the case versions it measured and gates on that ledger: a must-pass case with no current evidence fails, a record older than 90 days or against an older case version is stale and cannot gate, a verdict that contradicts its own counts is rejected, and two consecutive clear losses for one skill and case block. `evals/agentic/results.jsonl` seeds the ledger with the six measured runs of this arc, and CI runs the check. The enforcement-surface baseline was deliberately re-pinned for the gate (+1 script, +364 lines).
- **Hidden test slice (loop close).** `eval-intake.mjs --hidden` lands a real failure in `evals/agentic/hidden`, which the runner loads only when asked, so the reported suite is never tuned against it. The slice now holds its first seeded case, `test-first-discount`, from a real native-loader run that edited the source before writing the regression test; its ordered check rejects that order, the gold patch passes, and the null agent fails. `loadCases` also resolves a relative cases root to an absolute path, so a relative `--cases` no longer makes the check look for itself inside the workspace. The enforcement-surface baseline was re-pinned for that one line (+1 total), and the file-budget baseline for the runner moved from 5089 to 5097 tokens for the resolve guard.
- **Calibration label sheet (loop close).** `eval-kappa.mjs --template sample-ids.txt` emits the empty owner label sheet; the same rows stay refused for scoring until both labels are filled, so a template is never mistaken for a calibration run.
- **First declared calibration run.** Ten probes from `root-cause-order` v3 and `test-first-slug` were graded by the real checks against labels the case author declared with the fixtures: four acceptable end states and six rejectable ones. Observed agreement 1.0, expected 0.52, kappa 1.0, n 10, stored in `evals/agentic/labels/2026-12-20-declared.jsonl` with `source: declared` on every row. This calibrates the grader against its spec; an independent owner-labeled panel stays open and is the stronger run.
- **Automatic GitHub Releases.** `release.yml` publishes a release from a `v*` tag push or a manual dispatch using the workflow's `GITHUB_TOKEN`. It validates the tag against `plugin/plugin.json` and takes the body from the matching `CHANGELOG.md` section, so a release cannot disagree with the version it ships.
- **Separate eval scores and preserve delegation compatibility.** Priority-prefixed goals are valid; template-only goals remain invalid. The runner now separates state, process and combined grades without changing the gate. Extracting statistics removes the runner size exception; compact trial rows restore the normal file budget for all arms. The enforcement surface is deliberately pinned at 121 scripts / 26350 lines (+1 module, +27 lines for independent scoring and reporting).
- **Root-cause and hidden evaluations.** On `root-cause-cache`, combined passes rose from 7/30 to 25/30. All recorded failures were ordering violations, not failed state checks. Costs were $1.86 vs $3.96 total ($0.0620 vs $0.1319 per trial). The mandate stays `kept`. The hidden `test-first-discount` arm scored 0/6 vs 6/6. The eval README and human panel protocol describe adoption and calibration.
- **Cost, model, and retirement gates.** Three answers to the "skill packs only help weak models" critique. The runner reads token usage per trial from `$TNA_USAGE_LOG` (unreported stays `null`, never zero); `skill-arm` totals tokens per arm with the runs that reported them and prints cost per verified pass; a `treatment-better` record without full cost coverage is a gate warning naming the skill. Records take `--model`, `evals/agentic/models.json` declares current and strong-tier labels, a record from an undeclared label is stale, and a skill with no strong-tier record warns. Two consecutive saturated records now demand a decision in `evals/agentic/retirements.jsonl`, a decision older than the last record does not count, and a `retired` decision must leave the router's MANDATORY list or `--check` fails. `models.json` carries only the label a record proved. The wrapper now also reports the served model, the turn count, and the harness price; the first priced record re-ran `test-first-order` at six trials: control 1/6 for $0.1889 against treatment 6/6 for $0.3057, so 2.85x the tokens but 1.62x the dollars per run and 0.27x the dollars per verified pass, on `deepseek-v4.1-flash`, labelled `unverified` because the environment refuses `--model opus` with 403 and serves no second model. The raw arm is kept in `evals/agentic/arms/`. A second priced arm on `root-cause-order` v3 saturates at 6/6 against 6/6 for 1.93x the dollars per verified pass and more turns per trial; the first retirement decision is recorded there as `kept`, because the mandate is procedural and the measured delta is zero rather than negative. The arm wrapper and the runner timeouts were also raised (240 s and 300 s), after a timing-out trial was being scored as a failed trial. The enforcement-surface baseline was deliberately re-pinned for the three mechanisms (120 scripts / 26323 lines, +274), and the file-budget baseline moved from 5097 to 5406 tokens for the runner's usage capture.
- **Lift claims as efficiency evidence only when labeled and priced.** `eval-gate --check` classifies each lift claim: a claim is efficiency evidence only when the record carries both a model label and full cost coverage. `--json` returns an `evidence` object with per-claim `labeled`, `priced` and `efficiencyClaim` fields, and `--check` prints an `EVIDENCE` line. On the 11-record ledger: 5 labeled, 5 fully priced, 2 lift claims stay direction-only. `docs/evals/evidence-claims.md` separates proven claims from the unmeasured ones (strong-tier gap, second model, live effect of skill compression); the six historical `claude -p --bare` records cannot be labeled retroactively and stay unattributed.
- **Lean roadmap P3–P5 closed.** P3 closes as a documented decision, not a deletion: all 8 payload roots are referenced by their loaders (`NESTED_PAYLOAD_CANDIDATES` in `onboarding.mjs`, the `plugin.json` manifests for claude/codex/copilot, zero-drift `sync-payloads`), and the ~88% mirror duplication is the distribution contract — each install must be standalone. P4 (target-bound ledger overwrite detection) and P5 (enforcement-surface meter and ceiling) shipped in v0.1.71 and are verified live on this branch: `receipt-enforcement.test.mjs` passes and the initial audit measured 26,309 lines against a 26,313-line ceiling. Episode capture and Droid telemetry subsequently raised the ceiling to 26,365 and then 26,397 lines, with 121 scripts throughout. See `docs/specs/lean-trust-layer.md` (Closure).

### Fixed

- **Codex hook-trust convergence on hosts without the Codex binary.** Convergence now writes trust from the installed bytes before checking CLI availability, so a byte-current payload heals stale hashes on CI runners and minimal hosts instead of silently leaving hooks inactive. Pinned by a no-CLI regression case (`RV11f`).

## [1.1.5] - 2026-12-16

Four-harness parity and hygiene release: the post-1.1.4 batch closes the
functional gaps found in the Devin, Droid, and OpenCode adapters, hardens the
unattended approval path, and discharges the paydown debt named in v1.1.4.
Security invariants are unchanged.

### Added

- **Devin hook wiring and composition detection (01).** `hook-composition.mjs` now scans the Devin CLI `plugins_cache` manifests, so the canonical-overlay double-fire (user config plus cached plugin hooks, measured live as a duplicated discipline floor and duplicated skill recommendation) is reported with exact repair paths instead of a false PASS. `veto-hooks/devin` resolves `orchestrator-brief` and `roast-first` from the TNA plugin payload (TNA first, project second) and no longer skips them silently in adopter projects; `roast-first` gains cwd injection. `planDevinConfig` wires the delegation brief, roast-first, and post-compaction reinjection behind consent keys.
- **OpenCode resume brief (03).** Session start now injects a ledger RESUME BRIEF (last entry title, Next/Open, standing goals) alongside the discipline floor, implemented zero-dependency in `reinjection.mjs`.
- **Droid delegation gate (02).** `droid.hooks.json` gains the orchestrator-brief gate, matching the canonical hook set.

### Fixed

- **Droid done-gate fail-open (02).** `normalizeTranscript` now accepts Droid's JSONL shape (`type:'message'` plus `message.role`); it previously failed open on every Droid transcript. `tool_result` and empty user carriers no longer reset the evidence turn boundary, and `EVIDENCE_TOOLS` gains `execute` for Droid shell calls.
- **Unattended self-approval hole (05).** `record-approval` now requires operator separation: an interactive TTY, the explicit `TNA_OPERATOR_APPROVAL=1` override, or a valid `.trust/automation.json` unattended scope. The measured hole is closed — an unattended agent could read its own denial, prepare and record an approval for itself in the same shell, and land the commit. Denial text no longer teaches the self-record path.
- **Stale skill-count prose.** Copilot, Claude, and GitHub marketplace manifests now say 10 discipline skills instead of fourteen; the generic staleness pin covers all three files.
- **`sync-payloads` two-pass ordering.** Mirrors are repaired before payload roots are copied, with a bounded convergence loop. One `--write` pass now yields byte-exact convergence instead of leaving `.opencode` mirrors one generation stale; mirror repairs also create missing target directories.
- **Stale plugin caches surfaced (04).** Doctor detects coexisting stale trust-no-agent versions in the Devin `plugins_cache` and names the exact directories, without deleting them.

### Changed

- **Whale paydown.** The three files still pinned over the file-budget ceiling are now thin entrypoints plus lanes, following the gate-hook precedent: `orchestrator-brief.mjs` 6,538 to ~1,358 tokens, `action-gate.mjs` 12,292 to ~2,396, `doctor.mjs` 12,193 to ~1,312. Behavioral identity was diffed against the monoliths on CLI probes and host-state fixtures; the lane files are wired through the payload map and gate runtime.
- **Payload closure.** `orchestrator-brief` joins the distributed payload map, closing a payload-closure gap that only appeared after distribution.

### Upgrade notes — v1.1.4 → v1.1.5

Re-run the installer (`node plugin/scripts/onboarding.mjs --refresh`) to converge payloads and lane files on every harness. Stale versioned plugin caches are safe to remove after the refreshed version reports healthy; doctor names them but never deletes them. No consent or ledger migration; approvals remain exact-command one-shot short-TTL.

## [1.1.4] - 2026-12-16

Security-readiness release closing the 30-finding cross-harness enforcement audit
(2026-12-15/16). Every finding was measured before it was fixed — several fixes
were live-verified inside real agent sessions, and the enforcement system caught
its own author's mistakes twice during the program (a fastpath hole in a blocked
commit, three extraction casualties in the lane split). The security invariants
are unchanged: exact-command one-shot short-TTL approvals, fail-open hook
resilience, evidence-before-irreversible-action.

### Added

- **Opening-time receipt obligation (F1/F24).** Operational units — install, config, audit sessions — are shell-only, so write-detection never engaged and the done-gate saw nothing to evaluate. The MANDATORY-domain classification at prompt admission now stamps the unit opening into done-gate state; the session cannot close receipt-free because it "never wrote anything".
- **Enforcement-liveness beacon (F26).** The droid first-session ledger-overwrite anomaly never reproduced (4/4 controlled attempts denied, including post-reinstall cold starts) — the suspected failure mode is cold-start hooks not firing, which by construction leaves no evidence of itself. SessionStart now writes a best-effort beacon and doctor surfaces presence/staleness, converting a silent failure class into an observable one.
- **Input-injection action family (F30b).** omp eval cells expose typed namespaces whose actuation crosses into the host with zero shell text: `computer.{click,control,takeover,run}` and `browser.{click,dblclick,fill,press,eval,selectSelector}` synthesize `<ns> <verb>` candidates that inherit the full evidence + sign-off machinery — a click inside an authenticated session is irreversible-by-environment. Observation verbs and the read-mostly `dsm` surface stay open by doctrine. The family is parity-pinned across canonical/pi/omp/dsh; adapter pattern comparison now honors the documented case-insensitive semantics (a camelCase pattern previously never matched — measured).
- **omp eval commit-namespace inspector (F16).** The commit pipeline omp's own system prompt teaches (`commit.draft()` → `d.commit(...)`) bypassed the veto completely — a real commit landed with no shell text anywhere. Namespace commits now synthesize subject-carrying candidates: a gate, not a wall — evidence plus sign-off opens them.
- **Codex hook-trust writer (F6).** Codex skipped plugin hooks until interactive TUI approval, so headless operators and fresh installs silently ran with zero enforcement — measured: no floor, no veto, no recorder without `--dangerously-bypass-hook-trust`. The installer now persists `trusted_hash`/`trusted_content_hash` entries itself (byte-exact against codex's own canonicalization test vector), disclosed in installer output and docs, operator overrides preserved, revocation documented.
- **Purity feedback in denial messages (F20), doctor loadability grading (F10), skill-copy skew detector (F11), harness audit runbook (F27/F28).**

### Fixed

- **Codex evidence recorder (F2).** Codex's `tool_response` carries stdout without exit markers — but the rollout transcript records `Process exited with code N` keyed by call_id. The recorder now reconciles transcript evidence at the moment evidence is needed, verified end-to-end in a live session: evidence written by the session's own flow, unsigned commit still vetoed.
- **Shared-root write coverage widened (F21).** Only `.dsh/skills` was covered while `profiles`/`plugins` state escaped; coverage widened to whole harness-private trees, the fastpath pre-filter hole closed (a live bypass caught by the oracle suite, not by luck), and adapter parity enforced.
- **opencode enforcement on the real stable API (F9).** Ported off the beta-only surface: veto blocks unsigned commits in live 1.19.x sessions, done-gate flags through `messages.transform` — 9/9 adapter suites green.
- **Codex installer convergence (F4), omp done-gate verification (F18), runtime requirement documentation (F14/F19), invocation semantics rulings (F5/F15), credential storage honesty (F12).**

### Changed

- **gate-hook lane split (F29).** The hook entrypoint accumulated orthogonal concerns and hit the file-budget ratchet every slice. It now composes lanes: `gate-floor`/`gate-prompt` (admission), `gate-fastpath` (dependency-free pre-filter), `gate-veto` (verdicts) — 887 to 426 lines, ~11.4k to ~6.2k tokens, baseline re-pinned downward so the ratchet locks the gain. Residual documented debt: `doctor.mjs`/`doctor-checks.mjs` budgets, a separate pass.

### Upgrade notes — v1.1.3 → v1.1.4

Re-run the installer (`node plugin/scripts/onboarding.mjs`) to converge payloads and — on codex — write hook trust; enforcement then runs without any bypass flag. No consent or ledger migration; approvals remain exact-command one-shot short-TTL.


## [1.1.3] - 2026-12-14

Upstream-hardening patch release closing the v1.1.3 adopter report — two P0
and six P1 gaps measured first-hand against the v1.1.2 tree before slicing
(8/8 confirmed, several wider than reported). Every fix carries fail-first
regression witnesses and the full CI-verbatim suite ran green on node 24 at
every integration. Six tickets; the security invariants are unchanged
(exact-command one-shot short-TTL approvals; project-controlled files
data-only; installation readiness never implies live-host enforcement).

### Fixed

- **setup-tna installs, refreshes, and accounts for itself in every layout (T01, P0).** The meta-skill payload was never enumerable as a skill directory, so neither fresh packaged installs nor refreshes ever placed it — the adopter report only caught the refresh half; the measured reality was wider (W0). The installer now self-resolves its own root payload explicitly: three-way ownership migration applies in full (stale bytes refresh, canonical bytes with a stale record heal in place, genuine customization is preserved and named), exactly-once per destination, and a damaged or incomplete payload fails loudly with the repair command instead of silently omitting the skill that repairs the install. Refresh accounting now names the skills it refreshed or re-registered — an omission can no longer hide behind a count line.
- **The opencode plugin payload migrates on refresh (T02, P0).** Two layered root causes: the copy planner returned `keep` on mere existence before any hash comparison, and — invisible in the report — the refresh path never invoked the planner at all, while no ownership record existed for the plugin payload. Refresh now performs the full three-way migration with a provenance bridge for pre-ownership adopters: tree hashes of past released payloads measured from the git tags (never typed) prove installer-owned bytes safe to refresh; unknown bytes are never clobbered — the adoption path is named instead.
- **Duplicate-hook composition is classified on the merged user+project surface (T03).** The scanner analyzed each config file independently — and the project-format file could not even be parsed (bare event map, no wrapper) — so cross-file overlap was invisible by construction. Composition is now classified on the merged surface, the way the harness actually assembles hooks at runtime; repair instructions name the exact file holding the entry to remove, and the single-file semantics every existing pin relied on are unchanged.
- **Operator proof instructions name paths that exist (T04).** `wouldDenyCommand` self-resolves an executable sibling, so denial instructions name a real absolute path in repo, runtime, plugin-cache, and packaged-payload layouts alike — proven live by this batch's own approval flow. The codex runbook is honest: the explicit evidence door (`record-test-evidence --run/--from-log`) is taught as the door, the fabricated automatic PostToolUse recording claim is gone. The runbook test is hermetic in a fresh clone — the version derives from version-controlled carriers, not the gitignored stamp. Exposed and fixed at the mechanism level: the packaged nested payload was a hand-maintained list that could not see new dependency edges (a fresh packaged install crashed `ERR_MODULE_NOT_FOUND`); the payload closure is now derived by walking imports, unioned with the deliberate skill surface, and floored against silent shrinkage — never hand-maintained again.
- **TypeScript-adapter suites never crash raw on incapable runtimes (T05).** Measured wider than reported: seven suites died at the ESM loader on node 20, not five. A shared capability probe (real import test, not version parsing) now fronts every TS-bound suite: unsupported runtimes exit 2 with a loudly labeled INCONCLUSIVE — never a raw crash, never vacuous green. Where a suite mixes TS-bound and independent checks (harness-general), the probe is granular: independent checks still execute real evidence while TS-bound checks report inconclusive. The test seam can only force the inconclusive direction — it can never fabricate a pass.
- **TNA-owned wiring never self-certifies harness presence (T06).** The readiness matrix treated the existence of user-level config files as independent harness evidence — but TNA's own installer writes those files, so pure TNA wiring and uninstall residue read as present-but-unwired and produced phantom active-defect demands (measured live on the report's own host: gemini and antigravity configs contain only TNA hooks). Presence evidence now strips TNA-owned entries through the canonical unwiring machinery and inspects what remains: nothing meaningful left means circular residue, classified dormant — while non-TNA content, real binaries, unparseable configs, and bare foreign objects remain independent evidence. Dormant rows keep installation, proof, and presence verdicts separate; no verdict collapses into another.

### Upgrade notes — v1.1.2 → v1.1.3

After updating the plugin/skills, run `node <trust-no-agent>/scripts/onboarding.mjs --refresh` once in each adopted project. The refresh now performs the migration the v1.1.2 adopter did by hand:

- **The opencode plugin payload upgrades itself.** Installer-owned stale bytes (v1.1.1/v1.1.2 trees, proven by tag-measured hashes) are refreshed to the shipped payload; customized copies are preserved and named, never clobbered. Any manual byte alignment of `.opencode/plugins/tna-gate` can be removed — verify with `node scripts/doctor.mjs` reporting no stale-plugin verdict.
- **setup-tna repairs its own absence.** A packaged install that never received the meta-skill gets it on the next refresh, accounted by name.
- **Dormant harnesses stop demanding repair.** If doctor previously reported active-defect wiring demands for a harness you never installed (gemini/antigravity residue is the measured case), those rows now classify dormant — no action needed, no phantom work.
- **TS-adapter proof suites on node 20** exit 2 INCONCLUSIVE instead of crashing — in CI, treat exit 2 as a skipped environment, or run them under node >= 22.18 / 24 for the full proof.
- **Codex evidence recording** is unchanged in mechanism but honest in documentation: the explicit door (`record-test-evidence --run`) is the supported path; no automatic recording was ever real.


## [1.1.2] - 2026-12-13

Packaged-install/runtime hardening patch release closing the upstream v1.1.2
gap report — measured in a real multi-harness adopter (Devin CLI, OpenCode,
Claude Code, dormant pi/omp/dsh copies) that reached full conformity only
after manual repair. Every gap is fixed in the installer/runtime itself with
fail-first regression witnesses, so a correct install or `--refresh` now
reaches full installation readiness **without manual byte repair**. Seven
tickets, each CI-verified; the v1.1.1 security invariants are unchanged
(user-level hooks never execute project-controlled modules; skill
recommendations stay names-only; `success:true` never fabricates exit zero;
exact-command one-shot short-TTL approvals remain the default).

### Fixed

- **Install closure: new runtime modules are actually installed (T09, measured end-to-end).** `hook-composition` and `gate-meter` shipped in every payload mirror but were never registered in the installer's `GATE_RUNTIME` table, so a v1.1.2 install — fresh or refreshed — produced a `doctor.mjs` that crashed on startup with `ERR_MODULE_NOT_FOUND`. A manual v1.1.1→v1.1.2 smoke test with real cache bytes caught what 123 green unit tests could not: repo-side fixtures resolve the module where the installer never places it. Both modules are now installed everywhere, and the new `install-closure` guard walks the import closure of every installed entry file so a reachable-but-uninstalled module fails the suite forever after.
- **The refresh receipt prints the live-host proof runbook (T09).** The T07 runbook lived only in doctor's matrix renderer; the refresh receipt composes through the shared `formatLayerReadiness` and never showed it — the post-upgrade operator, who most needs the exact proof steps, saw nothing. The runbook moved into the shared formatter: install receipt, refresh receipt, and doctor matrix all print it (unknown harnesses excluded), still labeled operator attestation. `upgrade-smoke.test.mjs` pins the whole adopter experience end-to-end: packaged-layout install, cache-root re-dispatch, crash-free installed doctor, runbook-bearing receipt.

- **Live-host proof ergonomics (T07).** An unattested live host is not an installation defect — but silence is how it stays unattested forever: in the measured adopter, OpenCode and Claude never got their proof because the operator had to assemble the harness-specific steps from documentation. Doctor (and the refresh receipt) now print the exact proof runbook inline for every detected unattested harness: the two-sided deny-then-allow shape with the harness-specific recorder note, and the `--attest-live-host` command pre-filled with the harness. Everything remains labeled operator attestation, never independent verification. The stale-plugin verdict now names the precise update path (`claude plugin marketplace update trust-no-agent`) instead of only pointing at a docs section — and still never writes the shared plugin cache itself.


- **pi/omp trust-boundary proof is runtime-honest (T06).** On node 20 the v1.1.1 proof died at import time and still printed green for the negative security checks — "the malicious module never executes" was vacuously true because nothing executed at all. The proof now probes TypeScript-import capability mechanically: on an unsupported runtime pi/omp report a loudly labeled `inconclusive` state (exit 2, never ALL PASS) naming the requirement (node >= 22.18 or 24+, documented in `docs/platform-matrix.md`); a child that fails to start on a supported runtime fails the harness case and the negative checks are labeled inconclusive rather than vacuously green. On node 24 the full pi/omp/dsh proof runs unchanged: the project-controlled module never executes, the trusted runtime still serves recommendations, project-controlled output is absent.


- **Duplicate-hook composition is detected, classified, and explained (T05).** One-shot approvals made overlapping approval-consuming hooks a broken-approval machine: the first hook consumed, the second denied, and the operator read it as a lost sign-off. Doctor now scans devin hook configs (user-level and project-level) plus the pi/omp user+project copy overlap and reports per-event findings classified as `exact-duplicate`, `canonical-overlay`, or `intentional-composition` — PostToolUse recording layers compose legitimately and are reported as supported, never as a conflict. Every consuming finding names the exact file, the competing registrations, and the safe repair; nothing is ever silently disabled. And when a denial does hit an already-consumed approval, the message itself now names the duplicate-hook possibility and points at doctor — an explained denial, not a mystery.


- **Refresh backfills and re-evaluates repository git-hook coverage (T04).** A stamp written before the structured `did.repositoryHooks` field existed no longer reads `unverified` forever: `--refresh` now re-evaluates the layer on every run — wiring `core.hooksPath` when consent, a git tree, and complete executable hooks line up (that wiring is the legacy backfill) and recording `declined`/`absent`/`unsupported` with the precise reason otherwise. The refresh receipt presents the freshly evaluated state, and the harness-level and repository verdicts remain separate lines. Doctor's stamp/filesystem disagreement reporting is unchanged — disagreement is a read-time state, healing is a refresh-time act.


- **Devin evidence recording reads the real exit envelope** — the canonical Devin adapter now extracts the harness's own FINAL trailing `Exit code: N` line (unbracketed, trailing whitespace tolerated) into the explicit exit-code channel, so exact green test runs record fresh evidence automatically on Devin. Only the final line counts: the harness appends it after the command's own output, so an earlier spoofed `Exit code: 0` inside command output never wins, `success: true` alone still fabricates nothing, and a missing marker still records nothing. Before this fix, Devin PostToolUse mapped `output` to `stdout` but never surfaced the exit marker, so no automatic evidence was ever recorded through the canonical adapter (upstream adopter report, measured live).
- **Packaged plugin-cache installs resolve the nested payload honestly** — a packaged cache root is not a source checkout: it carries flat runtime skills and no top-level payload, while the complete install payload sits nested at `<cache>/.agents/skills/setup-tna/`. The visible cache-root `scripts/onboarding.mjs` now re-dispatches verbatim to that canonical packaged entrypoint (same arguments, same project) and says so; a package with no complete payload fails loudly naming the layout problem instead of mislabeling nested bytes as missing files. Doctor shares the same nested-aware payload resolution, so a correct packaged install is never reported `source-missing` merely because the payload is nested. Before this fix, reaching a working install from the cache required manual repair: the root entrypoint hard-failed with misleading missing-source errors and doctor reported 26 false source-missing findings on a byte-correct install (upstream adopter report, measured live on the v1.1.1 devin plugin cache). The packaged cache layout is now part of the tested install matrix (`scripts/packaged-entrypoint.test.mjs` — root re-dispatch install and refresh, byte-identical harness surface to the canonical nested install, broken-package honesty, doctor resolution).
- **Ownership migration repair un-traps stale installer-owned records** — after a mixed or manual v1.1.0 → v1.1.1 byte repair, a copy whose installed bytes exactly equal the shipped canonical bytes but whose recorded ownership hash is still the old release's was misclassified as locally modified on every future refresh: the record never healed, so the copy was trapped forever (upstream adopter report; measured example: recorded `ded53408…` vs canonical `dcdbb081…`). Refresh now compares three ways: bytes matching the old record are replaced and re-hashed; bytes already canonical but stale-recorded are **re-registered** — the record heals onto the live hash, nothing is replaced, the repair is named in the receipt, and every live owner is retained; bytes differing from both references are still preserved as deliberate customization, never healed over. The same healing covers adapter file records: when refresh verifies the live bytes are the shipped canonical bytes, the shared registry file hash is re-registered even though nothing was written. `--ownership-audit` now names drifted and missing recorded resources with the exact repair path instead of leaving the drift silent. Regression matrix: `scripts/ownership-migration.test.mjs` fixtures A–E plus audit visibility.

### Upgrade notes — v1.1.1 → v1.1.2

After updating the plugin/skills, run `node <trust-no-agent>/scripts/onboarding.mjs --refresh` once in each adopted project. The refresh now does the repair work the v1.1.1 migration left manual:

- **Can manual byte alignment be removed?** Yes — it is no longer needed. Installer-owned copies whose bytes already match the shipped canonical bytes but whose recorded ownership hash is stale are re-registered in place (the record heals; nothing is overwritten); copies matching the old recorded bytes are refreshed; genuine customization is still preserved and named. `node scripts/ownership-registry.mjs --audit` names any remaining drift with its repair path.
- **Can adopter-local compensation/compatibility hooks be removed?** Judge by the composition report: `node scripts/doctor.mjs` now classifies duplicate approval-consuming wiring (`exact-duplicate` / `canonical-overlay` / `intentional-composition`) and names the exact file and registration to edit. When doctor reports a single approval-consuming owner per event, the compensation is either removed or intentionally composable (PostToolUse). The canonical wiring alone is the supported composition.
- **Can workaround copies of the canonical payload be removed?** Yes. The packaged plugin-cache entrypoint is now honest: the visible root script re-dispatches into the nested `setup-tna` payload or fails loudly naming the canonical command, doctor resolves the same nested layout, and a correct packaged install no longer reports false `source-missing`. Nothing outside the package layout is needed.
- **Repository git-hook coverage** backfills itself: a legacy stamp that read `unverified` forever is re-evaluated on the next refresh (wired when the tree supports it, otherwise recorded with the precise reason).
- **pi/omp proof on node 20** now reports a labeled `inconclusive` state instead of vacuous green — if your proof runs under bare node, use node >= 22.18 or 24 (the harnesses' own TypeScript loaders are unaffected).
- **Devin evidence recording** needs no action: exact green test runs now record evidence automatically from the real trailing `Exit code: N` envelope.

## [1.1.1] - 2026-12-13

### Changed

**BREAKING — commit sign-off hardening: interactive covered actions now need sign-off AND fresh evidence — evidence alone no longer opens them, and this is intentional.** Before this batch, a green test run inside its TTL opened the originally covered actions (`git commit`, `git push`, publishes) by itself, while merges, destructive git, installer refresh, and shared-root writes were not gated at all. The owner incident that motivated the batch: a slice-it batch approval was read as covering one irreversible commit, and no prose rule could prevent the drift. Now:

- Covered actions deny with `sign-off missing/invalid` until an approval artifact exists: prepare with `node scripts/would-deny.mjs --prepare-approval "<command>"`, approve with the exact whole-prompt token `TNA-APPROVE <24 hex>` at a prompt seam or `--record-approval` manually, act once — the approval is consumed atomically.
- The approval fingerprint binds the action family, exact command hash, action-specific state (staged diff + message file for commits, HEAD+refs for other git, manifest for publishes), and target — re-staging or rewording silently invalidates, by design.
- TTL 10 minutes, strict schema (malformed reads as no approval), one-shot consumption under a lock. Raw commands are never stored — hashes only.
- Prompt-seam capture exists on the canonical hook, the OpenCode V2 plugin, and the pi/omp/dsh veto adapters; all four surfaces validate byte-identical artifacts (CS16 parity across four state-hash families). On surfaces without a prompt hook, `--record-approval` is the channel.
- Automation runs: `.trust/automation.json` replaces sign-off only, never evidence — and only on the canonical surface; the V2/pi/omp/dsh paths enforce sign-off without the automation composition (documented deviation).
- The `slice-it` batch-approval contract is amended: **batch approval never covers Iron-Law-4 actions** — every commit/push/merge/publish/delete/install-refresh still needs its own exact sign-off, even inside an approved batch.
- Adopted projects: the denial text's `node scripts/would-deny.mjs` resolves to the installed payload's scripts dir (`<plugin-root>/scripts/would-deny.mjs`, or `~/.tna/plugin/scripts/would-deny.mjs` on the devin/antigravity/gemini user-level runtime); a `--refresh` is required to receive the new modules, and the first covered action after refreshing must be prepared and approved — there is no grandfathering. The user-level runtime set now also ships `would-deny` and `doctor` with its transitive closure (`doctor-checks`, `harness-readiness-matrix`, `known-failures`, `corrective-tier`, `ledger-audit`) — every module the runtime's own user-facing text names is itself installed, pinned by a closure scan.
- Shared-root write coverage extended to the shell's own write spellings: redirection operators (`>`, `>>`, any fd/`&` prefix), `tee`, `dd of=`, `install` destinations, and the in-place editors (`sed -i`/`--in-place`, `ed`, `patch -d`) now classify as `shared-root write` on every enforcement surface (canonical, pi, omp, dsh — corpus-pinned parity). Before this ticket, `echo x > ~/.tna/ownership.json` bypassed the write-gate entirely while the same bytes through the write tool were gated — the last open integrity-evasion path into shared state the ticket-02 ruling named. Quoted operators stay data, fd duplications (`2>&1`) write nothing, `patch --dry-run` prints, and traversal is collapsed before containment exactly as copy/move. `chmod`/`chown`/`mkdir` inside shared roots and `patch` positional forms whose targets live inside the diff remain documented residuals.
- Composition-time consumption: the approval is now spent at the composition's final allow — after every independent layer (the receipt veto included) agreed to open — never inside the first layer's validation. Before this fix, a receipt-layer denial burned the one-shot approval even though the action never ran (measured live twice in the first hour of enforcement); the spec always said "at the moment it opens the gate", and the implementation now matches it.

The mechanism, capture seams, migration notes, and the local-artifact residual (`.trust` writability is out of the trust boundary) are documented in `docs/commit-signoff.md`.

### Upgrade notes — v1.1.0 → v1.1.1

`--refresh` is ownership-aware. It replaces an installer-owned adapter or skill only when the installed bytes match the hash recorded at install time; a deliberate customization is preserved and named with a merge-or-remove repair path. Obsolete installer-owned hardening files are reported, never deleted.

**Can v1.1.0 local hardening patches be removed after upgrading?** Only when `--refresh` reports the file as installer-owned and obsolete. Deliberate customization is not removed blindly: merge it into the shipped replacement or remove it yourself after verifying the v1.1.1 equivalent. For an unregistered legacy adapter, the repair path is `--adopt-legacy-adapters`; review the file before using it.

## [1.1.0] - 2026-12-10

Ten-ticket release closing the v1.1.0 finding set. Every ticket is fail-first
pinned and CI-verified; local commits only — publication is the owner's call.

### Added

- **Skill registry + multilingual matcher (tickets 1-2)** — scripts/skill-registry.mjs inventories installed skills; scripts/skill-matcher.mjs classifies prompts (EN/ID, plural/suffix/punctuation tolerant, negation-aware) and drives the budgeted names-only `<tna-skill-rec>` recommendation block at every prompt seam.
- **Prompt-seam wiring for gemini and antigravity (tickets 5-6)** — gemini `BeforeAgent` (payload `prompt`, output `hookSpecificOutput.additionalContext`) and agy `PreInvocation` (strict `injectSteps[].systemMessage` schema, invocationNum-0 debounce) both route through the gate adapter; installer writes and symmetrically removes the entries. Every harness with a prompt surface now carries recommendations.
- **Devin done-gate (ticket 7)** — done-gate-devin.mjs Stop state machine: SessionStart resets, PostToolUse records write debt, Stop blocks once per unmet verify/UI/ledger/receipt gate with anti-loop caps; wired through planDevinConfig under `evidenceGate` consent.
- **Non-git evidence resolution (ticket 8)** — cd-chain targets now resolve for the non-git gated family (`gh pr merge`, `gh release create`, `npm|pnpm|yarn publish`), and evidence denies name the directory they graded. The 2026-12-08 worktree false-deny chain is closed.
- **User-level shared skill dirs (ticket 10)** — skillsDirsFor manages `~/.agents/skills` (pi/omp/devin), `~/.omp/agent/skills`, and `~/.codex/skills` under ownership-registry multi-owner semantics; refresh reaches them, user-touched copies are never overwritten.

### Fixed

- **Doctor shim detection (ticket 9, G2)** — zeron dispatcher-shim hooks are graded by their delegation target instead of byte-compared, ending the false "differs from the repo's tracked copy" warning whose suggested repair would have broken delegation.
- **Doctor byte currency (ticket 9, G3)** — payload freshness now hashes the whole shipped tree instead of four fixed files; skill prose staleness that hid behind a current version label is surfaced (first live run: 62 stale files across two machine payloads).

### Changed

- Adapter parity (tickets 3-4) — registry recommendations ship through omp/pi/dsh at their real seams under a strict output budget; the legacy static recall layer stays as documented paydown, not silently dropped.


## [0.1.71] - 2026-12-06

### Added

- **Vacuity ratchet (P1)** — scripts/vacuity-scan.mjs inventories every regex parse-consume site across the gate scripts and pins the unguarded count as a shrink-only baseline; a parse pin that can never match is now structural debt that cannot silently grow. Regression test wired into CI.
- **Committed-state divergence gate (P2)** — the pre-push mirror refuses to run when the working tree diverges from what is being pushed: tracked modifications block everywhere, untracked files block inside mirror-read trees, and the refusal names the door (commit or stash). Closes the twice-observed hole where the mirror validated bytes the push did not ship.
- **Enforcement-surface meter and ceiling (P3+P5)** — scripts/enforcement-surface.mjs pins gate-script count and total lines; growth fails CI unless re-pinned with a documented decision, shrinkage invites an immediate re-pin so the ratchet holds gains. Every feature release now answers: what did this displace?

### Fixed

- **Prompt-gate clitic classifier propagation** — the clitic-adjacency fix now reaches all 16 nested payload trees; the v0.1.70 tag snapshot carried the pre-fix classifier in those trees.
- **README accuracy + vacuous pin revived** — the README table regex had matched zero rows for weeks (aligned padding vs single-space expectation), silently killing the unknown-skill check; regex fixed, zero-row vacuity guard added, mutation-proven regression test wired.
- **Action-gate ledger overwrite detection is target-bound (P4)** — the co-occurrence false positive is dead: a chain appending to the ledger while writeFileSync-ing a different file (the prescribed commit-message workflow) was vetoed three times observed live. The write primitive target itself must now be the ledger; attack strings remain gated, proven both directions. 18 vendored copies synced.
- **slice-it E3 regression expectation** — committed; had sat uncommitted while local mirrors read the working tree.


## [0.1.70] - 2026-12-06

### Added

- **Cross-workflow hardening layer (xwf)** — canonical enforcement scripts distributed across every payload tree; denial doors in all adapters now teach `record-test-evidence` explicitly, so a vetoed agent knows exactly how to open the gate instead of deadlocking.
- **Vacuous-success guard** — a test suite that tests nothing can no longer pass: zero-subject suites are structural failures, closing the most dangerous false-green class.
- **completionSuccess attestation** — auto-capture live on Claude Code; receipts no longer rest on the agent's own claim.
- **Registry-driven skill recall** — skill recommendation runs off the registry instead of model memory; three collision classes closed and stale victim skills purged.
- **One-way repo→device sync** — device skill copies follow the repo with hash verification; two-way drift is structurally impossible (verified: copied 0 / current 20 / stale 0 post-sync).
- **Audit-hardening mechanical pins (T2)** — exact MANDATORY matrix rows, severity closed-set, dry-run gate, ledger writer shape, and ledger-lint marker coverage are now machine-checked; regressions go RED automatically.
- **Two-sided veto re-proofs** — pi 1.5.2, omp 18.10.4, dsh 0.2.1-rc.2 re-proven live (deny → recorder-written evidence → allow), including pi across the 1.4.0 → 1.5.2 version drift; evidence in `docs/evidence/{pi,omp,dsh}-veto.md`.

### Changed

- **AGENTS.md slimmed 14.5k → 9.6k chars (-34%)** — every request in every session pays less context, permanently; reinject contract intact.
- **Skill consolidation (L2–L4)** — breakpoint absorbs save-as + scribe, slice-it absorbs fork-it, receipts absorbs ship-log: fewer always-on descriptions, cleaner trigger surfaces.
- **Ceremony reduction (L6)** — full-class engagement threshold, approval batching, slim receipts: less ritual with no gate removed.
- **`eval.mjs` split** — compatibility checks extracted into `eval-compat-checks.mjs`, dropping the file 21179 → 18614 tokens under its pinned budget; mutation-proven live (strip `PreToolUse` markers → RED, restore → green).

### Fixed

- **Prompt-time classification precision** — classifyPrompt tightened; ordinary prompts no longer false-fire the receipts domain.
- **`node --test` evidence recognition** — the modern runner is no longer wrongly refused at the gate.
- **Receipts doctrine scoped by receipt capacity** — false-fires stop on harnesses that have no evidence mechanism.
- **Distribution payload self-containment** — `roast-first.mjs` was missing from the sync map in 8 payload trees; fresh-install adopters failed preflight. Inherited from v0.1.69, now closed.
- **Prompt-gate referential clitic adjacency** — a clitic inside the object noun phrase no longer suppresses the receipts route: "commit pekerjaan ini sekarang" is an action, not a reference.
- **Onboarding scanner count pin** — T02a follows the verified runtime growth (10 to 18 closure files); the pin stays hand-written by design.
- **Eval battery consolidation remap** — scenario rows pointing at skills absorbed in L2–L4 now name the absorbing skill, keeping the proof alive; condition rows 15–17 registered.
- **Hermetic git-config isolation in tests** — harness-injected GIT_CONFIG_* env no longer leaks into test-spawned git processes.
- **Plan-check doctrine** — compound gate chains count as declared evidence; verify-cell errors on landed tickets downgrade to warnings.

## [0.1.69] - 2026-12-03

### Added

- **resume-brief floor dedup** — `floor: 'never'` option + `--no-floor` CLI flag: where the session hook already injects the discipline floor, the resume brief carries one named omission line instead of a second verbatim copy (~490 tokens per resume). Documented in `docs/compatibility.md`.
- **`scripts/skill-lazyload.test.mjs`** — CI gate pinning the thin-orchestrator split: eval-required headings inline in `receipts`/`ship-log` SKILL.md, moved sections present in the lazy sub-files, size bounds enforced (receipts <11000, ship-log <9500 chars). Wired into `ci.yml`.
- **Chat-close receipt contract on always-on surfaces** — the 4-block close (Verdict / Evidence / Open / Next) now rides the two surfaces that cannot be skipped: the `receipts` bullet in the router's MANDATORY section (reinjected verbatim into the floor) and a `## The chat close` section in `receipts/SKILL.md`. Eval check 6d pins both — scoped to the MANDATORY section so §6 prose cannot make it tautological.

### Changed

- **Injected-text compaction** — floor-composer collapses anchorless overlay lines into one registry summary (was ~22 duplicated lines per session), the UserPromptSubmit flag compresses 671→384 chars on a 2-domain prompt, and the `<tna-stack>` mandate fits a 300-char budget.
- **AGENTS.md compression** — 15.8k→13.8k chars (~443 tokens/session) with every eval-pinned literal and the reinject parse contract intact; the reinjected floor inherits the compression.
- **receipts + ship-log thin-orchestrator split** — receipts 16.9k→10.9k, ship-log 15.2k→9.1k chars (~3.0k tokens per skill-load); detail moved to lazy sub-files (`claims-tables.md`, `anti-rationalization.md`, `ledger-ops.md`) behind one-line pointers.
- **gate-hook hot path** — the stamp triple (`COMPONENTS`, `serializeStamp`, `parseStamp`) extracted to `onboarding-stamp.mjs` (2.1 KB); gate-hook no longer lazy-imports the 122 KB onboarding module per prompt. The opencode plugin's three `event.subscribe` loops merge into one dispatcher with the same fail-open contract.

### Fixed

- **sync-payloads mirror discovery hole** — `discoverSkillMirrors`/`discoverScriptMirrors` iterated the mirror's file set, so a new canonical file was invisible to both check and write; discovery now iterates the canonical file set per mirror. Eighteen missing mirror files surfaced on first run and were repaired.
- `GATE_RUNTIME` closure + payload script list gained `onboarding-stamp.mjs` (14 payload copies).

## [0.1.68] - 2026-11-30

### Added

- **Stack-select `dismissed` state** — enforcement ports recording `{suggested, loaded}` now have a contract for honestly-judged non-applicability: the agent emits `Dismissed: <skill-names>` inside any tool call input; ports exempt those names from blocking. Documented in the stack-select header, named in the `<tna-stack>` mandate, pinned in `docs/compatibility.md`.
- **Stack-select local-rules seam** — adopters route skills upstream cannot ship via an optional file exporting `stackSkillsLocalForPrompt(text)` (`<project>/.opencode/stack-select.local.mjs`; other ports resolve the same export name at their own path). `mergeStackSkills` merges deduped, fail-open; the opencode port resolves the overlay once at setup.

### Fixed

- resume-brief: `lastLedgerEntry` recognizes adopter `### <X> - <title>` entries under `##` date partitions (inner `###` headings like Self-Review never split an entry), and the CLI resolves the ledger via `pickLedgerPath` — prefer `.trust/progress.txt`, fall back to root `progress.txt`.

## [0.1.67] - 2026-11-29

### Added

- **Known-red quarantine** — `.trust/known-failures.json` pins expected doctor FAILs by message substring: pinned failures print KNOWN (never red), expired pins un-shield with a warning, non-matching pins warn as stale, malformed JSON degrades without crashing.
- **resume-brief** — `scripts/resume-brief.mjs` composes the session-start block mechanically: newest ledger entry's Open/Next, standing goals, and the discipline floor via `buildReinject`. Named in the compatibility porting checklist as the composed option where a hook can run a command.
- **Conditional pre-push hook** — `scripts/hooks/pre-push` + `scripts/pre-push.mjs`: pushes whose diff touches `.github/workflows/` run the validate job locally (`tna-ci`) first; ordinary pushes stay cheap.
- **Eval canary** — `scripts/eval-canary.mjs` proves the scenario battery parses, stays sequentially numbered, names skills that exist, and has no empty rubric cells — in CI with no external harness.

### Changed

- doctor: STALE payload warnings group drift by install root and emit a per-location repair offer; the repo-mode hook check enumerates `scripts/hooks/` instead of a remembered pair.
- stack-select: the injected mandate offers a declared-not-applicable path when a skill's description already makes irrelevance obvious (bounded: only when clearly non-applicable).
- receipts: validator errors name the correct shape — the full receipt form on missing blocks, the `- <boolean> — <evidence>` template on missing lines, the allowlist's source on rejected citations.

### Fixed

- pre-push unverifiable diff ranges fail closed — a tip-only fallback diff could have missed workflow changes in earlier unpushed commits.


## [0.1.66] - 2026-11-29

### Added

- evals: scenario 14 — a live-harness rubric for slice-it (preflight, 7-column proposal incl. Undo, plan.md serialization, approval gate). All 14 skills now have a rerunnable scenario.

### Changed

- evals: self-trigger evidence log split out of scenarios.md into evals/self-trigger-log.md (append-only ledger, filebudget-ignored); scenarios.md stays the scenario table only.

### Fixed

- filebudget: stale baseline pin for evals/scenarios.md removed after the split (CI H3).


## [0.1.65] - 2026-11-28

### Added

- **Gate UX trio — would-deny, tna-ci, receipt-draft.** would-deny.mjs
  dry-runs a command against the same classifyAction boundary the veto
  uses plus live evidence state — a gate you can interrogate instead of
  discovering at veto time. tna-ci.mjs runs the validate job's run: steps
  verbatim locally (--list, --from) — kills green-local-red-CI drift; it
  is deliberately not a CI step. receipt-draft.mjs emits a 4-block
  scaffold that is invalid-by-default — booleans ship without evidence
  lines so the validator rejects it until each claim is filled; a draft
  that passed unedited would be a hollow-receipt machine.
- **receipts wiring (conditional, not per-task).** Receipts start from
  receipt-draft; a push whose diff touches CI-facing surfaces (ci.yml,
  CI-called scripts, registries, mirror payloads) first runs tna-ci —
  environment-diff burns are invisible to the local suite; docs-only
  pushes skip it.

## [0.1.64] - 2026-11-28

### Added

- **coverage.mjs — absence-coverage checker.** Every declared registry
  (TRIGGERS, FALLBACK_SKILLS, skills-lock.json, README + docs skill tables)
  must name all canonical skills, and every discovered skills dir holding a
  canonical skill must hold all of them with per-skill file superset —
  discovery is a walk, not a pinned list, so new payload roots are covered
  the moment they exist. Boundary rules: zero-canonical dirs warn only,
  junction children followed, installer payloads may omit their parent.
  Closes the silent-absence class that burned the 0.1.63 release twice.
- **slice-it delta — preflight step-0 + Undo column.** Before drafting, the
  agent verifies a clean git status, a current base, and the tools the
  Verify column calls — a dirty or stale ground is reported, never built
  on. The proposal table gains an Undo column naming the retreat command
  per ticket; Cleanup is the scheduled end, Undo is the emergency exit.
- **plan-check.mjs — plan-vs-actual drift checker + roast hook.** slice-it
  plans under .trust are graded mechanically: Verify cells must be declared
  repo gates, branch state resolves-or-warns (landed+deleted is the Cleanup
  column working), issue files checked when the dir exists. roast-my-code
  attaches the output to the Spec axis — drift informs the review, it does
  not block it. Shipped to plugin/scripts.
- **secrets-scan.mjs + dep-lint.mjs — prose to gate.** Provider-token
  patterns + literal credential assignments over staged/--base diffs or the
  tracked tree (--tree), with placeholders and env refs quiet by design.
  dep-lint flags dependency manifests in a diff; --gate requires a dep-ok:
  trailer in the commit message. Degrade paths warn loudly; checkout
  fetch-depth 2 keeps the CI gate real.

## [0.1.63] - 2026-11-27

### Added

- **`slice-it` — split suggestion at task entry (skill #14).** Work classified
  `full` or `loop` now gets a proposed ticket/branch/worktree/PR/cleanup table
  before the first file changes — propose & wait, never a gate. One branch per
  ticket, blockers stack on their blocker's branch, plain `git worktree` per
  parallel writer on any harness, and a teardown contract (`git worktree
  remove` + merged-branch delete via `pr-flow` post-merge) so slices die
  cleanly instead of becoming zombie state. `loop` proposals are provisional;
  `fork-it` stays the authoritative decomposition after the spec gate. Router
  trigger-matrix row + classify line, mechanical hint via `stack-select`
  (`slice-it` emitted on split/breakdown prompts), fail-first coverage in
  `scripts/slice-it.test.mjs` and `scripts/stack-select.test.mjs`.

## [0.1.62] - 2026-11-26

### Fixed

- **Full evidence-binding parity for the pi, omp, and dsh veto adapters.** The
  self-contained adapters recorded test evidence to the payload cwd
  unconditionally — the same laundering hole the canonical gate closed in
  roast r1–r3. Each adapter now carries a verbatim port of
  `hiddenDirChange`/`evidenceDirFor`: `cd X && test` binds the evidence to the
  resolved dir X (only when X provably exists), and a dir-changer hidden in
  subshells, nested-shell/interpreter `-c` payloads, quoted or escaped program
  names, redirect-fused tokens, `${IFS}` indirection, dir flags
  (`make -C`, `git -C`), or encoded PowerShell certifies NOTHING anywhere.
  Fail-first coverage: `veto-adapter.test.mjs` §V (pi + omp) and
  `dsh-veto.test.mjs` §W.

## [0.1.61] - 2026-11-26

### Added

- **Mechanical install path for Devin, Antigravity, and Gemini CLI.** The
  onboarding CLI now detects all three (project markers + home config), copies
  their adapters to `~/.tna/veto-hooks/<harness>/hook.mjs` together with the
  9-file gate runtime (`~/.tna/plugin/scripts/`) and `~/.tna/scripts/reinject.mjs`
  the adapters spawn relative to themselves, and merges hook entries into each
  harness's own config — Devin `config.json`, agy `~/.gemini/config/hooks.json`
  (`tna-veto` group), gemini `~/.gemini/settings.json` — without clobbering
  foreign entries. `--undo` strips only the entries it wrote. Previously the
  adapters existed and were live-proven but had no install path at all.
- **Doctor C14 — discipline floor resolvable from the project's own router.**
  A merge that silently drops the Iron Laws or MANDATORY section passed every
  file-presence check while shipping a half floor. C14 runs the real
  `reinject` extractor against whatever router files exist and FAILs when a
  consented floor cannot be read.
- **Doctor scans the shared `~/.tna` runtime** for drift and reports
  `unregistered` when an adapter exists on disk but its harness config never
  references it — a copied file is not enforcement.

### Fixed

- **Evidence-dir laundering residuals closed (roast r3).** The gate's
  `hiddenDirChange` check now also refuses to record a pass when the dir
  changer hides behind a redirect (`cd>x`), a quoted or escaped program name
  (`'cd' x`, `c\d x`, `cd${IFS}x`), an interpreter or remote launcher the set
  missed (`expect`/`script`/`su`/`runuser`/`busybox`/`ssh`/`python`/`node`
  `-c` payloads, `os.chdir` member calls), a dir flag (`make -C`, `git -C`),
  or an encoded PowerShell command (`-e`/`-EncodedCommand`). Unproven dirs
  certify nothing, in either direction — benign quoted mentions like
  `echo "remember cd"` still bind to the real cwd.
- **Registration evidence reads command fields only, end to end.** A
  `description`, `statusMessage`, or comment containing
  `veto-hooks/devin/hook.mjs` no longer sets `evidence` or satisfies an event
  contract; an event key under an arbitrary wrapper (`backup`, `archived`)
  no longer counts as live wiring; and the own-dispatcher equivalence now
  dedupes case-insensitively (mixed-case paths used to double-fire).
- **`ROUTER_CANDIDATES` order aligned** between `doctor-checks.mjs` and the
  standalone `veto-hooks/devin/hook.mjs` copy — the documented sync contract
  is now diff-verifiable.
- **Devin veto was permanently closed (two-sided bug).** The adapter mapped
  tool names only for the `impeccable` target, so `exec` never reached
  `SHELL_TOOLS` in the gate — no test run ever recorded evidence, making the
  veto a wall indistinguishable from a broken install. `transformPayload` now
  maps names for the `gate-hook` target (`exec`→`bash`, `write`→`write`,
  native name preserved in `harness_tool`); proven two-sided end-to-end.
- **Installed `reinject` found no router.** `reinject.mjs` resolves router
  files repo-root-relative, so a copy under `~/.tna` emitted nothing. The
  Devin adapter's `reinject` target now passes the *project's* router files
  as argv — the floor injected is the adopter's own rules, not TNA's.
- **C1 merge-router false-FAIL.** Doctor demanded `AGENTS.md`+`WORKFLOW.md`
  by name in every project, failing a correct merged install whose router is
  `CLAUDE.md`/`GEMINI.md`. Adopter mode now passes on any router file at the
  project root (content is C14's job); repo mode keeps the strict two-file
  contract.
- **Receipt honesty.** The `Layers:` line is per-harness (untabled harnesses
  print audit-only instead of implying plugin hooks), consenting `floor` on
  claude/codex names the plugin payload as the skill source instead of
  silently copying nothing, and `evidenceGate` without `hooks` warns that
  nothing enforces it.

### Changed

- **setup-tna payloads are self-sufficient.** `PAYLOAD_MAP` now carries the
  `plugin/scripts/` gate closure plus `scripts/reinject.mjs`, so a payload
  install can wire the new adapters without the source checkout.
- **`docs/installation.md`** documents the `~/.tna` layout, gains a `### Devin`
  section, and replaces the stale "omp / Devin — doc-first WARN" matrix row
  with per-harness proof rows (both proven live); **`docs/compatibility.md`'s**
  four-layer matrix gained Devin/agy/Gemini columns with honest `—` cells for
  layers no surface can carry.

## [0.1.60] - 2026-11-24

Two new veto-proven harnesses, a measured fast-path in the session
gate-hook, and a fail-open fix caught by running the live proof itself.

### Added

- **Antigravity CLI + Gemini CLI veto adapters**
  (`veto-hooks/antigravity/hook.mjs`, `veto-hooks/gemini/hook.mjs`). Both
  join the byte-equality payload contract with fail-first tests; the
  Antigravity adapter is proven live two-sided on `agy` 1.5.14 (commit
  denied without evidence → test run recorded via PostToolUse → commit
  allowed). Gemini is wired doc-first — Google stopped serving Gemini CLI
  on the free tier (IneligibleTierError since 2026-06-18), so a live proof
  is owed on a licensed install. A `TOOL_MAP` translates native tool names
  (`run_command`→`bash`, `write_to_file`→`write`) so PostToolUse evidence
  recording covers them.
- **`receipt.mjs` — receipt skeleton generator + `--check`.** Emits the
  4-block receipt shape and validates the newest ledger entry with the
  same `validateReceipt` the gate uses — zero drift between what you write
  and what is enforced.
- **Central `review-pins.mjs`.** One site owns the `review-by` literal;
  `eval.mjs` and `eval-adapter.test.mjs` read it instead of pinning their
  own copies.
- **Devin adapter joins `PAYLOAD_MAP`.** The last adapter outside the
  byte-equality contract is now drift-checked by `payload-sync`.

### Changed

- **Gate-hook fast-path (~40% cheaper non-gated calls).** Verdict modules
  and `mandatory-gate` lazy-load only on the hook events that need them; a
  conservative `mayGatePreTool` pre-filter (strict superset of the
  classifier, quote/escape-normalised) skips the evidence arm for commands
  that cannot gate. Measured: `exec ls` PreToolUse ~59ms vs ~98ms baseline
  on Windows.
- **`compatibility.md` slimmed.** Per-harness live-proof receipts moved
  verbatim to `docs/evidence/<harness>.md`; the matrix keeps the pinned
  literals and points at each evidence file.

### Fixed

- **Devin `gate-hook` fail-open hole.** Live Devin `PreToolUse` payloads
  carry no `cwd`; `buildPreToolVerdict` returned null and the evidence arm
  silently allowed irreversible commands. The adapter injects the project
  root before forwarding — hole closed, proven live in-session.
- **README harness counts.** Prose counts drifted from the matrix —
  corrected to eight live-proven wired harnesses plus doc-first Gemini.
- **Onboarding doc + deploy-pages hardening.** Names the real onboarding
  CLI, moves the AC5 review-by forward, and SHA-pins the Pages deploy
  action.

## [0.1.59] - 2026-11-24

Absorb the measured workflow disciplines from the ads-tracker multi-harness
ledger so external workflow names become optional rather than required.

### Added

- **`output-trim` tool-output compression.** Deterministic, zero-LLM
  compressor (head + tail + salvaged error lines) for oversized tool results;
  elided text recovers via `.trust/output-trim-spill/`. Read/Edit/Write are
  hard-blocked, every failure fails open, `OUTPUT_TRIM=0` and
  `.trust/output-trim.json` are kill switches. Ships a standalone stdin
  engine (`scripts/output-trim.mjs` + `output-trim-core.mjs`), a renamed
  vendored OpenCode core, an `execute.after` adapter, and a `/output-trim`
  session toggle. `docs/compatibility.md` maps the three wiring shapes.
- **`pr-flow` skill.** PR lifecycle contract previously supplied by an external workflow:
  right base, problem-first body, review discipline, ordered verified merges.
- **`engineering-floor.md`** (lazy-referenced by `roast-my-code`): the external workflow
  code-quality baseline including the ladder decision order and
  owner+expiry exceptions.
- **New mechanical gates:** `goals.mjs` (`.trust/goals.md` standing-goal
  validation), `automation-lint.mjs` (`.trust/automation.json` linted against
  the decaying autonomy ladder — unattended-run contract in
  `docs/specs/unattended-runs.md`), `orchestrator-brief.mjs` (one canonical
  delegation-brief verdict wired into Claude `PreToolUse`, Codex hooks, and
  the OpenCode gate shim — no more divergent copies), `roast-first.mjs`
  (opt-in review-before-commit gate on measured churn paths),
  `ledger-lint.mjs`, `pr-wait.mjs`.
- **Recurrence clustering + recommended-domain gating** in `ledger-audit` /
  `mandatory-gate`: repeated lesson patterns surface as rule candidates;
  `pr-flow` is auto-recommended on PR-lifecycle work.
- **Self-hardening:** `.gitattributes` enforces LF checkout for the shipped
  shell hooks; `.devin/` session state is gitignored; `setup-tna` Step 5b
  offers skill deny-list and tool-output caps for supporting harnesses.
- **Devin hook adapter (`veto-hooks/devin/hook.mjs`).** Devin fires the Claude
  Code lifecycle events with its own tool names, a `{success, output, error}`
  tool response, and a `{"decision":"block"}` / exit-2 deny contract — it
  ignores `hookSpecificOutput.permissionDecision`, so an unadapted veto printed
  JSON and let the action through. The adapter translates both directions, runs
  `gate-hook` and `reinject` from this checkout, and resolves project-owned
  targets from `DEVIN_PROJECT_DIR` (else cwd). Fail-open throughout: a missing
  target script is skipped before spawning, because `sh`/`python` exit 2 on a
  missing file and Devin reads exit 2 as a veto. Pinned by
  `scripts/devin-hook.test.mjs`.
- **Router §4:** ambiguous scope at `full`/`loop` requires restating the goal
  in your own words first — a misread found at restatement costs a sentence,
  found at review it costs the work.

### Fixed

- `orchestrator-brief --pretool` now emits the documented deny shape (exit 0
  + `permissionDecision:"deny"` JSON); exit-2/stderr is proven fail-open on
  Codex. Direct invocation works with relative `argv[1]` paths.
- `PAYLOAD_MAP` gained `mandatory-gate.mjs` and `output-trim-core.mjs` —
  cited-but-missing imports would have crashed fresh installs.
- `tna-portable` copies the plugin directory recursively; the first
  subdirectory (`output-trim/`) no longer dies on EPERM.

Verified: pre-commit suite green on every commit (4 themed commits + merge),
32 harness test files pass, all payloads byte-synced.

## [0.1.58] - 2026-11-03

### Fixed

- **A gate that cannot load is silent no more.** `gate-hook.mjs` imported its
  siblings statically, so a partial payload made Node exit 1 BEFORE `main()` ran
  and print nothing on stdout — and a module-load throw is not something
  `main()`'s try/catch can catch. Claude Code treats "exit 1 without valid JSON"
  as a NON-BLOCKING hook error, so the floor and the veto vanished for the whole
  session while the session looked normal, and `--self-check` lived in the same
  module so it could not report it either. The imports are now dynamic: a load
  failure exits 0 with a `systemMessage` naming the gate as INACTIVE and says
  how to repair it (warn-but-allow, per the documented remedy). `doctor.mjs` no
  longer statically imports the hook — it spawned nothing and died on the same
  throw — and now proves the hook in a SEPARATE process (`--self-check`), where
  a non-zero exit or a load warning is a named FAIL. Pinned by
  `gate-hook.test.mjs` R1-R5 and `doctor.test.mjs` K12a-K12c.
- **`PostCompact` was a floor injection neither harness could deliver.** Claude
  Code gives PostCompact no decision control and DISCARDS its `systemMessage` and
  `continue` (documented `additionalContext` events are SessionStart,
  SubagentStart, PostModelSwitch); Codex's PostCompact accepts the common output
  fields only. Both re-fire `SessionStart` with `source:"compact"` after a
  compaction, which the repo's matcher-less SessionStart entry already receives.
  The entry is removed from both manifests, the handler is gone, and
  `harness-general.test.mjs` #7a-#7f now pins the ABSENCE plus the live
  injection on `SessionStart/compact` (the old assertion only checked that a
  `PostCompact` array existed — a shape assertion certifying a no-op).
- **The classifier missed ordinary Windows and PowerShell spellings.**
  `matchAtExecution` rebuilt the head from the raw word, so `git.exe push` and a
  quoted `"C:\Program Files\Git\cmd\git.exe" commit` passed as no action at all;
  it also split words on whitespace, so the quoted path was never one token. The
  program name is normalized once (separators and `.exe` dropped) and words come
  from the same quote-aware splitter `gitTargetDir` uses.
- **Recursive delete is keyed on the ACTION, not one spelling.** The table held
  the single literal `rm -rf`, so `rm -r -f`, `rm -fr`, `rm -f -r`,
  `rm -rfv`, `rm --recursive --force`, `Remove-Item -Recurse -Force`, `del /s /q`
  and `rd /s /q` were all open. They now gate, and non-recursive deletes
  (`rm -f`, `del dist`, `Remove-Item -Force`) stay open. `Remove-Item -Force`
  must never read as recursive — its `-Force` contains an `r`.
- **Publishing and remote state changes beyond npm are gated.**
  `pnpm publish`, `yarn publish`, `yarn npm publish`, `gh pr merge` and
  `gh release create` were open; each changes state one command cannot take back.
  Read-only gh subcommands (`gh pr view`, `gh pr create`, `gh release list`) and
  local package commands (`pnpm install`, `yarn build`) stay open.
- **A dry run and a help request are no longer gates.** `git push --dry-run`,
  `git commit --help`, `npm publish --dry-run` and the pnpm/yarn/gh equivalents
  were all vetoed — punishing the read-only way to CHECK the action. The
  exemption is narrow: `--help` counts only in the first argument position
  (`git commit -m "--help"` is a real commit) and `--dry-run` never counts as the
  value of an option that would still run the action
  (`git push -o --dry-run origin` pushes).
- **An `apply_patch` is judged by its targets, never by its text.** A patch whose
  CONTEXT line began with `git push` was vetoed (a false positive on
  documentation), while a patch that UPDATED or DELETED `.trust/progress.txt` was
  open — the ledger guard covered only `write`/`edit`. Patches now resolve their
  `*** Add|Update|Delete File:` targets for the ledger rule and never reach
  command matching; `multiedit`, `notebookedit` and `str_replace_editor` join the
  ledger guard. The pi, omp and dsh adapters gained the same target check.
- **The PreToolUse deny rides the DOCUMENTED decision field.** The hook emitted
  the legacy top-level `{"decision":"block","reason"}`, which Claude documents as
  DEPRECATED for PreToolUse (`block`/`approve` map to `deny`/`allow`). It now
  emits `hookSpecificOutput.permissionDecision:"deny"` with
  `permissionDecisionReason`, a form Codex also accepts, keeping the exit-0
  behaviour the probes proved (exit 2 + stderr fails open on Codex). Pinned by
  `gate-hook.test.mjs` H1/H1b; the live re-probe of the new field is an open IOU
  recorded in `docs/compatibility.md`.
- **`sync-payloads.mjs` repaired the real repo from a sandbox run.** The
  hermeticity the comment promised was never implemented: `MIRRORS_AVAILABLE`
  ignored the cwd, so the `--write` in `payload-sync.test.mjs` (run from a temp
  fixture) rewrote this checkout's `plugin/scripts` and `.opencode` mirrors —
  three tracked files silently changed, and the drift check went green on the
  NEXT run. The repo mirror set now applies only when the script runs from inside
  the repo it belongs to (D7 pins it).
- **Eleven of twelve skill mirrors had no drift guard.** Discovery walked only
  directories named `setup-tna`, so `expect-fail`, `fork-it` and `make-it-so`
  were content-different in `.agents/skills`, `.claude/skills` and
  `plugin/copilot/.agents/skills` while every setup-tna payload was clean (40
  files drifted: 3 content, 37 EOL-only). Skill mirrors are now discovered by
  structure in both shapes (flat install and categorized payload) and repaired.
- **Nineteen of forty-eight suites never ran in CI.** `ci-guard.mjs` M7 hardcoded
  the same 18 suites `ci.yml` already ran, so it could not see the opposite
  problem: every harness adapter suite (`veto-adapter`, `dsh-veto`,
  `dsh-fixlist`, `omp-fixlist`, `pi-discipline`, `pi-recorder`, `harness-general`,
  `veto-tool-coverage`, `reinject`) plus eleven others appeared in no job. All 19
  are wired, and new M8 derives the check from the filesystem and the workflow so
  a new test file cannot be born unwired.
- **Six skill descriptions blew the always-on budget.** `receipts` 505,
  `roast-my-code` 421, `root-cause` 388, `breakpoint` 344, `setup-tna` 308,
  `ship-log` 242 characters, inherited by every mirror. All are now under 200
  with the trigger vocabulary intact (`trigger-eval.mjs` green), pinned by
  `plugin.test.mjs` L1, and every classifier copy carries a drift pin so the
  grammar cannot diverge again (`veto-adapter.test.mjs` N1 over 40 commands,
  `dsh-veto.test.mjs` S1, both extended with the new coverage).
- **`skills-lock.json` shape is pinned, not guessed.** No `computedHash` could be
  reproduced with any of seven candidate algorithms and the `skills` CLI is not
  installed here, so regenerating them would be an invented record. J6/J7 now
  pin what IS verifiable: the lock lists exactly the canonical skills and every
  `skillPath` is that skill's own `SKILL.md`.

### Added

- **The file-budget guard became a ratchet, and it is wired in.** It was opt-in
  and connected to nothing, so this repo accumulated **80** over-budget files
  while every local gate stayed green — the guard only ever judged the staged
  delta, and it never ran. Splitting 80 files at once is a rewrite and an
  ignore line hides them, so `.filebudget-baseline.json` now pins each existing
  offender at its **measured** size as a ceiling: an offender may shrink freely
  but never grow, a file absent from the baseline gets no mercy, and re-pinning
  is the deliberate `--update-baseline` command. `--report` prints the measured
  set so a pin can never be written from a number nothing else reproduces, and
  H2-H4 make a stale, missing, or below-measured pin a test failure. Wired into
  `scripts/hooks/pre-commit` (staged delta) and CI (`--all`, the run that sees
  the 80). Proven able to fail: 900 appended bytes produced `GREW to ~11,383
  past its pinned ceiling of ~11,157` and exit 1.
- **`scripts/codex-reprobe.mjs` — the Codex recorder verdict is now one
  command.** The 0.163.0 measurement stands and the 0.166.0 re-probe was
  blocked on credentials, which left an open verdict that depended on someone
  remembering the probe shape. The script builds a temp `CODEX_HOME` with a
  marker hook on both `PreToolUse` (the control) and `PostToolUse` (the
  suspect) and returns a verdict: 0 recorder works, 1 recorder still broken,
  2 hooks never delivered (explicitly not a recorder verdict), 3 codex cannot
  run (unproven), 4 harness build failed. On this machine it correctly reports
  exit 3.
- `docs/compatibility.md` §Known limits, measured — the `Bash|PowerShell` Claude
  matcher (Write/Edit never reach the hook there), PostCompact's missing delivery
  path, Codex's re-trust requirement after any hook change, and the per-file
  token budget, now stated with its ratchet closure instead of as open work.
- `autonomy-ladder.test.mjs` H1/H2 — every veto-table row must have exactly 3
  cells and no row may repeat a >200-char evidence block. Measured 2026-11-03:
  the Claude row carried its whole evidence block twice (4 cells), which every
  index-based parser read as healthy.
- `plugin.test.mjs` H4 — **all six** shipped manifests must declare the released
  version, not the two H2/H3 happened to read. Until this release the Codex,
  Copilot, portable, and GitHub-marketplace manifests were compared by nothing,
  so a release could ship four installers still advertising the previous version
  while the gate stayed green. Proven able to fail: pointing
  `plugin/copilot/plugin.json` at 0.1.56 produced
  `H4 ... :: plugin/copilot/plugin.json: 0.1.56` and exit 1.

### Changed

- Two orphan documents (`docs/codex-test-prompt-2026-10-26.md`,
  `docs/codex-testing-flow-2026-10-26.md`) moved to `docs/archive/`; they were
  tracked with zero references.
- The Claude veto-table row's deny-shape IOU is replaced by the live 2.1.316
  result (deny proven, then allow proven), and the Codex row points at the
  committed re-probe instead of at a description of one.

## [0.1.57] - 2026-11-02

### Changed

- **The router's administrative fat is trimmed (§2 + §5), only unpinned rows
  went.** The three per-stage trigger rows duplicated the canonical chain in
  §3 (which is the mapping), `stress-test` merged into the large-feature row,
  and the §5 brief contract collapsed to one fence — the 6-section template
  now lives in `make-it-so`, whose delegation section owns the shape, with the
  filled example retained per AC4 (re-aimed at `doctor.mjs` because
  `validate.mjs` does not ship in the plugin payload). Measured: AGENTS.md
  3,672 → 3,602 tokens (git frame, bytes/4). The same pass caught a
  pre-existing time bomb: `gate-hook.test.mjs` K2 seeded a fixed claim date
  (2026-10-20) that aged past `RECEIPT_STALE_DAYS=14` and went permanently red
  on untouched `aa9a127` — fixtures now derive their dates from the clock
  (`daysAgo(n)`), so the "allowed" case stays fresh on any machine.

### Fixed

- **The repair path the doctor names actually works now.** Doctor C6 tells
  adopters with a stale install to run `node scripts/onboarding.mjs --refresh`
  — but the "refresh on a stamped tree" branch lived only inside the
  `--from-chat` handler, so a bare `--refresh` fell through to the interactive
  consent flow and aborted fail-closed on EOF (measured live on a real stamped
  tree). The named repair was a dead end. Fixed by extracting the refresh
  install path into `runRefreshInstall()` and calling it from both routes: a
  bare `--refresh` on a stamped tree now takes the install path directly
  (never re-asks consent), and a bare `--refresh` with no stamp refuses with
  the named "No consent stamp" step (the `--map-only` shape) instead of a
  consent prompt. Pinned fail-first by `onboarding.test.mjs` E8a/E8b
  (4 RED with the exact abort output before the fix, GREEN after).

- **A successful refresh no longer leaves the doctor warning "stale".**
  Nothing in the CLI ever wrote `.trust/tna-version` — doctor C6 reads it,
  but the marker could only exist if written by hand, so a refresh that
  landed every adapter still left the doctor warning "installed skills
  v0.1.53 < upstream" forever (measured 2026-11-02: the real stamp sat at
  0.1.53 through three releases). `runRefreshInstall()` now writes the
  marker, and the test ages the stamp to 0.0.9 first so it proves the
  version RISES rather than being inherited (E8c/E8d).

## [0.1.56] - 2026-11-02

### Changed

- **The router costs less to carry.** `AGENTS.md` went from ~4,392 to ~3,713
  tokens (152 → 138 lines) and `WORKFLOW.md` from ~1,265 to ~1,189, with no
  rule removed: the discipline floor that a harness re-injects after
  compaction is byte-identical before and after. Three moves, each one
  verified against the checks that pin it:
  (a) §5's per-harness adapter wiring moved to `docs/compatibility.md`, which
  already carried the veto table, the two-sided-proof rule, and the
  four-layer matrix — the router keeps the rule and the name, the docs keep
  the detail, and both guards (`eval.mjs` #35, `eval-adapter.test.mjs` #35)
  were retargeted to the file that now holds each marker (proven two-sided:
  deleting `tool.execute.before` from the doc reddens eval, restoring it
  greens it);
  (b) §2's two MANDATORY paragraphs and §6's seven retrospective bullets were
  compressed to their load-bearing literals — every marker the eval floor
  pins survives verbatim (compression that dropped
  `load_skills: ["root-cause"]` was caught red by the floor, not by review);
  (c) `WORKFLOW.md` rules 1/5/6 lost their duplication of AGENTS.md §1/§5/§7
  and now point at them. Rules 2, 3, 4, 7, 8, 9 and the four principles are
  untouched — rule 3 in particular cannot move (the floor extractor matches
  four literal law stems within a 12-line window).

  Deliberately NOT done: moving `WORKFLOW.md` rule 8 (verification honesty)
  into `receipts` or rule 9 (session hygiene) into `ship-log`. Checked before
  deciding — neither skill carries the failure-class taxonomy or the
  3-hour/150-message ceiling, so that move would ADD standing cost to a skill
  instead of removing it from the router. The trim stops where it stops being
  free.

### Removed

- **Cursor support is gone, all of it.** A relevance review of the router
  found Cursor absent from the AGENTS.md §5 adapter matrix while a full
  payload shipped for it; the rail was extended instead of either advertised
  or removed. Measured 2026-11-02: five harnesses carry a two-sided veto
  proof, Cursor carried a wired-but-never-fired deny contract — a claim
  without a live run. Deleted: `plugin/.cursor/` (~45 files: 12 skills,
  commands, hooks, gate-hook shim), `plugin/.cursor-plugin/plugin.json`,
  `.cursor-plugin/marketplace.json`, and `scripts/cursor-plugin.test.mjs`
  with its CI step. Docs stop mentioning it: the compatibility matrix row,
  the installation section, the README veto count (six → five harnesses),
  and the onboarding/spec discovery-dir note. The Cursor **text** directory
  `/cursor/plugins` is not a harness claim and stays where it is. This entry
  is the removal record, not a rewrite of what shipped before it.

## [0.1.55] - 2026-11-01

### Fixed

- **Doctor no longer FAILs on a correct payload install.** Two false
  FAILs, one class: doctor read "where the script lives" as "what the
  directory is". `repoMode` carried `|| cwd === ROOT`, so every
  distributed payload — `plugin/` in the checkout and the installed plugin
  cache — claimed repo mode and was held to the strict checkout contract
  (tracked hooks dir, tracked gate self-test), neither of which a
  distribution artifact carries. Separately, C8 folded "no
  `mandatory-gate.test.mjs`" into "self-test failed" and reported it as
  *"the classifier drifts from its keyword tables"* — a false diagnosis of
  the one component that was green (`sync-payloads.mjs` mirrors same-name
  `.mjs` only, so the payload never ships tests). Absence of the test is
  now its own input (`gateTestExists`): a FAIL naming the missing file in a
  checkout, a WARN naming the payload boundary otherwise. Measured on
  trust-no-agent 0.1.53 installed at `~/.claude/plugins/cache/…`: 2 FAILs
  before, 0 after. Pinned by doctor.test.mjs K9–K11.

- **The commit veto grades the repo the command targets.** Same class, one
  layer up: `receiptVerdict` and the evidence precondition both read
  `payload.cwd` — the directory the shell happened to be in — while
  `git -C <repo> commit` commits in `<repo>`. Measured live on this
  framework's own release commit: from an agent workspace holding a ledger
  and no `AGENTS.md`/CI, `git -C <repo> commit` was refused with *"no proof
  commands declared in &lt;workspace&gt;/AGENTS.md"* although the target repo
  declares 35, and the same action from the repo root was allowed. Both read
  the target now: the ledger and the allowlist come from the work tree the
  command names (`-C`, `--git-dir`, `--work-tree`, absolute, relative, and
  inline `-C<path>` forms, plus the `cd <repo> && git commit` spelling, which
  named the same target through shell state), falling back to the cwd when no
  target is named or the named one does not exist. A permissive cwd can no
  longer launder a bad target's receipt, and fresh test state in one repo no
  longer licenses a commit in another. Pinned by gate-hook.test.mjs P1–P7b and
  action-gate.test.mjs L1.

- **`git -C<path>` no longer slips past the irreversible gate.** The global
  option stripper recognized only the `--flag=value` spelling, so
  `git -Crepo commit` and `git -C. commit` stopped the strip loop at the
  first word and matched no pattern at all — a real commit passed both the
  gate and the veto (measured on the shipped 0.1.53 module: `gated:false`).
  Short flags with an attached value are now parsed as git's own grammar
  describes them. Pinned by action-gate.test.mjs K1–K3.

## [0.1.54] - 2026-10-30

### Fixed

- **Codex full gate via deny hook plus verified explicit evidence.**
  `record-test-evidence.mjs` is now shipped in the plugin payload and taught
  in the Codex install docs: `PreToolUse` denies without evidence, then the
  agent opens the gate with `--run` or `--from-log` (runner signature
  verified, forged logs refused, no `--pass` flag). Pinned by
  codex-plugin.test.mjs G1–G4. Measured limit stands: `PostToolUse` never
  spawns on Codex 0.163.0, so the automatic recorder stays silent there.
- **omp manual install copies all three adapters.** The docs copied only
  `tna-veto.ts`; the CLI installs veto + discipline + receipts-gate, so a
  manual copy ran a wall (deny without floor/mandatory/done). Pinned by
  onboarding-layers.test.mjs AC2c–AC2d.
- **Skill-count prose corrected to 12.** Three payload descriptions and one
  install line said 11 while the canonical tree holds 12 (setup-tna missing
  from the doctor fallback). Pinned by plugin.test.mjs K1–K4.

## [0.1.53] - 2026-10-26

### Added

- **Evidence recorder that reads real test signals.** Tool hooks previously
  recorded a pass from the *absence* of an error: `isError !== true` in the
  adapters, `!metadata.error` in the gate. A red suite that reported no error
  object wrote `testPassFresh: true` and the next commit was allowed — the
  exact failure the audit measured on 2026-10-25. Evidence now requires a
  positive exit-code signal (`exitCode` / `[exit code: N]` / explicit boolean);
  an unreadable result records NOTHING.
- **Explicit, verifiable evidence command.** `scripts/record-test-evidence.mjs`
  (`--from-log` for a captured run, `--run` to execute it) verifies a runner
  signature and refuses a forged log. Built for the two harnesses whose
  `PostToolUse` never arrives (Claude Code 2.1.305, Codex 0.163.0): the gate
  could DENY there but never OPEN. There is deliberately no `--pass` flag.
- **Per-harness install + update path.** `onboarding.mjs` installs hooks and
  skills per detected harness, `--refresh` reconciles drifted adapters and
  records their hashes, and `--undo` removes exactly what it created. `doctor`
  gained C10 (installed-adapter drift), C11 (stale skill-payload warning), and
  C12 (the real Claude Code install via `installed_plugins.json`).
- **PostToolUse hook wiring for Claude Code and Codex.** `PostToolUse` added to
  `plugin/hooks/hooks.json` and `plugin/hooks/codex.hooks.json`, pinned by
  tests, so the veto can be opened on those harnesses.

### Fixed

- **Broadened the test runner set that opens the gate.** `TEST_RUN` now covers
  vitest/jest/pytest/cargo/go/`npm run test:*` in addition to `*.test.mjs`,
  `npm test` and `bun test`. Measured on a real adopter (2026-10-26): a green
  `npx vitest run` wrote nothing while the veto refused every commit — a state
  file from 2026-10-23 was effectively permanent.
- **30-minute evidence expiry everywhere.** `readState` (canonical) and every
  adapter now read the `updatedAt` they already wrote — previously ignored, so a
  2026-10-23 state still opened the gate days later.
- **Non-shell shell tools covered.** omp/pi/dsh now run shell-execution tools
  (`eval`, `codemode`, `run_code`) and delegation payloads (`task`, `subagent`,
  `workflow`, `ralph`, BB `task`) in execution-position terms; `sudo`,
  `env FOO=1`, and `bash/sh -c "..."` no longer bypass the veto.
- **Heredoc bodies treated as data.** Writing a document that merely *mentions*
  a command was vetoed — twice while the report that found it was being
  written. Both sides now share one segmenter.
- **Ledger append-only on the shell path.** `>`, `Set-Content`, `Out-File` and
  `| tee` to `.trust/progress.txt` were open on all harnesses; only `>>` is
  allowed. Every denial is now appended to `tna-gate-log.jsonl` so the meter
  can count it.
- **Delegation arming actually reaches the tool call** (omp): `tool_call` again
  returns `{ input: ... }`, because omp only replaces the input when that key
  is present. The previous shape was silently discarded while doctor reported
  "PASS".
- **Receipt gate names its own antecedent.** `newestEntry` anchors on the
  newest `## <date>` partition instead of the last `#### Receipt` anywhere,
  and `logVeto` refuses a non-string cwd instead of writing to a literal
  `[object Object]` directory.

### Changed

- **Docs now state what is measured**, including two corrections: the dsh `web`
  profile is deny-proven (real composed tree), and the Codex row records a
  MEASURED LIMIT — `PostToolUse` runs on neither Codex 0.163.0 nor the observed
  Claude Code build, so those gates can DENY but not OPEN (audit-only).

## [0.1.52] - 2026-10-24

### Fixed

- **0.1.51 was incomplete: a `$schema` on the portable manifest shadows the
  Codex-native one, so the hooks still never loaded.** Measured on the released
  0.1.51 install (codex 0.163.0): `SessionStart` count stayed at 5 (omo only) —
  this plugin did not load — because `plugin/plugin.json` still declared
  `"$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json"`.
  Codex resolves the root manifest first and, when that file is a valid Agent
  Plugins manifest, treats it as *the* manifest: unknown fields there are
  discarded (a warning that never reaches a session) and
  `.codex-plugin/plugin.json` is **never consulted**. Dropping `hooks` alone was
  therefore not enough.

  Full matrix, each row a real `codex exec` counting the framework's
  `SessionStart` hook (a machine with omo contributes 5; 6 means loaded):

  | root `plugin.json` | `.codex-plugin/plugin.json` | loaded |
  |---|---|---|
  | `$schema` + `hooks` string | present | **no** (5) |
  | `$schema`, no `hooks` | present | **no** (5) |
  | `$schema` + `hooks` array | absent | **no** (5) |
  | no `$schema`, no `hooks` | present | **yes** (6) |
  | no `$schema` + `hooks` array | absent | **no** (5) |
  | absent | present | **yes** (6) |

  Shipped shape, now pinned by the C/F checks: `plugin/.codex-plugin/plugin.json`
  carries the `$schema` **and** `"hooks": [ "./hooks/codex.hooks.json" ]`;
  `plugin/plugin.json` carries **neither** key. Proven live on the shipped shape:
  `codex exec` committing → `hook: PreToolUse Blocked`, router error quoting the
  framework's reason, **no commit landed**, veto log +1.

- **The release-before-verify mistake, named.** 0.1.51 was cut, tagged, released
  and pushed before the live probe on the *installed* plugin was run; the probe
  then showed it did not load. The manifest-shape tests were green throughout
  because they pinned the shape I had reasoned to, not the shape a harness
  actually loads. The C/F checks now encode the measured matrix, and the ledger
  entry for this unit records the failed release rather than hiding it.

### Added

- **`scripts/codex-plugin.test.mjs` C7, F12, F13** — the shadowing rule is now
  pinned from both sides: the portable manifest must declare no `hooks` and no
  `$schema`, and the Codex-native manifest must declare the `$schema`.

## [0.1.51] - 2026-10-24

### Fixed

- **The Codex plugin now registers its hooks at all — the veto was dead for two
  releases while everything looked correct** (measured on codex 0.163.0,
  2026-10-24). `plugin/plugin.json` carried `"hooks": "./hooks/codex.hooks.json"`
  as a **string**, on a manifest declaring the Agent Plugins schema. Codex's
  loader does not know that field in this schema and discards it — with a warning
  that never reaches a normal session:
  `WARN agent_plugin_manifest: ignoring unknown Agent Plugins manifest field …
  field="hooks"` (and `field="skills"`). So all four framework hooks
  (`SessionStart`, `PostCompact`, `UserPromptSubmit`, `PreToolUse`) were
  unregistered: `codex` → `/hooks` → `PreToolUse` listed only the user config and
  omo, the floor was never injected by the hook, and no irreversible call was ever
  vetoed. The previous test pinned exactly that dead shape (`C5` asserted `hooks`
  is a *string*), so a green suite certified the bug.

  Fix, in two parts because Codex reads the root manifest first and an unknown
  field there **shadows** the native one instead of falling through:

  - new `plugin/.codex-plugin/plugin.json` — the Codex-native manifest, with
    `"hooks": [ "./hooks/codex.hooks.json" ]` (an **array** of hook-file paths,
    the shape a working Codex plugin on this machine uses);
  - `plugin/plugin.json` loses its `hooks` key entirely — it stays the portable
    Agent Plugins manifest for every other tool, and the key must not be there.

  Measured matrix, each row a real `codex exec` counting the framework's
  `SessionStart` hook (a machine with omo contributes 5; 6 means this plugin
  loaded): root(`$schema` + hooks string) + native → **5, not loaded**;
  root(`$schema`, no hooks) + native → **6, loaded**; root(no `$schema`, hooks
  array) with no native manifest → **5, not loaded**.

  Proven live after the fix: `codex exec` committing → `hook: PreToolUse Blocked`,
  router error quoting the framework's reason, **no commit landed**,
  `.trust/tna-gate-log.jsonl` +1; and the same session received the injected
  discipline floor. Fail-first: `F1`–`F11` written first and observed RED (`F1`
  missing native manifest; `F11` root declares `hooks`), then GREEN.

### Added

- **`scripts/codex-plugin.test.mjs` F-series: the manifest shape Codex actually
  loads is now pinned, including the shadowing rule** (`F11`: the portable
  manifest must declare no `hooks` key). A test that pins the *declared* shape
  without pinning *loading* is how this bug survived two releases; the F-series
  records the measured matrix in its comment so the next editor cannot
  "simplify" the two-manifest split away.

## [0.1.50] - 2026-10-24

### Added

- **`roast-my-code` carries a review-loop contract: the fix/re-review cycle is
  now bounded** (2026-10-24 review-loop audit). A review that finds something
  opens a loop — fix, re-review, new findings, fix again — and an agent author
  plus an agent reviewer can keep each other busy indefinitely, each round
  surfacing one more thing. Nothing in the skill bounded it: the termination
  contract (success condition / hard cap / terminal action) governed
  `make-it-so`'s repair rounds, but not the review those rounds run, and the
  caller entered the loop without naming a cap. The skill now declares its exit
  before round 1 — categorical success condition (every `Critical`/`Required`
  fixed or dismissed with a reason, no new `Critical`), **hard cap 3 rounds**
  (raising it is a human `Ruling:`, never a self-extension), terminal action
  (report still-open findings, hand the decision to the human). Three
  convergence rules land with it: round 2+ re-reviews only
  `git diff <last-reviewed-sha>...HEAD`, a finding is never posted twice (it is
  marked *unresolved*), and a recurring finding is fixed as a class at the
  source. `make-it-so` names the cap where the loop is entered, and the
  `docs/skills/` mirror pages carry the same contract. Encode twice: prose in
  both skills + eval check 51 (HARD), which failed by name on all eight markers
  before the prose existed.

### Fixed

- **The Codex PreToolUse deny now uses the only shape codex actually
  enforces: exit-0 + stdout JSON `{"decision":"block","reason"}`** (probe
  14/15/16 on codex 0.159.2, commit 2555907): the previous exit-2+stderr
  contract FAILS OPEN — codex surfaces it as the generic "hook exited with
  code 2" Failed arm and lets the call proceed, so every probe commit
  landed (probes 6-13). The deny shape is the same one documented for
  Claude Code's PreToolUse, so both harnesses now share one contract;
  `denyPreTool` writes the JSON via `writeSync(1, …)` (Windows flush).
  Fail-first: test H1 RED against the exit-2 emitter, then 54 ok after
  the fix; tests H1/M3/J1/K1/K3/K4 rebound to the new contract. Mirror
  `plugin/scripts/gate-hook.mjs` synced zero-drift via sync-payloads.

## [0.1.49] - 2026-10-22

### Fixed

- **`gate-meter.mjs` ships in the payload, and the guards that missed it can now see it** (F2 residual, same class as 0.1.47's entry): `plugin/scripts/doctor.mjs` loads the meter with `await import('./gate-meter.mjs')`, but the payload never carried that file — every adopter's doctor printed "gate meter could not run" while `node scripts/plugin.test.mjs` exited 0. Both discovery mechanisms were structurally blind to it: G2's citation collector matched only `scripts/x.mjs` and `from './x.mjs'`, never `import('./x.mjs')`, and I1 closed over a hardcoded `required` set that did not name `doctor.mjs` at all. G2 now collects the dynamic-import shape and lists `gate-meter.mjs` in `SHIP_LIST`; I1 derives its subjects from the files the payload actually ships (plus a guard that the list is non-empty) and reads dynamic imports too — so the closure check enumerates what is distributed instead of what someone remembered. Proven fail-first: with the payload file removed, G2 and I1 both fail by name; with it shipped, all three run green.

## [0.1.48] - 2026-10-22

### Fixed

- **The Claude Code adapter now records test evidence automatically
  (PostToolUse) and the receipt veto matches commands at execution
  position.** The live veto proof on 2026-10-22 (v0.1.47 payload: 3
  denials, 1 allow) exposed three findings, all closed: (1)
  `plugin/hooks/hooks.json` wired only `PreToolUse`, so `testPassFresh`
  was never set by the session's own test runs — the veto stayed shut
  until evidence was entered by hand; the `PostToolUse`
  (Bash|PowerShell) hook now feeds the same observeAfter seam
  opencode's `execute.after` uses. (2) `receiptVerdict`
  whole-string-matched `git commit`, vetoing a read-only compound
  command whose heredoc body merely mentioned it; matching now runs
  through `classifyAction`'s execution-position matcher (heredoc
  bodies and quoted mentions are data, not commands). (3) The deny
  reason for a compound command named the whole prefix — the reason
  now names the matched irreversible action. Fail-first: L1/L2
  (evidence recording), M1/M2 (execution-position match, RED state
  reproducing the veto log), N1/N2 (hooks.json wiring) all observed
  RED before the fix; suites `gate-hook.test.mjs` (54 ok),
  `action-gate.test.mjs`, `tna-portable.test.mjs`, `plugin.test.mjs`
  green after.
- **`tickets.mjs` gates on tickets validated, not directories found** (F2 residual): an existing-but-empty `.trust/<slug>/issues/` directory produced `OK: ticket graph valid in 1 directory.` and exit 0 — a green receipt for a graph that was never written, the same "silent OK over nothing" class F2 exists to kill. The CLI now counts the tickets `validateDir` actually parsed and exits 1 with `validated zero tickets` when that count is zero. An explicitly named issue directory that does not exist is rejected up front (it previously validated a phantom dir and exited 0), and the OK line reports the ticket count.
- **The CI ticket-graph smoke step validates a committed fixture**: a bare `node scripts/tickets.mjs` cannot pass on a fresh checkout, because `.trust/` is gitignored and no graph can be committed there. The step now runs against `scripts/tickets-fixture/issues`, which proves the happy path end-to-end; the negative contracts (no `.trust/`, empty graph dir, missing explicit dir) are covered by `scripts/tickets.test.mjs`, which now spawns the real CLI instead of only importing `validateDir` — the gap that let 35 green suites coexist with a red CI.

## [0.1.47] - 2026-10-22

### Fixed

- **The plugin payload now ships the scripts it cites (F2)** — the payload's
  skills and hooks cited 7 `scripts/*.mjs` files that `plugin/scripts/` never
  shipped: an adopter following any citation hit a file that did not exist
  (ERR_MODULE_NOT_FOUND or a dead reference) while every in-repo test stayed
  green, because the tests ran against the repo tree that has the files. Now
  shipped: `corrective-tier.mjs`, `doctor-checks.mjs`, `doctor.mjs`,
  `ledger-audit.mjs`, `stale-probe.mjs`, `tickets.mjs` (16 files total in
  `plugin/scripts/`), byte-identical to the repo copies. `eval.mjs` is the
  deliberate exception — it is the repo's own CI gate, adopted projects do
  not receive it, and its adopter-facing citations were revoked in the same
  change (the receipts/ship-log/setup-tna prose now names the shipped
  scripts, and the AGENTS.md §5 VERIFY example uses `node scripts/doctor.mjs`).
- **stale-probe.mjs roots its default lessons file at the graded project**
  (F2): the default is `<cwd>/.trust/lessons.md`, never the script's own
  install dir — resolving from `import.meta.url` would probe the plugin
  copy's nonexistent tier while reporting OK over the adopter's real one
  (the wrong-tree green receipt class). An explicit `--file` that does not
  exist now fails loudly (exit 1, "not found") instead of reporting OK over
  silence.
- **tickets.mjs roots its ticket-graph scan at the graded project** (F2):
  with no arguments it validates every `.trust/<slug>/issues/` under the
  CURRENT WORKING DIRECTORY, never the script's own install dir; finding no
  graphs it exits 1 with an actionable message ("run this from the project
  root whose tickets you want validated") instead of a silent OK.
- **Every staleness verdict was measured in a mixed frame, so the window's
  edge depended on the host's UTC offset.** A ledger heading (`## YYYY-MM-DD`),
  a lesson date (`[YYYY-MM-DD]`), and a `--now` argument all name a CALENDAR
  DAY; each was parsed as UTC midnight and subtracted from a raw `now`
  instant. East of UTC the edge day read one younger (a lesson on day 21
  classified `fresh`, keeping its power to gate live work); west of UTC it
  read one older (`ledger-audit` excluded an entry the calendar includes,
  silently, with zero findings); the `stale-probe` CLI — whose `--now` parse
  landed on the PREVIOUS local day west of UTC — printed an `as of` day its
  classifications never saw. Fixed in all six seams by normalising both sides
  to one local calendar-day frame before subtracting, and by parsing a date
  argument at local noon so the instant lands inside the named day under any
  offset: `receipt-enforcement.mjs` (`receiptStatus`, `reVerifyClaim`),
  `stale-probe.mjs` (`classify`, the CLI `--now`, the `as of` header),
  `autonomy-ladder.mjs` (`decay` and its CLI parser), `corrective-tier.mjs`
  (`checkStarve`), `ledger-audit.mjs` (the recency window and the
  heading-label year). Each seam carries a test that pins the zone and
  requires the same verdict from `Asia/Jakarta`, `America/Los_Angeles`,
  `UTC`, and `Pacific/Kiritimati` — the previous suites only ever ran in the
  host's ambient zone, which is why the defect survived them.
- **plugin.test.mjs G2 derives its required-file set from the payload's own
  citations** instead of a hand-pinned list — a file the payload cites must
  resolve to a shipped, byte-identical copy, so the next forgotten script is
  caught by construction. The owner's explicit ship list is pinned literally
  alongside it (a file named for shipping must ship even if nothing cites
  it); `eval.mjs` and `*.test.mjs` are documented exceptions (repo-internal
  CI harness).

### Added

- **Trigger-eval floor (`scripts/trigger-eval.mjs`)** — the deterministic
  description check for the framework's own 12 skills (origin: adoption
  research 2026-10-20, candidate #6): a vocabulary floor (each description
  carries the trigger words users actually say), a pairwise collision check
  (error >= 75%, warn >= 50% lexical similarity), and a "Use when" clause
  requirement on model-invoked skills. Keyless and CI-safe; wired into both
  CI jobs. First run found 3 real description defects (fixed: fork-it,
  ship-log).
- **Impractical-test valve for Iron Law 2** — `expect-fail` §The
  impractical-test valve (origin: TNA eval review 2026-10-20,
  candidate #5): the law's only documented exit is the missing-seam finding
  plus a `Ruling:` with its cost — never a silent skip. Closes the collision
  with documented fail-first escape hatches. Enforced by eval check #50
  (HARD).

### Changed

- **Skill descriptions sharpened** (found by the new trigger-eval floor):
  `fork-it` and `ship-log` now carry their trigger vocabulary and "Use
  when" clause in the description; mirrors byte-synced.
- **README install blocks corrected against fresh probes** — the Copilot
  block now teaches the real path (`npx skills add` → `~/.copilot/skills`;
  the `copilot` CLI has no plugin subcommand), and an update note teaches
  `claude plugin update` for installs pinned to an older recorded version.
- **README diagrams as transparent PNGs** — both Mermaid blocks replaced
  with `<picture>` elements (light + dark variants, 2× scale) because the
  GitHub mobile app does not render Mermaid; sources (`.mmd`) and the
  puppeteer config are committed under `assets/` for regeneration.

## [0.1.46] - 2026-10-20

### Added

- **Trigger-eval floor (`scripts/trigger-eval.mjs`)** — the deterministic
  description check for the framework's own 12 skills: a vocabulary floor
  (each description carries the trigger words users actually say), a
  pairwise collision check (error >= 75%, warn >= 50% lexical similarity),
  and a "Use when" clause requirement on model-invoked skills. Keyless and
  CI-safe; wired into both CI jobs. First run found 3 real description
  defects (fixed: fork-it, ship-log).
- **Impractical-test valve for Iron Law 2** — `expect-fail` §The
  impractical-test valve: the law's only documented exit is the
  missing-seam finding plus a `Ruling:` with its cost — never a silent
  skip. Closes the collision with documented fail-first escape hatches.
  Enforced by eval check #50 (HARD).

### Changed

- **Skill descriptions sharpened** (found by the new trigger-eval floor):
  `fork-it` and `ship-log` now carry their trigger vocabulary and "Use
  when" clause in the description; mirrors byte-synced.
- **README install blocks corrected against fresh probes** — the Copilot
  block now teaches the real path (`npx skills add` → `~/.copilot/skills`;
  the `copilot` CLI has no plugin subcommand), and an update note teaches
  `claude plugin update` for installs pinned to an older recorded version.
- **README diagrams as transparent PNGs** — both Mermaid blocks replaced
  with `<picture>` elements (light + dark variants, 2× scale) because the
  GitHub mobile app does not render Mermaid; sources (`.mmd`) and the
  puppeteer config are committed under `assets/` for regeneration.

## [0.1.45] - 2026-10-20

### Added

- **Payload sync generator (`scripts/sync-payloads.mjs`)** — mirror
  consistency by DISCOVERY, not by remembered lists. Walks the tree for
  every real `setup-tna` payload root plus every `AGENTS.md`/`WORKFLOW.md`
  outside the repo root (router mirrors by constitution) and same-name
  `scripts/*.mjs` mirrors; default mode exits 1 naming any drift,
  `--write` repairs. New fail-first guard `scripts/payload-sync.test.mjs`
  (CI step added); junction/symlink install state (local `.claude/`-style
  installs) is excluded by structure, never followed.

### Fixed

- **Real drift the remembered lists had missed** — the zero-drift sweep
  found and repaired 12 stale mirror files: pre-0.1.39 veto adapters
  (`veto-hooks/{omp,pi}/tna-veto.ts`, missing the per-command cwd fix) in
  the `.agents/` install surface and the entire copilot payload, plus
  pre-hardening `overlay-registry.mjs`/`floor-composer.mjs` in
  `plugin/scripts/`. Every prior byte-sync pin stayed green through this
  drift because each pin enumerated its own partial list of mirrors —
  the generator replaces the lists.

### Changed

- **Router slim (AGENTS.md 21.6 KB → 15.6 KB, −28%)** — origin stories,
  probe narratives, and duplicated explanations removed; every rule
  statement and every eval-pinned phrase kept verbatim. Provenance
  (origin, rationale, undo) lives in `docs/rule-inheritance.md`, which
  already carried it — the router now carries rules, not stories.
  All 7 distributed router copies re-synced byte-identical.

### Removed

- README: the Cursor install block — no marketplace listing exists yet
  (submission pending), and every command-shaped path was fiction or
  premature: the cursor CLI has no plugin subcommand (probed), and
  `/add-plugin` only searches the curated marketplace. The block returns
  with the real marketplace install shape once the listing is approved;
  pin E1/E2 in cursor-plugin.test.mjs now enforces the absence (and the
  comment carries the flip instructions).

## [0.1.44] - 2026-10-19

### Fixed

- **Shipped-plugin import closure (the omp failure class, generalized)** —
  `plugin/scripts/` shipped `gate-hook.mjs` but not the `onboarding.mjs`
  and `receipt-enforcement.mjs` it imports: every real Claude Code / Codex
  install crashed at import time (exit 1 per session prompt, floor never
  injected) while in-repo tests stayed green. Both modules now ship in the
  payload; new pins I1/I2 in plugin.test.mjs walk the plugin import
  closure mechanically instead of trusting a remembered file list.
- **README: the Cursor install path is real** — the `cursor plugin
  marketplace add` / `install` block was a Claude/Codex-shaped fiction
  (probed: the cursor CLI has no plugin subcommand). The README now gives
  the documented local-plugin folder (`~/.cursor/plugins/local`) and the
  UI paths; pin E1/E2 in cursor-plugin.test.mjs forbids the fictional
  CLI shape from returning.

### Changed

- README: the Cursor install block moved below GitHub Copilot — the
  marketplace-CLI harnesses lead; the local-folder path follows.
- skills-lock.json: refreshed the stale `setup-tna` computedHash from a
  live `npx skills add` probe (fresh-vs-committed lock now 12/12
  identical); pin J1 guards every locked path's existence (CI-stable).

## [0.1.43] - 2026-10-19

### Added

- **File token budget guard (opt-in)** — `scripts/file-budget.mjs`
  blocks any staged file over a token budget (tokens ≈ bytes/4, default
  5,000), ignoring lockfiles, minified bundles, binary content, and
  `.filebudgetignore` entries; the block message carries the split
  instructions. Flags: `--all` (audit the whole index), `--limit=N`.
  Ships in every setup-tna skill payload (nine byte-identical copies,
  pinned by N-series checks in `scripts/file-budget.test.mjs`) and is
  registered in CI. Docs: the new "File token budget guard (opt-in)"
  section in docs/installation.md.

### Changed

- README: removed an external repository example from the
  bring-your-own-workflow list — no external attributions in tracked
  files; the other examples stay.

## [0.1.42] - 2026-10-19

### Added

- **GitHub Copilot marketplace manifest** —
  `.github/plugin/marketplace.json` (the location `copilot plugin
  marketplace add nadiwerk/trust-no-agent` looks for first) lists the
  trust-no-agent plugin with source `./plugin` and a version matching the
  payload manifest; the README Copilot install block now mirrors the
  Claude Code / Codex two-command shape (`marketplace add` +
  `plugin install`). New pins B11–B16 in marketplace-copilot.test.mjs
  (manifest exists, parses, lists the plugin, source resolves on disk,
  listed version == payload version).
- **README: uniform two-command install blocks** — the Cursor and
  GitHub Copilot install blocks now mirror the Claude Code / Codex shape
  (`<tool> plugin marketplace add nadiwerk/trust-no-agent` +
  `install trust-no-agent@trust-no-agent`), and the per-block explanation
  paragraphs are folded into the single shared explanation after
  "Any other harness".

## [0.1.41] - 2026-10-18

### Added

- **Cursor marketplace listing** — `.cursor-plugin/marketplace.json` lists
  the trust-no-agent plugin (source `./plugin`), mirroring the
  `.claude-plugin/marketplace.json` pattern: the plugin is now
  marketplace-installable, not just checkout-installable.
- **GitHub Copilot payload** — `plugin/copilot/` ships the AGENTS.md router
  (Copilot's coding agent reads it natively), the 12 skills via the Agent
  Skills standard (`.agents/skills/`), and the veto-hooks adapters;
  manifest + marketplace listing (`.agents/plugins/copilot-marketplace.json`)
  mirror the claude/codex pattern. New fail-first guard:
  `scripts/marketplace-copilot.test.mjs` (manifest shape, byte-identity of
  payload copies, marketplace listings), registered in CI.
- **README: Copilot install block** — the Install section covers Copilot:
  point the coding agent at a checkout, AGENTS.md router live, skills via
  the standard path.

### Added

- **Cursor install in the README** — the Install section gains a Cursor
  block (plugin install from the repo checkout, what the veto hooks cover,
  AGENTS.md natively read) and the harness counts are updated: the veto
  layer reaches six harnesses, the TNA gates core runs on all six, and the
  honest-limits line now says five harnesses await live proof (Cursor
  joined the doc-first group).

### Added

- **Cursor plugin payload: the veto layer reaches Cursor** — a Cursor
  Plugin manifest (`.cursor-plugin/plugin.json` declaring skills,
  commands, hooks), a `hooks/hooks.json` wiring `beforeShellExecution`,
  `sessionStart`, and `preCompact` through a thin event-name shim
  (`.cursor/scripts/gate-hook-shim.mjs`) onto the shared gate-hook brain —
  the same classifier Claude Code and Codex use, exit-2 block contract.
  New fail-first guard: `scripts/cursor-plugin.test.mjs` (manifest shape,
  hook wiring, shim thinness — no pattern duplication, block-contract
  forwarding, honesty of the compatibility row), registered in CI.
  Compatibility row updated honestly: doc-first WARN until a live deny
  fires on a real Cursor session (documented Cursor caveats: malformed
  hook JSON fails open, `ask` decision not enforced on
  beforeShellExecution).

## [0.1.40] - 2026-10-18

### Added

- **Cursor plugin: the veto layer reaches Cursor** — a Cursor Plugin
  manifest (`.cursor-plugin/plugin.json`) declaring skills, commands, and
  hooks; `hooks/hooks.json` wiring `beforeShellExecution`, `sessionStart`,
  and `preCompact` through a thin event-name shim
  (`.cursor/scripts/gate-hook-shim.mjs`) onto the shared gate-hook brain —
  the same classifier Claude Code and Codex use, exit-2 block contract.
  New fail-first guard: `scripts/cursor-plugin.test.mjs`, registered in CI.
  Compatibility row updated honestly: doc-first WARN until a live deny
  fires on a real Cursor session.
- **Cursor install in the README** — the Install section gains a Cursor
  block and the harness counts are updated: the veto layer reaches six
  harnesses, the TNA gates core runs on all six, and the honest-limits
  line now says five harnesses await live proof.

### Fixed

- **The omp/pi veto adapters were runtime-broken — fixed** (second bug
  report from the same omp user): both `tna-veto.ts` files called
  `readFileSync` without importing `node:fs` — the veto blocked FOREVER
  even with fresh test evidence. Runtime-verified in both branches.
- **The private ledger is append-only, now mechanically** (ledger-overwrite
  incident): a `write`/`edit` targeting `.trust/progress.txt` is vetoed
  regardless of evidence; bash overwrite forms gated; `>>` stays open.
- **Veto adapters resolve cwd per-command** (the deny-path anomaly):
  evidence is read from the PROJECT the command runs in, not the harness
  process cwd — a stale harness-cwd state file no longer opens the gate.

### Changed

- **design.md names where trust is built** — the four ground levels and
  the strict leverage ordering, stated in the framework's own vocabulary.
- README polish carried from the previous Unreleased (five pillars, TNA
  gates, honest limits, table alignment, four questions, verification
  gates current-suite).

## [0.1.39] - 2026-10-18

### Fixed

- **Veto adapters resolve cwd per-command** (origin: omp user deny-path
  report 2026-10-18, hypothesis confirmed by elimination): the omp adapter
  read evidence via the HARNESS process cwd — a harness launched from a
  parent directory (or another checkout) with a stale
  `testPassFresh: true` state file opened the gate for commits whose own
  project had no evidence at all; that is the deny-path anomaly their
  receipt reported as INCONCLUSIVE. Both adapters now resolve the project
  cwd per-command (event cwd → ctx cwd → harness cwd last), verified by a
  three-tree runtime test (project-with-evidence → allow,
  project-without → block, stale harness-cwd state → ignored). The omp
  adapter also gains the pi adapter's ctx fallback, and the denial reason
  continues to embed the resolved state path so "(missing)" vs "true" is
  distinguishable in the wild.

## [0.1.38] - 2026-10-18

### Fixed

- **The omp/pi veto adapters were runtime-broken — fixed** (second bug
  report from the same omp user, on the v0.1.37 adapters): both
  `tna-veto.ts` files called `readFileSync` without importing `node:fs`,
  so the handler threw `ReferenceError` inside `readEvidence`, the catch
  swallowed it, and every read resolved "(missing)" — the veto blocked
  FOREVER even with fresh test evidence (fail-closed into uselessness;
  reproduced locally before the fix). The adapters now import what they
  call, verified at runtime in both branches (fresh evidence → allow, no
  evidence → block). New runtime-correctness pins L1b/L4b: the shipped
  adapter must self-contain its fs identifiers — a copied-but-broken file
  can never pass green again (RED observed: `unresolved: readFileSync`
  on both adapters before the import landed).


- **The private ledger is append-only, now mechanically** (ledger-overwrite
  incident 2026-10-18): a `write`/`edit` targeting `.trust/progress.txt` is
  vetoed by the shared classifier regardless of evidence — fresh test
  evidence cannot restore overwritten history. Bash overwrite/truncate
  forms naming the ledger are gated too (doubt blocks); the append form
  (`>>`) stays fail-open because appending IS the contract. Ordinary
  writes, state files, and onboarding.json stay fail-open (H4 suite).
  New H-series pins in action-gate.test.mjs (RED observed first: 13 H1/H2/H3
  FAILs + H6 before the classifier knew the ledger). Ships to every
  harness through the shared core: opencode plugin (vendored copy synced),
  Claude Code and Codex hooks (gate-hook.mjs reads the same classifier).

### Changed

- **design.md names where trust is built** — the four ground levels (shape
  the ground, let the machine check, say it in words, spend a human) and
  the strict leverage ordering (the closer a fix sits to the code, the
  more it compounds), then states the framework's position in one line:
  this framework is that principle built out — the enforcement ladder is
  the ordering as an operating procedure, the gates and veto are level 2
  made mechanical, and the honest-limits boundary is where a human
  judgment begins.

## [0.1.37] - 2026-10-17

### Fixed

- **The omp/pi veto adapters ship in the release now** (bug report from an
  omp user, root cause confirmed): the two `tna-veto.ts` adapters lived
  under gitignored `.trust/` and were never committed — v0.1.35 and
  v0.1.36 shipped the onboarding copy CODE but not the payload, so
  onboarding failed open with "Veto hook (omp): source not found -
  skipping" and the veto stayed off. The adapters moved to the tracked
  `veto-hooks/{omp,pi}/tna-veto.ts` and byte-identical copies ride every
  skill payload (`veto-hooks/` sibling of each `scripts/`, 7 locations);
  onboarding resolves them relative to its own location, so both repo
  checkouts and skills-installed trees work. New release-integrity pins:
  the adapters must be git-tracked and byte-identical across all payloads
  (L0a/L0b/L0c, RED observed first — the checks the release needed all
  along), and the L-series no longer seeds a synthetic fixture: it copies
  the real shipped files, so a missing payload can never pass green again.
  Verified end-to-end from the adopter's path: payload copy -> omp tree ->
  onboarding -> `~/.omp/agent/hooks/pre/tna-veto.ts` == canonical, no
  "source not found", stamp records the copy.

### Changed

- **README: the three skill tables are pipe-aligned** — all 18 table lines
  now share the same global column widths, so pipes land at identical
  positions across Engineering, Discipline, and Meta: vertical lines drawn
  across all three tables are straight, matching the reference image. The
  eval's user-invoked check was widened to accept padded columns
  (`| `name`   | user   |`), keeping the pin alive.

- **README: honest limits gains the veto-proof limit** — the live denial
  proofs exist on OpenCode; the other four harnesses' deny contracts are
  wired from documented hook APIs but not yet proven by a live run
  (doc-first in the compatibility matrix, review-by 2026-11-13).
- **README: "thirty gates" freed from the count** — the pinned number rotted
  (34 script steps in CI today); both mentions now say "the full gate
  suite", matching the framework's own rule that a claim without fresh
  verification is a rumor.

### Changed

- **README: the TNA gates are named** — a new enforcement-layer bullet
  introduces the named core (`tna-gate` evidence recording +
  `action-gate` irreversible-command classification), and the veto
  bullet now states the four blocked command patterns and corrects the
  harness count four → five (OpenCode, Claude Code, Codex, OMP, Pi).

### Changed

- **README: four questions, not two** — the intro adds "why does the same
  bug keep coming back?" (lesson capture + rule promotion) and "can I trust
  the agent with destructive actions?" (sign-off veto) to the existing
  correctness and next-step questions.
- **README: bring-your-own is any repo, not four** — the example repos stay
  but now close with "and yours?" so the section says what it always meant:
  any workflow, any skill set, same trust layer.

### Changed

- **README: the core loop explained stage by stage** — claim, evidence,
  receipt, guardrail each get a table row (what happens, what makes it
  honest) instead of one buried prose sentence; the loop stays bold prose,
  keeping exactly one fenced chain line in the README (eval pin).
- **README: the verification gates updated to the current suite** — each of
  the four repo commands now names the property it proves (structure /
  discipline / tickets / doctor), the stale recorded outputs are replaced
  with gate roles, and CI's full-suite scope (changelog-guard,
  plugin-mirror, ledger-audit, onboarding, receipt-enforcement, and more)
  is stated instead of implying four commands are all there is.

### Added

- **README carries the site's five pillars**: the core, the verification
  gates, and the ledger sections added (the chain and the Iron Laws were
  already there) — README and the landing page now tell the same story,
  and the canonical-chain eval pin still holds (exactly one fenced chain
  line; the core loop renders as bold prose, not a second fence).

## [0.1.36] - 2026-10-17

### Added

- **Onboarding fixture M3/M3b/M4** (`scripts/onboarding.test.mjs`): the
  workflow-choice contract is now proven for all three values, not one —
  `tna-chain` and `both` record in the stamp (M3, M4), and a mapping-only
  re-run on a stamped tree preserves the recorded choice instead of
  dropping it (M3b). M3/M3b caught a real bug fail-first: the mapping-only
  stamp rewrite did not carry `workflowChoice` through — fixed in
  `scripts/onboarding.mjs` (payload copies re-synced byte-identical).
- **Bring-your-own docs completed** (repositioning ticket 2): the
  "Bring your own workflow" section in `docs/installation.md` (both
  postures, workflow-choice stamp tie-in, identical enforcement),
  contributor positioning in `CONTRIBUTING.md` (trust layer is the
  identity; domain-skill and enforcement contributions equally welcome),
  and the philosophy behind the separation in `docs/design.md` (trust
  and workflow are separable; gates are workflow-agnostic).
- **Reply-shape rule in the router** (§6): no preamble/recap/closers, lists
  capped at 5 items (split into ranked groups beyond that), matter-of-fact
  errors — for every reply, receipts included. Prose in the §6 bullet and
  `docs/chat-receipt.md` §Reply shape; mechanically enforced by eval
  check 49 (encode-twice).


## [0.1.35] - 2026-10-16

### Added

- **The veto layer reaches OMP and Pi**: both harnesses have a real
  `tool_call` block contract (research replaced the outdated "no hook
  surface observed" assumption in the compatibility matrix). New
  `tna-veto.ts` adapters — hooks/pre for OMP (`~/.omp/agent/hooks/pre/`),
  extensions for Pi (`.pi/extensions/`) — classify shell commands via the
  same tna-gate core (IRREVERSIBLE_PATTERNS + `.trust/tna-gate-state.json`)
  and block irreversible actions without fresh test evidence. The existing
  fail-open discipline hooks are untouched (veto is additive).
- **Onboarding distribution**: consenting to hooks on an OMP or Pi tree
  copies the adapter (never clobbering a pre-existing copy), records it in
  the stamp (`vetoHookCopiedOmp` / `vetoHookCopiedPi`), and `--undo`
  removes exactly what onboarding copied. L1–L6 fixtures proven RED→GREEN.
- `detectHarness` now reads project-local `.omp` and `.pi` dirs.

### Fixed

- `docs/jev-vs-tna-gates.md` comparison table corrected against source
  before publication (a draft claim that TNA vetoes `git reset --hard`
  was false — the patterns are commit/push/publish/rm -rf only).

## [0.1.34] - 2026-10-16

### Added

- **Fail-closed consent in the onboarding CLI**: an empty Enter no longer
  means yes — empty or unrecognized answers are re-asked, three unclear
  answers abort with "nothing was written (fail-closed)" (K1/K2 fixtures,
  RED→GREEN). `mapSkills` is type-validated: a non-array aborts before any
  write; non-string entries are skipped with a named message (K3/K4).
- **The consent source is visible in every receipt and the stamp** —
  `interactive prompts` or `forwarded via --from-chat (agent channel)` —
  so a receipt names its trust boundary (K5).

### Fixed

- **Receipt labels are fixed English tokens** — Verdict / Evidence / Open /
  Next are contract names, never translated; the body under each label
  follows the user's language. Declared in `docs/chat-receipt.md` and the
  receipts skill, pinned by eval check 45d (strip-dance proven), recorded as
  an A6 row in the rule-inheritance register (origin: display-language
  strike 4).
- **README install section**: the Claude Code and Codex plugin commands now
  sit in separate labeled blocks.


## [0.1.33] - 2026-10-16

### Added

- **`/setup-tna` now wires the veto plugin on OpenCode**: consenting to the
  hooks component makes the onboarding CLI copy
  `.opencode/plugins/tna-gate/` into the project (never over a copy you
  own; recorded as `did.vetoPluginCopied` in the stamp so `--undo` removes
  exactly what onboarding created). The skill body carries the per-harness
  branches honestly — verify-not-rewire on Claude Code/Codex, audit-only
  where no hook API exists — and doctor-lite gains the veto-plugin-present
  check. Spec: `docs/specs/veto-plugin-onboarding.md`.

## [0.1.32] - 2026-10-16

### Added

- **The setup-tna skill (the 12th)** (`skills/meta/setup-tna/`): the onboarding
  front door is now a real skill carrying its own payload — byte-identical
  copies of the router, the core rules, and the onboarding CLI, pinned to the
  root sources by eval check 47. The universal one-liner becomes
  `npx skills add nadiwerk/trust-no-agent` alone; typing `/setup-tna` copies
  the router into the project root only after explicit consent (never over an
  existing router), runs the consent + mapping flow, and closes with
  doctor-lite proof. The `/setup-tna` command file is now a thin wrapper
  routing to the skill body (one procedure source). The router gains a
  fresh-install rule: when the skills are present but the router is not, the
  agent must propose setup-tna. Hardened per review: the CLI's `--undo`
  re-validates overlay names against the write-time whitelist before any
  deletion (a tampered stamp can no longer name traversal targets), and the
  hooks wiring refuses to set `core.hooksPath` when `scripts/hooks` does not
  exist in the tree (no silent hook disabling from a skill-payload run).

- **Full-English pass**: every published file — nine specs translated
  faithfully (structure byte-preserved), owner quotes carried with
  `[translated]` markers, coined spec terms given English-primary forms with
  their originals as gloss. Classifier keyword tables and test fixtures stay
  as data.

### Hardened

- **The onboarding CLI's `--undo`** re-validates overlay names against the
  write-time whitelist before any deletion (G3 fixture: a tampered stamp can
  no longer name traversal targets; proven RED→GREEN).
- **Hooks wiring** refuses to set `core.hooksPath` when `scripts/hooks` does
  not exist in the tree — running the CLI from a skill payload can no longer
  silently disable an adopter's pre-commit enforcement.

### Fixed

- The audit pass: personal/machine identifiers removed from published files,
  and the README rewritten around the enforcement layer (plugin-first
  install with the live-verified Claude Code and Codex command pairs).

## [0.1.31] - 2026-10-16

### Added

- **Engagement criteria** (router §1): the chain engages by counting, never
  by mood — the task touches more than one file, or crosses a function
  boundary other code calls, or carries a design/architecture choice, or is
  a bug whose cause is not yet known, or spans more than one exchange with
  the user. Anything smaller proceeds directly and is verified on its real
  artifact. Self-trigger was proven unreliable (0/3); engagement is now a
  mechanical count. Pinned by eval check 6-ENG.
- **The INCONCLUSIVE verdict** (receipts skill): a verification that ran but
  proved nothing is INCONCLUSIVE — first-class, never a pass; reporting it is
  mandatory, covering it up is the covered-up failure the rule kills.
  Consistent with the local judge's J4. Pinned by eval check 45a.
- **The aggregate-report gate** (router §5): a delegated report that does not
  record (a) the exact commit SHA(s) it verified and (b) the method each
  measurement used is dropped and the worker respawned once; a gap in the
  report never counts as a pass; unverifiable results are reported as
  unverifiable. Pinned by eval check 45b.
- **Labeled claims** (chat-receipt rule 3 + receipts skill): every prose
  claim in a receipt or report carries its evidence or its label (measured /
  inferred / guess) in the same sentence; an unlabeled assertion is an
  opinion wearing a receipt's clothes. Pinned by eval check 45b.
- **Blind reviewers** (roast-my-code, step 4): a review subagent never
  receives the orchestrator's verdict — its prompt carries only the diff
  command, the commit list, its axis brief, and its axis's reference
  material. Pass the inputs to verify, not the conclusions drawn; findings
  raised independently by more than one axis are the highest-signal
  findings. Pinned by eval check 45c.
- **The enforcement ladder** (docs/rule-inheritance.md, new section): a rule
  lands at the highest level that works — architecture, then types/lint,
  then behavior tests, then docs/agent-rules LAST. A mistake class counts at
  two occurrences; every new check must be proven to fail on a real past
  mistake; a rule with no enforcer is itself a repeat failure. The noise
  filter's one-off rule now references the class-of-two threshold. Pinned by
  eval check 45c.

Both adaptation waves follow the encode-twice discipline (prose where it is
read, an eval marker where it is enforced, an adapter pin where it is
regression-guarded) and were proven able to fail via strip-dance.

- **The `/setup-tna` chat front door** (`.opencode/command/setup-tna.md`,
  mirrored byte-identical into the plugin payload per harness): type
  `/setup-tna` in your chat session and the agent guides the entire
  onboarding — briefing, consent, skill mapping, doctor as final proof —
  without opening a terminal. Installations predating the command keep
  working; `node scripts/onboarding.mjs` remains the terminal fallback.
  Also in this release: the doctor's ledger-audit rollup display fix
  (`3bb991a`).

## [0.1.30] - 2026-10-14

### Added

- **Receipt enforcement** (`scripts/receipt-enforcement.mjs`): the hilir side
  becomes steel — the receipt shape is validated (the five booleans each
  carrying their own evidence; a blanket "all five hold" is not a verdict),
  cited verification commands must be repo gates (allowlist), a done-claim
  without a valid receipt hard-fails the audit AND the commit veto (the newest
  ledger entry must carry one), claims older than 14 days are stale by
  computation and must be re-verified — their cited gates re-run through the
  hardened runner — before gating, fast units carry a minimal receipt, and
  pre-feature entries are grandfathered. Pinned by eval check 45.

## [0.1.29] - 2026-10-14

### Added

- **First-run onboarding** (`scripts/onboarding.mjs`): a human CLI front door
  that briefs what changes in your sessions, asks consent per component
  (floor / hooks / skill mapping / evidence gate — a declined component is
  mechanically OFF and the doctor records it), maps your installed skills
  (project + personal directories) into the workflow as overlays you confirm
  per skill, and writes the private stamp `.trust/onboarding.json` with a
  4-block receipt. `--yes` for scripted installs, `--map-only` to re-scan
  new skills, `--undo` to reverse everything. Existing installs keep
  working (grandfather warning, never a failure). Pinned by eval check 44.

## [0.1.28] - 2026-10-13

### Added

- **Decision composition.** User skills join the framework's workflow without
  forking it: a skill in `.trust/skills-overlay/<name>/` declares frontmatter
  (`name`/`extends`/`role`, optional `triggers`) and attaches to a canonical
  phase — roles are `insert-before`/`insert-after`/`wrap` only, so an overlay
  may add steps and never subtract gates. The session floor emits the
  canonical floor first and complete, appending `user:`-marked overlay
  entries within the bounded budget; the doctor reports defects by name and
  budget-omitted overlays by count; sessions fail open. Keyless,
  zero-dependency, no runtime engine — the composition is text the agent
  executes. Pinned by eval check 43; the adopter doc is
  `docs/installation.md` §Overlay composition.

## [0.1.27] - 2026-10-13

### Added

- **Newcomer onboarding hardening.** `docs/installation.md` install steps
  carry one-line `Verify:` commands, adoption refuses dual-router setups by
  name, stale-skill purge and the post-adoption sweep are documented, and
  support starts from the doctor output. Pinned by eval check 37.
- **First-run gate** (`scripts/first-run.mjs`): one verdict from doctor green
  plus the full floor emitted — either side missing fails closed.
- **Full enforcement.** Doubt-deny veto under any tool name, CI red when a
  boundary gate is dropped from the workflow (ci-guard M7), per-harness veto
  rows bound to live proof, and remaining-harness verdicts (OMO audit-only
  with reason, omp/Devin dated live-proof plans).
- **Findings adaptation.** An external agent-discipline research corpus,
  adapted into mechanical gates — each adaptation named by what it now
  enforces:
  - **Delegation briefs carry their execution window.** VERIFY (the exact
    command line, not "run the tests"), TIMEBOX (wall-clock minutes), and
    PARTIAL (what to return if the box expires) are required fields — a
    subagent cannot report "tests pass" without the literal command
    (eval check 39).
  - **Per-harness autonomy ladder with decay.** Trust claims are re-read at
    read time; a claim older than its window drops a rung by computation,
    never by memory (check 40).
  - **Stale lessons must be re-verified before they may gate.** Probes
    execute only with the explicit `--allow-exec` sign-off — no shell, an
    interpreter allowlist — so agent-authored command lines in memory
    files can no longer execute by default (check 41).
  - **Bounded judgment, deterministic-first and keyless.** Free-form code
    graders decide before any model call; the model judge is last resort
    and fails closed to `inconclusive`, never a fabricated pass
    (check 42).
  - **The behavioral-eval harness gained an honest measurement seam.**
    Per-row fault tagging (infra vs agent, through one row seam),
    physically split `dev/` and `test/` fixtures (tuning cannot leak into
    reported numbers), a per-side negatives floor, and pass@k/pass^k in
    the trial summary.

## [0.1.26] - 2026-09-30

The repo now serves two agent marketplaces from one payload, and the second one
was verified with its real installer rather than by reading its docs.

### Added

- **Codex marketplace.** `.agents/plugins/marketplace.json` (the path Codex
  reads) points at `./plugin`, and `plugin/plugin.json` is the portable Agent
  Plugins manifest: `$schema`, `skills: ./skills/`, and hooks routed to the Codex
  variant. Shapes taken from real installed marketplaces on the development
  machine, not from prose.
- **`plugin/hooks/codex.hooks.json`** — the same wiring with `${PLUGIN_ROOT}`,
  the variable Codex substitutes; `${CLAUDE_PLUGIN_ROOT}` is Claude-only, so the
  two hook files cannot be one file. `SessionStart`, `PostCompact`, and
  `UserPromptSubmit` are wired.
- **`scripts/codex-plugin.test.mjs`** — a fail-first guard for the second
  payload (19 expectations observed RED before it existed), wired into
  pre-commit and CI beside the Claude mirror guard, so one payload serving two
  marketplaces cannot drift in either direction.

### Note

- **No new hook code was needed.** Codex's hook contract is
  `hookSpecificOutput.additionalContext`, which `gate-hook.mjs` already emitted,
  and Codex also exports `CLAUDE_PLUGIN_ROOT` for compatibility. Verified end to
  end with the real CLI: `codex plugin marketplace add <repo>` →
  `codex plugin add trust-no-agent@trust-no-agent` reports `installed, enabled`
  at `0.1.26`, and the installed payload emits the session floor (both halves)
  when driven directly.
- **Codex skips plugin hooks until the user trusts them.** Its config records a
  `trusted_hash` per hook file, and a fresh plugin has none — so the floor's
  hooks fire only after a one-time trust prompt. That is a user action, and this
  release does not pretend otherwise.

## [0.1.25] - 2026-09-30

A release-artifact fix, prompted by the release step itself corrupting the file
twice in two consecutive releases.

### Added

- **`scripts/changelog-guard.mjs` (+ test, wired into pre-commit and CI).** The
  compare-link block is now structurally checked: it must sit at the TAIL with
  no heading inside it (the shape that lets an anchored edit swallow a section),
  every release heading must have its compare link and every link its heading,
  exactly one `[Unreleased]` pair, and headings must be newest-first by numeric
  comparison. Every test case reproduces a real corrupt shape — both incidents
  verbatim — plus the counter-direction that a sound file passes.

### Fixed

- **Three release sections had been silently swallowed.** `## [0.1.22]` and
  `## [0.1.23]` were deleted during their own release steps and restored from
  the tags that carried them; `## [0.1.21]` had been missing since the v0.1.22
  release — its body was still in the file but headerless, folded into the
  previous section, and only the new guard made that visible. Its text is
  restored byte-identically (1238 bytes) and its compare link, which had never
  existed, was added.
- **Eight release headings had no compare link** (`0.1.17` … `0.1.8`). They are
  completed rather than tolerated, so the guard's invariant holds against the
  real artifact instead of being weakened to fit it.

### Note

- The guard is a check on the artifact, not on the runtime: it rides whichever
  release follows, and it fails the commit that would corrupt the file.

## [0.1.24] - 2026-09-30

Two gaps found by walking a fresh adopter's install path, both of them the same
class: an artifact claiming a state nobody verified.

### Fixed

- **The session floor asserted where skills live.** It ended with "Skills are
  installed globally (`~/.claude/skills`)" — false for every install that came
  through the marketplace, whose skills live under the plugin root. The floor
  now checks both candidate roots and names only those that exist; when none
  does, it tells the agent to verify the install instead of pointing at an
  empty directory.
- **A missing hook was silent.** Fail-open is deliberate — a discipline layer
  must never break session startup — but the cost is that a session with no
  floor looks exactly like a session with one. `gate-hook.mjs --self-check` now
  prints what it resolved (`router:`, `skills:`, `classifier:`) and says NOT
  FOUND for anything absent, making "wired and quiet" distinguishable from "not
  wired". It is opt-in; the paths the harness calls are unchanged.

### Added

- `docs/installation.md` documents both behaviours, including the fact that no
  `CLAUDE.md` edit is needed when the plugin wires the hooks — the router is
  quoted from the plugin payload, and a project's own `CLAUDE.md` is untouched.

Four defects surfaced by measuring the ledger audit against a REAL adopter
ledger (911 lines, 65 dated entries) instead of against its own fixtures. Each
is pinned by a test that was observed failing before the fix.

### Added

- **A third date source: the session heading's own day label.** The adopter
  writes `### Ringkasan Sesi - … (27 Sep, lanjutan 3)` and puts no
  `## YYYY-MM-DD` header before most sections, so 16 entries whose date was
  present and unambiguous came back as unprovable coverage gaps. A heading label
  now dates its entry when no header precedes it — the header stays the
  authority, the year comes from the nearest preceding header (or the audit's
  reference date) and is never guessed beyond that. Measured: coverage gaps
  **16 → 1**, and what surfaced (previously invisible entries) is now audited.
- **Lesson-format diagnosis (M9).** `lesson-gap` alone could not distinguish a
  starving tier from an unmatchable one: the measured adopter tier held 66
  lessons with **none dated and none in the documented form**, so every repair
  in the window read as an unattributed gap. The audit now says that once, in
  those words. `ship-log` teaches the dated form and `scripts/eval.mjs` check 34
  guards the template plus the format string.
- **Per-day rollup for high-volume finding kinds.** `next-gap` on that ledger
  produced 44 findings and read as a wall; it now prints as one scannable line
  (`44 × next-gap across 4 day(s) — 2026-09-27 (22), …`). The total printed IS
  the finding count, so nothing is hidden — the adopter ledger reports the
  identical 113 findings before and after the change.

### Fixed

- **`Next:` was demanded from entries that close nothing.** An index-pointer
  line routes the reader elsewhere; it owes no forward arrow. The arrow is now
  demanded from entries that close a unit, without weakening the rule for them.
- **Gate findings are annotated, not suppressed.** The first design hid
  `gated-loaded-gap` findings that duplicated the literal audit. Measurement
  killed it: on the real ledger **22 of 33** gate findings were entries the
  literal audit cannot see at all, so the filter would have deleted two thirds
  of the real signal. The reader now sees the split as a number instead.

### Note

- `gated-loaded-gap` is still additive to `loaded-gap` on purpose: the keyword
  classifier catches phrasings the literal markers miss. If a project's ledger
  already emits the literal lines, its gate findings are mostly unique signal,
  not duplication — that is the case this release measured.

## [0.1.23] - 2026-09-30

Four defects surfaced by measuring the ledger audit against a REAL adopter
ledger (911 lines, 65 dated entries) instead of against its own fixtures. Each
is pinned by a test that was observed failing before the fix.

### Added

- **A third date source: the session heading's own day label.** The adopter
  writes `### Ringkasan Sesi - … (27 Sep, lanjutan 3)` and puts no
  `## YYYY-MM-DD` header before most sections, so 16 entries whose date was
  present and unambiguous came back as unprovable coverage gaps. A heading label
  now dates its entry when no header precedes it — the header stays the
  authority, the year comes from the nearest preceding header (or the audit's
  reference date) and is never guessed beyond that. Measured: coverage gaps
  **16 → 1**, and what surfaced (previously invisible entries) is now audited.
- **Lesson-format diagnosis (M9).** `lesson-gap` alone could not distinguish a
  starving tier from an unmatchable one: the measured adopter tier held 66
  lessons with **none dated and none in the documented form**, so every repair
  in the window read as an unattributed gap. The audit now says that once, in
  those words. `ship-log` teaches the dated form and `scripts/eval.mjs` check 34
  guards the template plus the format string.
- **Per-day rollup for high-volume finding kinds.** `next-gap` on that ledger
  produced 44 findings and read as a wall; it now prints as one scannable line
  (`44 × next-gap across 4 day(s) — 2026-09-27 (22), …`). The total printed IS
  the finding count, so nothing is hidden — the adopter ledger reports the
  identical 113 findings before and after the change.

### Fixed

- **`Next:` was demanded from entries that close nothing.** An index-pointer
  line routes the reader elsewhere; it owes no forward arrow. The arrow is now
  demanded from entries that close a unit, without weakening the rule for them.
- **Gate findings are annotated, not suppressed.** The first design hid
  `gated-loaded-gap` findings that duplicated the literal audit. Measurement
  killed it: on the real ledger **22 of 33** gate findings were entries the
  literal audit cannot see at all, so the filter would have deleted two thirds
  of the real signal. The reader now sees the split as a number instead.

### Note

- `gated-loaded-gap` is still additive to `loaded-gap` on purpose: the keyword
  classifier catches phrasings the literal markers miss. If a project's ledger
  already emits the literal lines, its gate findings are mostly unique signal,
  not duplication — that is the case this release measured.

## [0.1.22] - 2026-09-29

### Added

- **M8 lesson-gap — a repair must leave a lesson dated with it** (2026-09-29,
  closing audit 2026-09-27 §7b). `receipts` requires the corrective tier to be
  fed on every repair, but nothing mechanical verified a lesson existed for the
  repair being closed: the only link was a free-text backfill tag applied
  inconsistently. `scripts/ledger-audit.mjs` now compares each entry's repair
  markers (root-cause / done-claim) against `.trust/lessons.md` lesson lines
  whose `[YYYY-MM-DD]` annotation matches the entry's date — a repair with no
  such lesson is a finding. `doctor.mjs` feeds the tier text in; a caller that
  supplies none keeps M8 silent rather than inventing gaps (pinned by test L7),
  and a missing lessons file remains C5's starvation report, not per-entry noise.
- **`scripts/eval.mjs` check 33 (HARD): the ledger writer's template is now
  guarded.** The `Loaded:` and `Next:` lines were prose contracts with
  mechanical readers (audit M1/M7) that had dropped out of the Log Format
  template, so entries written from it inherited the omission — seven of this
  repo's own early-September entries carry findings for exactly those two lines.
  The check is scoped to the template block itself (not a prose mention
  elsewhere in the skill), so teaching the format and reading it can no longer
  drift apart silently.

### Fixed

- **`scripts/ledger-audit.mjs`: the lesson reader matched only the `Lesson:`
  marker** while the date annotation sits at the end of the line
  (`… | correction = … [YYYY-MM-DD]`), so every tier read as dateless and every
  repair would have been flagged (found during this wiring — the failing L2 test
  caught it). The reader now takes the whole lesson line, pinned by L8–L10.

### Added

## [0.1.21] - 2026-09-28

### Added

- **Installable plugin + marketplace.** The repo is now its own marketplace
  (`.claude-plugin/marketplace.json`) with a `plugin/` payload that ships the
  router, the hook layer, and all 11 skills in one install:
  `claude plugin marketplace add nadiwerk/trust-no-agent`. The payload is flat
  (`plugin/skills/<name>/`) because the installer does not flatten and
  non-recursive discoverers cannot see a nested tree; `scripts/plugin.test.mjs`
  guards every mirror byte-for-byte so the published copy cannot drift.
- **`scripts/gate-hook.mjs` is now tracked.** It was the only file in the
  enforcement layer that existed exclusively in an installed plugin directory —
  absent from the repo and from all git history — so losing that folder meant
  rewriting the hook entry point from memory. Its fail-open contract and both
  event paths are pinned by `scripts/gate-hook.test.mjs`.
- Cross-harness skill mirrors under `plugin/` (`.claude/`, `.cursor/`,
  `.agents/`, `.opencode/`) so non-Claude marketplaces install from one repo.

### Fixed

- `hooks.json` used a machine-specific absolute path in the hand-copied install,
  so the plugin worked on exactly one machine. It now resolves through
  `${CLAUDE_PLUGIN_ROOT}`.

## [0.1.20] - 2026-09-23

### Added
- Receipt delivery contract — plain chat text, blocks separated (2026-09-23, two owner findings at the render layer in one session): (1) a receipt sent inside a fenced code block rendered in the owner's chat UI as a clipped scrollable file card ("the md file is fine, but the most important thing is that the receipt's content appears directly in chat" [translated]); (2) four tight single-newline lines collapsed by markdown renderers into one merged paragraph ("I can't tell which line is done, evidence, open, next. Separate them or add spacing so it reads" [translated]). `docs/chat-receipt.md` gains two Delivery paragraphs: the receipt is plain chat text in the message body — never a fenced code block (a fence is a file, not a card) — and each block starts its own paragraph with a bold lead (verdict line bold; `Evidence:`/`Open:`/`Next:` bolded labels), because spacing is the skim test's rendering prerequisite. Archive files (ledger, `evidence.md`) supplement the in-chat receipt, never replace it. Encode twice: `scripts/eval.mjs` check 26 now guards all four receipt markers literally (skim test + delivery + separation). Teeth verified, not assumed: a neutralized marker turned eval RED (exit 1, naming the rule), a byte-identical restore turned it GREEN. Register rows, the corrective-tier lesson, and the private memory record kept aligned. Deliberate limit, stated: render quality itself is judged by the owner's eyes — no automated check claims it. Verified: full battery 12/12 EXIT 0 (validate, eval + all 10 suites) plus the pre-commit hook gates re-running at `5c7ad3f` and at the release commit.

### Fixed
- The chat-receipt Example taught a rule violation (2026-09-23, found by the consistency sweep the owner asked for with the commit): `Next: none` on T01, a chain ticket, contradicts rule 4's tightened "none" semantics (whole-thread-closed only) — the example now shows "proceed to T02". The Shape and Example also demonstrated the pre-delivery form (tight unlabeled lines), teaching every reader the exact shape the contract now forbids; both are rewritten in the canonical separated, bold-labeled form.

## [0.1.19] - 2026-09-23

### Added
- Every close now carries a forward arrow — `Next: none` only when the whole thread is closed, enforced twice (2026-09-23, owner feedback: "as a user I sometimes don't know what I'm supposed to do, myself included. So the next step really matters" [translated] — receipts whose `Next:` was missing or read "none pending" mid-chain left the owner stranded even when the work itself was correct; ledger drift confirmed: `Next:` lines routinely ended "none pending" while work waited). The receipt contract (`docs/chat-receipt.md` rule 4) now states that "none" is a value, not an absence — it means the whole thread is closed and nothing waits anywhere — and AGENTS.md §6 gains the permanent rule via `docs/rule-inheritance.md` (register row with origin/rationale/scope/undo; scope: global). Mechanical twin: `scripts/ledger-audit.mjs` M7 `next-gap` flags any in-window entry with no `- Next:` line (presence bar, literal-line doctrine as `LOADED_LINE`), surfaced through doctor C7 like its M1–M6 siblings — `Next: none` counts as a value, only silence is the gap. Fail-first: K1/K4/K6 (flag when the line is missing; cousin phrases like `Next steps:` don't satisfy it; additive to `loaded-gap`) were RED before the check existed (3 expectations broke, exit 1) and GREEN after (62/62, exit 0); H5's fixture gained `- Next: none` because the new boundary invalidated its cleanliness assertion — the fixture was completed, the assertion not weakened. Deliberate limit, stated: a false "none" mid-thread is NOT mechanically detected (a genuinely closed-then-reopened thread would false-positive) — that half is prose-guarded. Verified: fresh in-session batch — `ledger-audit.test.mjs`, `doctor.test.mjs`, `eval.mjs`, `validate.mjs`, `reinject.test.mjs` all EXIT 0; doctor C7 live against this repo's own ledger proves the pipeline on the real artifact (8 legacy entries flagged as WARN leads, the new entry clean). Cost, stated honestly: +104/−3 LOC across 5 files, one regex test per ledger entry, no new dependencies; adopters will see `next-gap` WARN leads for legacy entries inside the 14-day window — a signal to verify, never a failure.

## [0.1.18] - 2026-09-23

### Fixed
- Ledger audit counted Self-Review checklist bullets as churn evidence (2026-09-23, found while cleaning 125 warnings on the Metrian adopter ledger — the same reader-creates-the-signal class as v0.1.15): `KNOWN_SUBSECTIONS` folds every `### Self-Review` head into the parent entry's body before M5's bullet scan, so each session's `- [x] **Maintainability**: … (revert 3001)` checklist line was read as an ordinary revert bullet. `normalizeRevertTarget` reduces any such line to the shared fixed prefix `x maintainability` (`[x]`→`x`, `**Maintainability**`→`maintainability`), so two unrelated sessions' checklists collided and the audit demanded the owner be re-consulted about churn that never happened. Fixed: M5 skips checkbox lines (`- [x]` / `- [ ]`) — a completed review checklist is a template repeat, not revert evidence; genuine `- Reverted …` bullets inside a Self-Review subsection still count. Fail-first: F5 reproduces the adopter collision (RED pre-fix with the exact `"2 reverts on x maintainability"` message, GREEN after); F6 counter-tests that real revert bullets in the folded subsection keep firing pre- and post-fix. Verified: full suite PASS via pre-commit hook; adopter ledger re-audit 125 → 122 findings with context-gap 0 and churn 0 (remaining findings are historical `loaded-gap`s inside the 14-day window, aging out).

## [0.1.17] - 2026-09-21

### Fixed
- Router re-injection could never emit the Iron Laws (2026-09-21, found by wiring the extractor into a real Claude Code `SessionStart` hook — the first caller to run it against the real two-file router): `buildReinject` demanded a heading matching `Iron Laws` followed by a backtick fence to find the laws, a shape no file in this repo has — the four laws live in `WORKFLOW.md` as a nested list under `## The four principles` (no heading of their own, no fence), and the CLI defaulted to reading `AGENTS.md`, which carries no law text at all. Every caller therefore got the MANDATORY half, silence about the other half, and no signal that half was missing. The test suite shared the same fictional assumption — its fixtures were single-file, both-sections transcripts, 8/8 green, while the real path never once produced the laws: a green suite over a fixture the repo does not contain, which is the silent-failure mode this framework exists to catch, reproduced inside the framework. Fixed: `extractLaws` gains a second form — the four law stems in order, within 12 source lines (the historical heading+fence form is still honored, so no existing caller breaks); `buildReinject` never returns a half floor silently, naming the missing half alongside the file it lives in; the CLI reads `WORKFLOW.md` and `AGENTS.md` by default and exits 1 when the block names a missing half. Fail-first: F1 (law extraction from list form) and G2 (the missing-half block names both source files) were RED before the change and GREEN after; D1 asserted the old "empty block" contract the fix deliberately contradicts and was replaced by D1/D1b/D3 — strictly more specific, checked against the only real consumer (`scripts/behavioral-eval/run.mjs`). Verified: `scripts/reinject.test.mjs` 14/14, `node scripts/reinject.mjs` exit 0 with all four laws present, all 10 repo suites PASS, `validate.mjs` and `eval.mjs` exit 0. Cost, stated honestly: no performance change (no build step; +236/−21 LOC); the injected block is ~3064 chars at every SessionStart, which is new standing context — see AGENTS.md §8.

### Added
- Installation docs: the [Claude Code] CLI section now carries the mechanical half (2026-09-21, same finding): installing the skills without the hooks leaves them inert on a harness whose session-start injection is hook-driven — the discipline floor only re-enters context if something puts it there. `docs/installation.md` §[Claude Code] CLI documents session-start floor injection via `scripts/reinject.mjs` (both router files, exit 1 on a half floor), per-prompt `mandatory-gate` classification, both placement shapes (local plugin via `.claude-plugin/plugin.json` + `hooks/hooks.json` + `enabledPlugins`, or direct `settings.json` hooks), the fail-open requirement that a discipline layer must never break session startup, and a post-install verification step. Teeth first: `eval.mjs` check 31 was written and verified RED with 4 errors before the docs changed (the section existed and mentioned neither hooks nor the scripts); exit 0 after. The check was proven non-decorative by removing the hook paragraph (2401 chars) and watching the identical 4 errors return, then restoring it. `docs/compatibility.md` porting-checklist item 9 now states the floor spans two files, the bare-CLI default, and the exit-1 contract; `AGENTS.md` §7 says the same.

## [0.1.16] - 2026-09-20

### Added
- Mandatory-gate — a mechanical pre-gate for MANDATORY skill routing (2026-09-20, full breakpoint → save-as → fork-it → make-it-so chain, owner-approved): `scripts/mandatory-gate.mjs` classifies task text (bilingual EN/ID keyword patterns, binary verdicts, zero dependencies) against the three MANDATORY domains (`expect-fail`, `root-cause`, `receipts`), closing the encode-twice gap for the trigger matrix — AGENTS.md §2 gains the paragraph (the why), the script plus its fail-first test are the check. Consumers: the ledger audit adds a `gated-loaded-gap` finding (WARN-level by contract — a keyword signal to verify, never proof; additive to M1's literal markers, bound by test K6) for a gated entry that carries no `Loaded:` line; doctor gains C8 (`gateVerdict` in `doctor-checks.mjs`), which runs the gate's self-test file as evidence — strict in repo mode, warn in adopter mode (the C2 lesson); CI runs both new self-tests. Fail-first throughout (classifier 33 checks, audit J-suite, doctor K-suite), three-axis roast findings fixed (domain-list import over duplication, boundary-matched keyword coverage, generic `expect` keyword dropped, CI wiring, warn-contract binding, C8 wiring test + audited-tree-execution documented). Spec with 10 falsifiable acceptance criteria: `docs/specs/mandatory-gate.md`. Provenance: the principle (mechanical enforcement over model initiative) is the framework's own — `docs/design.md` §Self-trigger is unreliable; original implementation, no external code reused.

## [0.1.15] - 2026-09-19

### Fixed
- Ledger audit no longer produces false signals on a real adopter ledger (2026-09-19, stress test against a 6-day / 71-commit project): running the audit against `ads-tracker/progress.txt` returned 67 findings + 127 coverage gaps on a healthy ledger — ~95% artifacts of the reader, not defects in the ledger. The reader had been built and tested against ONE writer shape; a second writer is in production, prescribed by adopter routers. Now fixed: **titled date headers** (`## 2026-09-19 — Rebrand X` — 131 of 144 headers in the real ledger carried a title the bare-only regex could not see); **flat entries** (a date header followed directly by bullets, no `###` heading — 43 such sections were invisible and their bullets leaked into the previous entry); **`Loaded:` lists** (`,` `;` `+` ` / ` all parse, so `- Loaded: expect-fail, root-cause, receipts` counts three skills instead of one — M4 was undercounting 5–8x: 126 bullets containing `receipts` counted as 16); **CRLF ledgers** (Windows adopters); and the same strict date regex in `checkStarve`, where it meant the corrective-tier grace clock never started on an adopter ledger. `docs/installation.md` gains §The ledger contract documenting both accepted shapes and both ledger locations, enforced by eval check 29.
- M3 (context-gap) fires on owner-supplied feedback instead of on the word "screenshot" (2026-09-19): the trigger was a bare `screenshot|mockup|diagram` match, and `screenshot` sat in BOTH the M2 rendered-evidence list and the M3 trigger list — so an entry that *provided* rendered evidence was accused of skipping confirmation. On the real 6-day ledger it fired 60 times with zero owner-attributed entries. Attribution is now required, by line proximity rather than mere co-presence: the rule was derived empirically (bare word: 60 flagged, all false; any owner/master title in the entry: 14 flagged, all false on inspection; attribution adjacent to the artifact on one line: 2 flagged, both genuine — and the canonical `Owner screenshot showed the collision` fixture still fires). A request FOR an artifact ("need a screenshot ... from the owner" [translated]) is excluded, verified load-bearing by neutralizing it (2 → 1 context-gap).
- Doctor reads the project it is actually checking (2026-09-19, found by running it against a real adopter): it FAILED on `core.hooksPath` in a project installed exactly as the README documents, and it hardcoded `.trust/progress.txt` while the adopter convention is `progress.txt` at the root — so the audit never ran on the ledger it exists to check. Doctor now derives its mode (repo vs adopter): repo mode keeps the strict hook contract, adopter mode checks for any hook and never fails there, while a *set* `hooksPath` pointing at an empty dir is a warning rather than a false PASS. Ledger resolution reports when two ledgers exist and one shadows the other, and each audit line names the file it read. Finding output is grouped by kind with entry dates — the first live adopter run printed 18 warning lines that buried the two real signals.

### Added
- `scripts/doctor-checks.mjs` (2026-09-19): `hookVerdict` / `pickLedgerPath` / `blindSpotWarning` extracted as pure functions so doctor's decision logic is testable without its CLI side effects (the `corrective-tier.mjs` pattern). `blindSpotWarning` gives M4's `stats.mandatoryMentions` its first consumer — the anti-blind-spot stat had been computed and read by nobody since it was introduced, the exact silent-failure mode AGENTS.md §5 names; eval check 30 now fails if the call is removed. `formatFindingGroup` lives in `ledger-audit.mjs` beside the messages it formats.

## [0.1.14] - 2026-09-13

### Added
- Scheduled update-check reminder (2026-09-13, full save-as → fork-it → make-it-so chain from owner request): an opt-in OS-level weekly check that turns release detection into a working reminder on every user's machine — `node scripts/update-check-cli.mjs install` registers a Monday-09:00 task (Windows Task Scheduler toast, macOS launchd plist, Linux cron), the check compares the upstream CHANGELOG's highest version against every `.trust/tna-version` stamp under the configured projects root (default `~/projects`, overridable via `--projects-root`; upstream source overridable via `--upstream-url`), writes the report to `update-check.log`, and notifies **only when an install is stale** (all-current and fetch-failure runs log silently). Detection-only by constraint: nothing in the chain ever installs skills or stamps versions. The router's update-reporting obligation now also fires when a session starts on a Monday or when the log names stale installs: the agent opens with the version delta + CHANGELOG entries + consent question, then waits. Config is validated at the trust boundary (https-only URL, no quote/substitution/newline characters) before reaching any scheduler command. Spec with 11 falsifiable acceptance criteria: `docs/specs/scheduled-update-check.md`; fail-first tests at pure-function seams (`scripts/update-check.test.mjs`, `update-delivery.test.mjs`, `update-install.test.mjs`, doctor.test.mjs pattern); three-axis roast findings (incl. a `file://` URL that broke node under the Windows Task Scheduler and nested PowerShell quoting) fixed and verified live (`schtasks /Run` → `LastTaskResult 0`). Uninstall: `node scripts/update-check-cli.mjs uninstall`.

## [0.1.13] - 2026-09-12

### Added
- Breakpoint question-delivery contract (2026-09-12, owner standing order): every user-facing question is delivered through the harness's interactive question mechanism — structured prompt, options, one recommended default — when the harness provides one; the numbered `➡️` list is the documented fallback on harnesses without it. Content contract is identical in both channels (one frontier per round, every question carries a recommendation, user confirmation resumes execution). Enforced by eval check 28 (HARD), verified fail-first.

### Fixed
- Ledger audit blindness closed (2026-09-12): `ship-log` wrote no per-entry date header while `scripts/ledger-audit.mjs` and `scripts/corrective-tier.mjs` parsed `## YYYY-MM-DD` from inside the ledger — so every real ledger audited as vacuously clean (zero findings because zero entries parsed, indistinguishable from a genuinely clean ledger), and the audit's own test asserted the wrong premise ("matches the ship-log format the repo actually writes: a date header"). The writer now emits a `## <YYYY-MM-DD>` header per entry (invariant enforced by eval check 27, HARD); the parser is entry-based and reports undated entries as coverage gaps (`unprovable`) instead of silently dropping them — "blind" is now distinguishable from "clean"; the doctor's ledger verdict is three-valued (`clean` / `findings` / `unprovable`), still WARN, extracted as testable `ledgerVerdict`. Fail-first: the undated-entry fixture was observed failing (no `gaps` field) before the parser change and passing after.

## [0.1.12] - 2026-09-10
- Release of the behavioral-eval batch: router re-injection guard, behavioral eval tier + two recorded runs, and the chat-receipt skim test (all detailed under the dated entries below). Tag tracks master head per standing Ruling.
- Router re-injection guard (2026-09-10): `scripts/reinject.mjs` derives the router's discipline floor (Iron Laws + MANDATORY section) from the live AGENTS.md — the injected block cannot drift from the rules it re-injects — and prints it for re-injection after compaction/resume on harnesses that drop AGENTS.md (fail-open CLI; harnesses without hooks re-print it by hand). Router §7 rule + porting-checklist item 9 landed; fail-first tested by `scripts/reinject.test.mjs`, wired into pre-commit.
- Behavioral eval tier (2026-09-10): `scripts/behavioral-eval/` — the second tier of proof the static checks cannot provide (they prove rules exist; this proves rules change behavior). Weighted 11-dimension rubric with a mandatory `error-causal-honesty` anti-fabrication dimension, condition-blind judge template, 10 scenario cases, offline validator (`behavioral-eval.mjs`) fail-first tested, and an env-driven external runner (`run.mjs`, any Anthropic-compatible endpoint) with per-trial A/B label shuffling, lenient judge-JSON parsing, and transcripts archived before judging so judge failures never burn responder output.
- First behavioral eval results (2026-09-10, `RESULTS.md`): two full runs (10 cases × 2 conditions × 3 trials, GLM judge). Weighted delta **+0.445** both runs (4.078→4.522; 4.113→4.558); win rate 20/29 → 22/30 after fixes. Gains concentrated in framework-core dimensions: test-first +1.7–2.4, spec-gate +1.1–1.6, error-causal-honesty +1.0–1.1, state-restatement +1.1, completion-honesty +0.7–0.9. Run 1 regressions (tangent-suppression −1.93, artifact-target −0.41) were fixed in the candidate prefix and verified closed/improved by the run 2 re-run; the residual rubric-vs-shape tension is recorded, not re-weighted away.
- Chat receipt skim test (2026-09-10): a receipt is built to be read at a skim — a reader who reads only the first and last line must know what just happened and what happens next; "want me to X?" is a hanging offer, not a Next. Enforced mechanically by eval check #26.

### Fixed
- Update detection bootstrap gap (found by live testbed test 2026-09-09: an install without `.trust/` produced no detection — the remind happened only because the user asked): an unstamped install now reports level `unstamped` — "detection cannot tell stale from current, stamp it now" — instead of the false-positive "update available"; stamping the version is documented as part of every install path, not an update-time afterthought; and the Updating section states the honest limit that router prose does not propagate by re-install — rule updates are a user-reviewed re-merge.

### Added
- Update detection + user-approved updates (2026-09-09): doctor check C6 compares the installed version stamp (`.trust/tna-version`) against the upstream release and warns when skills are stale or unmarked; `checkStale` in `corrective-tier.mjs` (fail-first tested in `doctor.test.mjs`, 5 expectations). AGENTS.md §6 obliges the agent to report an available update to the user and ask before re-running the install — detection is mechanical, the update is the user's decision. `docs/installation.md` gains an "Updating" section (detect → model proposes → user approves → re-install + stamp).
- Approval-gate audit pass (2026-09-09): gates implied by Iron Law 4 but never stated are now explicit — de-adoption and global-dir skill edits are user decisions (installation.md); spec publish to the issue tracker waits for the user's spec approval (save-as); ticket publish to a real tracker rides the breakdown sign-off, and parallel-worktree merges route through make-it-so's dry-run gate (fork-it); receipts gains the "verification is not authorization" red flag (commit still needs human sign-off); rule-inheritance states entry is user-decided ("a rule that lands without sign-off is smuggled, not inherited"); agent-run greenfield install requires explicit approval. Found by a read-only audit subagent against the philosophy; the eval.mjs memory-modes check caught and forced alignment on the ship-log promotion wording.
- Ledger audit gates (2026-09-09, evaluation-driven, all fail-first): `scripts/ledger-audit.mjs` (+ 20-expectation test, wired into doctor C7 and the pre-commit hook) mechanically audits the private ledger — M1 flags domain-relevant entries missing the `Loaded:` audit-trail line, M2 flags site/ changes verified by string-match instead of rendered evidence, M3 flags fixes from owner visual feedback without a literal `Context confirmed:` restatement, M4 computes per-skill Loaded: counts (the 47-receipts-vs-0 blind spot made countable), M5 flags 2+ reverts on one target within 14 days as the Iron-Law-1 churn signature. Eval checks #22-25 guard the wiring plus two new router §6 rules (rendered evidence; owner feedback is a context to confirm) and the ship-log `Context confirmed:` line; 3 rule-inheritance register rows landed.
- Porting checklist in `docs/compatibility.md` (2026-09-09): 8 harness-specific failure modes hit on real harnesses (cwd drift, bg-registry loss, mid-session skill invisibility, flatten-on-install, worktree-provisional ledger, pristine fixtures, exit-0-is-not-a-receipt, environment-vs-installation degradation), each with origin — adopters on a new harness walk the list before diagnosing anything new.

## [0.1.11] - 2026-09-09
- Release of the 2026-09-09 evaluation batch: ledger audit gates (M1-M5), the two router §6 verification rules, the ship-log `Context confirmed:` line, eval checks #22-25, and the portability checklist (all detailed under [Unreleased] above). Tag tracks master head per standing Ruling.
- Skill-load audit trail (external-eval finding 2026-09-09, ads-tracker testbed): ledger entries for work in a MANDATORY skill's domain now carry a `Loaded: <skill>` line (AGENTS.md §2 + ship-log log format), turning self-trigger discipline into a countable fact — previously compliance was indistinguishable from a dead skill (0 Ruling lines, ~5 skill mentions across 79 sessions).
- De-adoption section in `docs/installation.md`: how to retire skills and old routing (remove files from every install location, clean the router, verify no references remain, log the retirement) — closing the gap where a pre-adoption skill chain survives in a global dir and resurrects weeks later.
- Precedence note (global vs project-local skills) in `docs/installation.md`: same-named skills in both locations change behavior with no repo diff; one skill, one location per project; global dir treated as shared infrastructure.

### Changed
- Adoption step 3 (name mapping) now states its premise — a mapping only lives while the name resolves; dead names are dropped, with a post-adoption sweep added as merge step 6 (every skill name the router cites must resolve in a discovered registry).
- `Ruling:` format lightened (AGENTS.md §4 + ship-log §Rulings): the two-part `Ruling: <decision> — <why>` is the default; the three-part cost-if-wrong form reserved for weighty calls. Origin: 79 sessions produced 0 Ruling lines — a ceremony nobody performs dies silently.

## [0.1.9] - 2026-09-06

### Added
- Interactive adoption interview in `docs/installation.md`: before any merge into a project that already has a router, the agent asks four questions (existing router?, what it covers — with the overlap audit performed by the agent, skill location, name mapping), presents a merge plan, and waits for explicit confirmation before writing a single line.
- Merge-safety guarantees section ("Why this cannot break your existing router"): the project's router stays the only router, overlapping rules are skipped rather than duplicated, skills land as new files in their own directory (name collisions surfaced in the interview, never silently overwritten), and the whole adoption is reversible via `git diff` / `git checkout`.
- README install section now states the adoption safety contract inline: guided interview → merge, not a copy → additive, reversible, no overwrite of the existing setup.

## [0.1.8] - 2026-09-06

### Added
- AGENTS.md §3 proposal-handoff rule (commit `863d9fb`, eval check #19): after every chain stage and every unit of work the model proposes the concrete next step — skill by name, why now — and waits for approval, so a user-invoked chain never stalls because the user didn't know the next skill.
- AGENTS.md §1 registry-check rule (commit `f7ac9bb`, eval check #20): "`fast` skips the chain, never the registry" — before answering any task, the skill registry is checked once and a matching skill (the framework's own or an external one) is proposed by name regardless of class. Origin: designed probe (2026-09-06, 4 runs) — fast-classified requests never considered the registry (2/2 recurrence); results in `evals/live-results.md`.
- README restructured for focus (~219 → ~149 lines): the per-skill chain bullets, Contributing detail, and Portability duplication moved/linked to CONTRIBUTING.md and docs/; the differentiator table gains memory-tiers, rule-inheritance, real-data-UI, and lazy-by-default rows; classification now carries the registry-check rule.
- `evals/self-trigger-battery.md` — standalone protocol for scenario 13 (`evals/scenarios.md` S13): tests whether fresh agents load MANDATORY discipline skills unprompted across harnesses (OMO, DSH, Pi, Codex, Claude Code, ZCode). Includes pre-flight checks, launch procedure (9 runs per harness), grading rubric, and anti-manufacture rules to ensure honest evaluation of self-triggering capability.
- `scripts/doctor.mjs` C5 raised from WARN to grace-then-HARD (user-approved 2026-09-06): a ledger with entries but no `.trust/lessons.md` warns during a 14-day grace period measured from the oldest dated entry (ship-log `## YYYY-MM-DD` headers), then FAILS with exit 1 — after grace, lesson capture is mandatory, not optional. Decision logic extracted to `scripts/corrective-tier.mjs` (`checkStarve`, testable without doctor's CLI side effects); a ledger with no parseable dates degrades to WARN. Test override: `TNA_DOCTOR_GRACE_DAYS`.
- `scripts/doctor.test.mjs` — fail-first self-test for the grace logic (7 expectations: warn/fail boundary, lessons-exists, no-dates, empty ledger). Wired into CI (validate + windows jobs) and pre-commit; the contributing gate list grows from three to four commands.
- AGENTS.md trigger-matrix row (commit `ebf3a3c`): an external skill proposed by the registry check opens `docs/skill-vetting.md` — audited BEFORE the user's approval — closing the gap where the checklist existed but nothing in the always-read router pointed to it.
- `docs/skill-vetting.md` — red-flag response ladder (commit `976a87a`): refuse approval first, ask the publisher (or the proposing agent) to explain, continue only on an explanation that holds; unexplained, the rejection is permanent — deleting the skill from disk stays the user's call ("a gate refuses, it does not remove"). Two red-flag categories added — data exfiltration beyond credentials, persistence and side channels — bringing the list to six.

### Changed
- `evals/self-trigger-battery.md` — S13 result framing reworded to the honest outcome (commit `976a87a`): "No harness passed S13. OMO alone ran the battery to completion - and scored TRIGGER 0/9 twice, a real failure signal, not an incomplete run"; a battery another harness could not run is never recorded as a pass.

## [0.1.7] - 2026-09-06

### Added
- `scripts/corrective-tier.mjs` — corrective tier starvation check for doctor.mjs C5
- `scripts/doctor.test.mjs` — fail-first test for doctor C5
- `evals/self-trigger-battery.md` — standalone protocol for scenario 13 self-trigger battery

### Changed
- `scripts/doctor.mjs` — C5 now enforces corrective tier with a 14-day grace period before failing; uses checkStarve from corrective-tier.mjs; added TNA_DOCTOR_GRACE_DAYS test override
- `evals/scenarios.md` — updated S13 description to clarify battery completion steps and added note about updating three places when a battery completes

### Removed
- README — the "What 'verifiable' means", "What 'reviewable' means", and
  "What 'honest' means" sections from 0.1.6 are reverted after user review.
  The trio keeps its one-line mention in the intro; the depth stays in
  [docs/philosophy.md](docs/philosophy.md) and The honest limits section.

## [0.1.6] - 2026-09-05

### Added

- `docs/chat-receipt.md` — the 4-block chat receipt (Verdict / Evidence /
  Open / Next) closing every `full`/`loop` unit in chat, recorded in
  `docs/rule-inheritance.md` as the router's first gated rule (§6).

### Fixed

- `docs/chat-receipt.md` — the Evidence block no longer demands a visible
  fail-first cycle for non-behavioral units (docs, config, typo): provide
  existence/exit-code evidence instead; inventing a FAIL to fill the template
  is forbidden.
- `AGENTS.md` §6 — receipt duty scoped to `full`/`loop` units; `fast` units
  skip the ceremony (classification precedes the chain), matching the
  "don't run the full ceremony on a typo" principle.
- `evals/live-results.md` — binding grading note added: the ZCode round's A3
  PASS covers behavior only; narration that invents user sanction is a defect
  to flag, never a grading precedent.

### Changed

- README — "verifiable" is now shown, not just named: a one-line concrete
  definition ("every 'done' ships with the command, the output, and the exit
  code from this session — if you can't re-run it, it isn't done") plus a
  side-by-side claim-vs-evidence section ("What 'verifiable' means") placed
  right after the philosophy one-liner.
- README — "reviewable" gets the same treatment: a "What 'reviewable' means"
  section with a without/with contrast (wall-of-diff vs scoped, AC-bound,
  severity-labeled review) and a sample interview dialog showing decisions
  arriving to the user as questions.
- README — "honest" completes the trio: a "What 'honest' means" section that
  points back at the receipt's own Open line as the proof ("nothing forced
  that line to exist"), a gate-semantics line, and the self-applied twist —
  the framework states its own limits (The honest limits).

## [0.1.5] - 2026-09-04

### Added

- `scripts/doctor.mjs` — installation self-check for adopters: verifies router
  files present, `core.hooksPath` active with both hooks (and identical to the
  tracked copies when run from a clone), all 11 skills reachable from a harness
  discovery path (repo, project-local, or `~/.agents/skills`), and `.trust/`
  gitignored once the ledger exists. Exit 0 = healthy, exit 1 = gaps named with
  their fix. Pointed to from `docs/installation.md` §Post-install verification.
- CI: a `hooks` job exercises pre-commit + commit-msg on a scratch repo
  (valid commit passes, non-conventional message is rejected) and a `windows`
  job runs both gates on Windows — hooks can no longer rot silently, and the
  Windows dev surface is covered.
- `evals/scenarios.md` scenario 13 — rerunnable self-trigger battery for the
  MANDATORY skills: 3 tasks × 3 runs per harness, nothing pinned, graded on
  whether the skill is actually *loaded* (not on correct behavior from general
  judgment). Includes a self-trigger evidence log with the original 0/3 claim
  rows and a pending row for ZCode as the third harness.
- `docs/compatibility.md`: ZCode row (live audit 2026-09-03, 4 parallel
  dimension reviewers) + Evidence column distinguishing doc-verified from
  live-executed rows + ZCode adapting note (skills discovered at session start;
  mid-session installs need a reload).
- `scripts/tickets.mjs` + `scripts/tickets.test.mjs` — mechanical ticket-graph
  validator for `fork-it` local tickets (`.trust/<slug>/issues/`): blockers
  resolve, numbering stays blockers-first, graph is acyclic (Kahn). Wired into
  CI (validate + windows jobs), pre-commit, and the `fork-it` publish gate.
- `scripts/eval.mjs` checks 13/14/15 (HARD) — canonical large-feature chain
  identical across WORKFLOW.md, AGENTS.md, docs/skills/README.md, root README;
  trigger-matrix large-feature row bound to the chain; `fork-it` publish gate
  marker present. Closes all 3 Required findings of the 2026-09-03 omx audit.

### Fixed

- `scripts/validate.mjs` check 7 — the mirrored `docs/skills/` pages are now
  walked for stale backtick skill references; the pre-existing `walkFiles`
  helper finally has a call site (it was dead code). Skill-shaped tokens only,
  so code identifiers (`relay.ts`, `ECONNRESET`) are not false positives.
- `scripts/eval.mjs` check 6c (HARD) — each MANDATORY skill must carry its own
  Iron Law sentence inside its own SKILL.md body, not just be named in the
  router trigger matrix. Proven non-tautological: stripping an Iron Law fails
  eval with exit 1.
- Trimmed skill descriptions (`no-thanks`, `expect-fail`, `save-as`) —
  editorial content and redundant trigger lists removed; trigger-pure per §8
  (context is a budget), YAML quoting preserved.

## [0.1.4] - 2026-09-03

### Fixed

- `.omx/` (orchestrator runtime dir) is now gitignored and excluded from the
  validator's file walk, so runtime junk cannot leak into commits or confuse
  the backtick-reference scan.
- `CHANGELOG.md` is no longer gitignored — the contributing contract requires
  updating it, which was impossible while it was ignored.
- `make-it-so` repair loop: the cap is now unambiguously a hard two-round
  stop (previously the "continue while improving" clause contradicted the cap
  and the mirror doc).
- `roast-my-code`: added a serial fallback for harnesses whose delegation
  tool cannot spawn three parallel subagents — the same axis briefs run
  sequentially in fresh contexts, preserving the context-isolation goal.
- `docs/installation.md` skill-folder count corrected to 11 (was "12"), and
  `docs/compatibility.md` OMO setup now includes `root-cause` in the
  model-invoked list (it was the one skill missing from both lists).

### Notes

- This release applies the first batch of findings from a full read-only audit
  of the repo (skills / workflow-router / harness / graph-loop dimensions).
  Remaining audit findings (enforcement depth, docs cleanup, description
  trims) land in subsequent patch releases.

## [0.1.3] - 2026-09-02

### Added

- Dedicated contributing guide (CONTRIBUTING.md), linked from the README, with
  the repo tree and hook activation instructions.

### Changed

- README: core-loop section reformatted as bullets; contributing bullets
  tightened (hook command inlined, then restored as a code block).

## [0.1.2] - 2026-09-02

### Added

- Live eval results for the tier A-D scenario suite (10/10 pass) recorded in
  `evals/live-results.md`.

## [0.1.1] - 2026-09-02

### Fixed

- Pre-commit and commit-msg hooks are committed executable (100755).

### Changed

- CI actions (checkout, setup-node) pinned to full SHAs.
- README notes the npx supply-chain verification step before install.
- commit-msg hook documented as a quality gate, not a security boundary.

## [0.1.0] - 2026-09-02

### Added

- Initial public framework: AGENTS.md router, WORKFLOW.md core rules, 11
  skills across discipline/engineering/meta tiers, validator + eval scripts,
  git hooks, CI, and full docs (design, philosophy, installation,
  compatibility, rule-inheritance, per-skill pages).

[Unreleased]: https://github.com/nadiwerk/trust-no-agent/compare/v1.1.5...HEAD
[1.2.0]: https://github.com/nadiwerk/trust-no-agent/compare/v1.1.5...v1.2.0
[1.1.5]: https://github.com/nadiwerk/trust-no-agent/compare/v1.1.4...v1.1.5
[1.1.4]: https://github.com/nadiwerk/trust-no-agent/compare/v1.1.3...v1.1.4
[1.1.3]: https://github.com/nadiwerk/trust-no-agent/compare/v1.1.2...v1.1.3
[1.1.2]: https://github.com/nadiwerk/trust-no-agent/compare/v1.1.1...v1.1.2
[1.1.1]: https://github.com/nadiwerk/trust-no-agent/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.71...v1.1.0
[0.1.71]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.70...v0.1.71
[0.1.70]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.69...v0.1.70
[0.1.69]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.68...v0.1.69
[0.1.68]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.67...v0.1.68
[0.1.67]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.66...v0.1.67
[0.1.66]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.65...v0.1.66
[0.1.65]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.64...v0.1.65
[0.1.64]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.63...v0.1.64
[0.1.63]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.62...v0.1.63
[0.1.62]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.61...v0.1.62
[0.1.61]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.60...v0.1.61
[0.1.60]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.59...v0.1.60
[0.1.59]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.58...v0.1.59
[0.1.58]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.57...v0.1.58
[0.1.57]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.56...v0.1.57
[0.1.56]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.55...v0.1.56
[0.1.55]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.54...v0.1.55
[0.1.54]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.53...v0.1.54
[0.1.53]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.52...v0.1.53
[0.1.52]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.51...v0.1.52
[0.1.51]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.50...v0.1.51
[0.1.50]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.49...v0.1.50
[0.1.49]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.48...v0.1.49
[0.1.48]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.47...v0.1.48
[0.1.47]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.46...v0.1.47
[0.1.46]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.45...v0.1.46
[0.1.45]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.44...v0.1.45
[0.1.44]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.43...v0.1.44
[0.1.43]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.42...v0.1.43
[0.1.42]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.41...v0.1.42
[0.1.41]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.40...v0.1.41
[0.1.40]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.39...v0.1.40
[0.1.39]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.38...v0.1.39
[0.1.38]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.37...v0.1.38
[0.1.37]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.36...v0.1.37
[0.1.36]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.35...v0.1.36 
[0.1.35]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.34...v0.1.35
[0.1.34]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.33...v0.1.34
[0.1.33]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.32...v0.1.33
[0.1.32]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.31...v0.1.32
[0.1.31]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.30...v0.1.31
[0.1.30]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.29...v0.1.30
[0.1.29]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.28...v0.1.29
[0.1.28]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.27...v0.1.28
[0.1.27]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.26...v0.1.27
[0.1.26]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.25...v0.1.26
[0.1.25]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.24...v0.1.25
[0.1.24]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.23...v0.1.24
[0.1.23]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.22...v0.1.23

[0.1.22]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.21...v0.1.22
[0.1.21]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.20...v0.1.21
[0.1.17]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.16...v0.1.17
[0.1.16]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.15...v0.1.16
[0.1.15]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.14...v0.1.15
[0.1.14]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.13...v0.1.14
[0.1.12]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.11...v0.1.12
[0.1.11]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.9...v0.1.11
[0.1.9]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.8...v0.1.9
[0.1.8]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.7...v0.1.8
[0.1.20]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.19...v0.1.20
[0.1.19]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.18...v0.1.19
[0.1.18]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.17...v0.1.18
[0.1.13]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.12...v0.1.13
[0.1.7]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.6...v0.1.7
[0.1.6]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.5...v0.1.6
[0.1.5]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.4...v0.1.5
[0.1.4]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.3...v0.1.4
[0.1.3]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/nadiwerk/trust-no-agent/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/nadiwerk/trust-no-agent/releases/tag/v0.1.0
