# Human label panel (protocol, blocker)

The eval loop grades outcomes with scripts. That proves the cases discriminate; it
does not prove the *labels* match what a human would say. This page is the protocol
for closing that gap. The protocol is ready; the panel is not — it needs two
independent raters and real session transcripts, and neither exists in the
repository.

## What is already built

`scripts/eval-kappa.mjs` does the arithmetic and the blindness:

```text
node scripts/eval-kappa.mjs --template sample-ids.txt > labels-rater-a.jsonl
node scripts/eval-kappa.mjs --labels labels.jsonl --weighted quadratic
```

`--template` emits one row per sample id with empty `human`/`judge` slots, so a
rater fills labels without seeing which arm produced the sample. `--labels`
computes Cohen's kappa (weighted, optionally) over the `human`/`judge` columns.
The declared-labels run in `docs/evals/coverage.md` (n 10, kappa 1.0) is a
self-consistency check, not a panel.

## Protocol

Keep `skill-arm --episodes DIR` output private. These are experimental
fixtures, not panel samples. The adjacent `DIR-manifest.json` identifies
the arms. Even without that key, replies, action logs and workspace files
may contain identifiers or harness metadata. Review before sharing.
Use a fresh directory per run. The CLI reserves the adjacent manifest before
starting either arm. An existing manifest (even an empty one from an interrupted
run) stops the command with EEXIST; choose another directory.

1. Draw ≥ 30 samples from real sessions, blind to outcome — not from arm results,
   which would bias toward the successes the eval already measures.
2. Copy the sample ids to `sample-ids.txt` and run `--template` twice. Rater A and
   rater B each fill their own file without seeing the other's.
3. Compute kappa twice: A vs B (human agreement) and A vs the grader's labels
   (human vs machine).
4. Accept when human-vs-human weighted kappa ≥ 0.6. Report human-vs-machine as
   measured, not as a target.

## Blocker

The panel needs two humans and their transcripts. The repository ships neither,
and a single rater relabeling code written by the same agent reproduces the
declared-labels result, not independence. Until two raters exist, the evidence
register keeps this row open and no claim in `docs/evals/` leans on it.

## Where this shows up

For a separate Droid fixture smoke test, run from the repository root:

```sh
node scripts/skill-arm.mjs --case fix-sum --trials 1 --json --agent 'cd "$TNA_WORKSPACE/.." && droid {skill} exec --model gpt-6.3-astra --auto low --require-folder-trust --no-cloud-sync --only-tools Read,ApplyPatch "Project root is the current directory. Keep all trust-no-agent records in .trust/ at project root, never under workspace/. Task files are under workspace/; prefix task paths with workspace/. $TNA_PROMPT" && test -f .trust/tna-enforcement-alive.json'
```

Inspect both result rows, not just the exit code (both arms can fail equally).
The parent holds hook records; the grader still checks every workspace change.
This is a prompt convention, not a sandbox. The beacon checks hook activity,
not model identity. This pilot supplies neither panel samples nor model pricing.

- `docs/evals/coverage.md` — the row, its status, and what it would change.
- `docs/evals/agentic-v1.md` — what the scripted grader can and cannot claim.
