# Agentic evals

State-based cases for one harness. Start with `docs/evals/agentic-v1.md` for the
schema and the null/gold contract.

CI runs `node scripts/agentic-eval.test.mjs`; the live agent run is manual:

```text
node scripts/agentic-eval.mjs --agent cmd --cmd "<agent command>"
```
