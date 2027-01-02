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

## Independent verification recipe

Operator attestation (`--attest-live-host`) records what the operator ran; it
is not independent verification. A second operator can reproduce the proof
with the same hash-bound tooling and own the result:

1. Choose the plan: `node scripts/t4-matrix.mjs --plan smoke` checks the 32
   daily-change cells (8 harnesses x **K1, K4, K6, K7**); `--plan full` checks
   the 104 release cells (8 harnesses x K1-K13).
2. Collect a blank row file:
   `node scripts/t4-matrix.mjs --template smoke --out .trust/rows.verify.json`
   (use `full` for release proof). For every row, run K1/K4/K6/K7 in a real
   session on that harness, save the output inside the project, and record the
   exact command, saved output path, and verdict. Use `PASS`, `FAIL`, or
   `INCONCLUSIVE`; a capability gap is `UNSUPPORTED` only for the documented
   K10 exceptions. Never copy a row from another harness or invent an output.
3. Build and check the hash-bound matrix:
   `node scripts/t4-matrix.mjs --rows .trust/rows.verify.json --out .trust/live-t4-matrix.json`
   and
   `node scripts/t4-matrix.mjs --check .trust/live-t4-matrix.json --mode smoke`
   (use `--mode full` for the 104-cell release matrix). This recomputes every
   command/output hash and the matrix digest; a changed output fails closed.
4. Verify the K10 exception versions:
   `node scripts/t4-matrix.mjs --probe-capability all`. Exit 0 confirms both
   exceptions still match their measured binaries (codex 0.180.0, opencode
   1.19.6); exit 1 means a newer binary needs a fresh done-gate probe before
   the exception can be kept; exit 2 means the binary was unavailable and the
   capability is unproven.
5. For a genuinely independent proof, the second operator runs step 2's live
   sessions themselves and keeps their own transcript/output hashes; they then
   run step 3's `--check` against those outputs. `--check` proves binding and
   matrix shape, not that a historical session occurred. A scheduled smoke run
   uses the same five steps on each change or at the agreed cadence, and the
   full matrix remains the release close.

## CI tiers and branch protection

The GitHub workflow runs four jobs on every push and PR to `master`/`main`:
`validate` (Structural validation), `validate-shard-2` (Structural validation
(shard 2)), `hooks` (Git hooks gate), and `windows` (Windows smoke (portable
core checks), five portable checks only). The two validation shards are the
171-step mirror parsed by `scripts/tna-ci.mjs` (`--list`, `--from`,
`--compact`); the workflow itself has no path filter or cheap/full tier split.

Current tiers:

| Tier | Command / trigger | Scope |
|---|---|---|
| Commit-time | local `pre-commit` / `commit-msg` hooks | structural, eval, and selected self-tests plus file-budget and enforcement-surface ratchets; Conventional Commits |
| Change-scoped local CI | `node scripts/tna-ci.mjs --affected` | skips unrelated standalone `scripts/*.mjs` test steps for changed script/test files; any other path falls back to the full step list |
| Full local mirror | `node scripts/tna-ci.mjs` | both validation shards (171 steps), run before handoff and at release |
| GitHub CI | every push / PR | all four jobs; `hooks` exercises the git hooks and `windows` runs only the documented smoke subset |
| Pre-push hook | `scripts/pre-push.mjs` | reruns the full local mirror only when the pushed range touches `.github/workflows/`; fails closed when the changed range cannot be diffed |

Branch protection is applied on `master` (status 2027-01-02, owner-approved and
read back through the GitHub API):

1. A pull request is required before merging to `master`; direct pushes, force
   pushes, and branch deletion are blocked, and admins are enforced.
2. The four CI status checks named above (`Structural validation`,
   `Structural validation (shard 2)`, `Git hooks gate`,
   `Windows smoke (portable core checks)`) are required and branches must be up
   to date before merge. Pull requests require zero approving reviews so the
   maintainer workflow remains usable.
3. The applied state was verified with an authorized maintainer token
   (`GH_HOST=github.com gh api repos/nadiwerk/trust-no-agent/branches/master/protection`)
   and recorded in the private release ledger.

## Scope boundaries

The T4 harness list (`claude`, `droid`, `dsh`, `opencode`, `omp`, `pi`,
`codex`, `antigravity`) and its documented exceptions live in
`scripts/t4-matrix.mjs`; they describe what this repository's release proof
currently covers. A harness outside that list still works with the universal
core (see [compatibility.md](compatibility.md)); it simply has no row in the
maintainer release matrix until a live proof is added.
