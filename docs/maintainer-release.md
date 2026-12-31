# Maintainer release and proof loop

This procedure is for maintainers cutting a release of the trust-no-agent
framework itself. It is **not** required to use the framework in another
project: adoption uses the project's own router, skills, and proof commands
(`AGENTS.md` `proof-commands` or `.github/workflows/*.yml`) through the
universal setup in [installation.md](installation.md).

## Two loops, kept separate

- **Universal project loop** — the trust layer installed in a project: the
  project's own gates settle completion claims, doctor checks installation
  readiness for the harnesses in use, and a two-sided deny-then-allow proof is
  run in the harness(es) the project actually uses. No eight-harness matrix is
  required.
- **Maintainer release loop** — the repository release checklist below,
  including the full eight-harness T4 matrix and operator attestation. That
  proof describes this repository's release, not the requirements of an
  adopting project.

## Release checklist

1. **Prepare the version.** Start a release branch from `master`, update all
   14 version carriers (pinned by `scripts/plugin.test.mjs`) to the same
   `x.y.z`, and add the dated `## [x.y.z]` section plus compare links to
   [CHANGELOG.md](../CHANGELOG.md). Run the payload generators so mirrors stay
   byte-identical:
   `node scripts/sync-payloads.mjs --write` and
   `node scripts/build-adapters.mjs --write`.
2. **Run the gates.** `node scripts/validate.mjs`,
   `node scripts/eval.mjs`, `node scripts/sync-payloads.mjs --check`,
   `node scripts/build-adapters.mjs --check`, and the full local CI suite
   (`node scripts/tna-ci.mjs`). Record evidence at the final commit before
   pushing.
3. **Merge and tag.** Open the release PR to `master`, merge it after CI is
   green, and push an annotated `vX.Y.Z` tag. The release workflow
   (`.github/workflows/release.yml`) requires the tag version to match
   `plugin/plugin.json` and a matching CHANGELOG section, then publishes the
   GitHub Release from that section.
4. **Refresh and prove the host.** Refresh installed payloads with
   `node scripts/onboarding.mjs --refresh`, verify doctor reports installation
   readiness full, then run the two-sided live proof and the full T4 matrix
   (eight target harnesses × K1–K13, with the documented exceptions
   `codex/K10` and `opencode/K10`) as described in
   [installation.md](installation.md#live-host-proof-attestation). Record
   operator attestation with `--attest-live-host`; doctor labels it
   `operator-attested`, never independent proof. A version bump supersedes
   older attestations, so re-attestation is part of the release close.
5. **Clean up.** Close or delete temporary release branches and verify the
   release state, tag target, and master CI from the remote, not from local
   command exit codes.

## Clean baseline

Published release tags are immutable: never force-push or rewrite a tag that
has been released. If the public history itself must be reset, keep a local
mirror backup, archive the old repository privately, start a new public
repository from a single clean root commit, run the gates, and publish the new
baseline as `v1.0.0` with its own annotated tag and Release.

## Scope boundaries

The T4 harness list (`claude`, `droid`, `dsh`, `opencode`, `omp`, `pi`,
`codex`, `antigravity`) and its documented exceptions live in
`scripts/t4-matrix.mjs`; they describe what this repository's release proof
currently covers. A harness outside that list still works with the universal
core (see [compatibility.md](compatibility.md)); it simply has no row in the
maintainer release matrix until a live proof is added.
