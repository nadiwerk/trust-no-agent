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
node scripts/eval-gate.mjs --record arm.json --agent '<label>'
node scripts/eval-gate.mjs --check
```

Records live in `results.jsonl` and name the case version they measured.
`hidden/` holds real failures the reported suite is never tuned against.
