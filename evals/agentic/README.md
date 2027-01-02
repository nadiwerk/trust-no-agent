# Agentic evals

State-based cases for one harness. Start with `docs/evals/agentic-v1.md` for the
schema and the null/gold contract.

CI runs `node scripts/agentic-eval.test.mjs` and the results gate; the live
agent run is manual:

```text
node scripts/agentic-eval.mjs --agent cmd --cmd "<agent command>"
```

A live run becomes evidence only when recorded:

```text
node scripts/eval-gate.mjs --record arm.json --agent '<label>' --model '<model label>'
node scripts/eval-gate.mjs --check
```

Records live in `results.jsonl` and name the case version they measured.
Pre-meter records that never captured model/cost carry `historical: true`:
they still cover must-pass cases as quality-only evidence, while active
attribution and cost-gap warnings apply only to non-historical records.
Historical records carrying model/cost attribution are rejected, not backfilled.
`models.json` declares which model labels are current and strong-tier; it
starts empty so no record passes on a guessed label. Two consecutive saturated
records require a decision in `retirements.jsonl`; a `retired` decision must
leave the router's MANDATORY list. `hidden/` holds real failures the reported
suite is never tuned against.

## Adopter path

The eval harness is a development tool, not payload. Nothing here ships in
`plugin/`: the payload stays byte-identical, and an adopter who never runs these
scripts loses no enforcement. The reason is deliberate — a proof tool that lives
inside the thing being proved proves nothing.

An adopter who wants evidence for themselves runs the repo, not the plugin:

```text
git clone https://github.com/nadiwerk/trust-no-agent && cd trust-no-agent
node scripts/agentic-eval.mjs --agent null --trials 1     # sanity: fixtures fail
node scripts/agentic-eval.mjs --agent gold --trials 1     # sanity: patches pass
node scripts/skill-arm.mjs --skill .agents/skills/expect-fail/SKILL.md --case test-first-order --trials 6 --agent 'node "$TNA_REPO_ROOT/scripts/claude-action-log.mjs" {skill} "$TNA_PROMPT"'
node scripts/eval-gate.mjs --check
```

Cost is real, not symbolic: a 6-trial priced arm measured $0.19 for the control
and $0.31 for the treatment on one model, and a 10-trial diagnosis arm measured
$0.62 against $1.55. Price an arm before promising one.

The live example requires an authenticated Claude CLI and incurs charges.
The gate checks recorded evidence, not the preceding live run. A green gate
does not establish that a skill helps a particular model.
