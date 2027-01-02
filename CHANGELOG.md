# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed

- **Historical eval evidence.** Classified pre-meter records as quality-only, preserved must-pass coverage, rejected backfilled model/cost attribution, and kept the strong-tier environment warning visible.

## [1.0.3] - 2027-01-01

Patch release on top of 1.0.2: harden evidence and receipt gates, refresh release proof tooling and docs, and stop generic ledger-audit component nouns from forming false recurring-pattern findings.

### Fixed

- **Evidence and receipt gates.** Hardened doctor and gate-meter evidence paths, preserved `record-receipt.mjs` Next metadata, resolved ledger recurrences, and added the pre-commit enforcement-surface guard.
- **Ledger audit noise.** Treated framework component nouns (`ledger`, `audit`) as stopwords so names such as `ledger-audit` no longer become recurring-pattern findings; added regression coverage for both terms.
- **Release proof tooling.** Added T4 capability probes and the independent verification recipe, refreshed autonomy proof dates, and synced compatibility, installation, eval, and contributor docs with the T4 v1.0.2 evidence record.

### Changed

- **Generated payloads.** Synced distribution mirrors after the gate, proof-tooling, and ledger-audit updates.
- **Enforcement surface baseline.** Re-pinned the enforcement-surface ceiling after the gate-script changes.

## [1.0.2] - 2027-01-01

Patch release on top of 1.0.1: fix bring-your-own skill overlay mapping and runtime validation so external user skills validate cleanly.

### Fixed

- **Bring-your-own overlay validation.** The overlay registry and onboarding now share one canonical anchor catalog across discipline, engineering, and meta skills (and flat packaged installs). Onboarding also filters trigger suggestions to the registry 40-character bound and preserves `workflowChoice` during standalone `--map-only`.
- **Coverage.** Added the hermetic bring-your-own workflow self-test (`scripts/overlay-workflow.test.mjs`) and wired it into CI.

### Changed

- **Generated payloads.** Synced all 34 distribution mirrors to the fixed setup-tna scripts.

## [1.0.1] - 2026-12-31

Patch release on top of 1.0.0: align public documentation and site copy with
the ten bundled skills and canonical chain, and record the clean maintainer
release baseline. No gate or runtime behavior changes.

### Changed

- **Documentation and site alignment.** CONTRIBUTING, installation, skill
  vetting, and site copy now describe the ten shipped skills and the
  `breakpoint` -> `slice-it` -> `make-it-so` -> `roast-my-code` -> `receipts`
  chain.
- **Maintainer release boundary.** `docs/maintainer-release.md` records the
  clean baseline and keeps maintainer live-host proof separate from ordinary
  project adoption.

## [1.0.0] - 2026-12-31

First public release of the trust layer for AI coding agents: proof over
promises, with every "done" backed by fresh verification evidence.

### Added

- **Discipline router and skills.** A session router (`AGENTS.md`, `WORKFLOW.md`)
  carries the Iron Laws and ten bundled skills: `breakpoint`, `expect-fail`,
  `make-it-so`, `no-thanks`, `pr-flow`, `receipts`, `roast-my-code`,
  `root-cause`, `setup-tna`, and `slice-it`. Every rule that matters is pinned by
  an executable check and a four-block receipt: Verdict, Evidence, Open, Next.
- **Mechanical gates and harness adapters.** Evidence-bound commit and push
  gates, append-only ledger guard, receipt enforcement, done-gate, runtime veto
  adapters, and output-trim ship for Claude Code, Codex, OpenCode, Droid, OMP,
  Pi, DSH, Devin, Antigravity, Gemini, Copilot, and generic agent runtimes where
  each harness exposes the required hook seam.
- **Installer and doctor.** `setup-tna` and `onboarding.mjs` install or refresh
  the router, skills, hooks, and payload copies with consent, byte verification,
  rollback records, and upgrade migration. `doctor.mjs` reports installation
  readiness per harness and keeps live-host proof as a separate,
  operator-attested dimension.
- **Test evidence and verification tooling.** `record-test-evidence.mjs` binds
  fresh test runs to the processed tree, `settlement.mjs` checks claims against
  real tool output, and the local runner `tna-ci.mjs` offers bounded parallel
  execution, fail-fast logs, and an `--affected` fast lane. The repository ships
  a 170-step verification suite with seeded property/fuzz checks, mutation
  sensitivity checks, and vacuity guards.
- **Evaluation harness and documentation.** Skill evals, trigger checks, arm
  records, compatibility evidence, installation guides, architecture notes, and
  a separate maintainer release loop document how to install, adopt, audit, and
  release the framework without coupling adopter workflows to maintainer proof.
- **Public compatibility and security posture.** Documented harness support
  matrix, explicit unsupported seams, fail-open adapter boundaries, skill
  vetting guidance, session forensics, secret scanning, and supply-chain pinned
  GitHub Actions workflows.

### Changed

- **Installer-owned hardening cleanup.** Obsolete installer-owned local
  hardening patches are reported as safe to remove during refresh, while
  deliberate customization of a file is preserved with a concrete repair path
  and reported rather than overwritten.
- **User-facing baseline.** Internal working notes, machine-specific paths, and
  references to unrelated private projects were removed from the tracked tree;
  the public repository starts with one clean root commit and a single release
  history.

### Security

- **Evidence-only irreversible-action gate.** Commit, push, ledger, and publish
  actions require fresh, content-bound test evidence; stale or failed evidence
  closes the gate again. Release edits, ledger rewrites, and indirect shell
  bypasses are vetoed before they execute.

[Unreleased]: https://github.com/nadiwerk/trust-no-agent/compare/v1.0.3...HEAD
[1.0.3]: https://github.com/nadiwerk/trust-no-agent/releases/tag/v1.0.3
[1.0.2]: https://github.com/nadiwerk/trust-no-agent/releases/tag/v1.0.2
[1.0.1]: https://github.com/nadiwerk/trust-no-agent/releases/tag/v1.0.1
[1.0.0]: https://github.com/nadiwerk/trust-no-agent/releases/tag/v1.0.0
