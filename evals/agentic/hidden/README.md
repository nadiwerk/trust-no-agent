# Hidden slice

Cases here are real failures kept out of the public suite so the reported
numbers cannot be tuned against them. The runner loads a case root explicitly,
so nothing in this directory runs by default:

```text
node scripts/agentic-eval.mjs --agent cmd --cmd "<agent>" --cases evals/agentic/hidden
```

Promote a production failure here with the intake command:

```text
node scripts/eval-intake.mjs --report failure.json --hidden
```

The case lands with `split: "hidden"` and `mustPass: true`. It stays red until
fixture/, gold/, and check.mjs are filled.

`test-first-discount` is the first seeded case. It comes from a real
native-loader run that edited the source before writing the regression test.
Its check rejects a source-first episode through `orderedActions`, and the
default suite never loads it.
