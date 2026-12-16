# NOTICE — provenance and attribution

trust-no-agent was built for our own daily work. Parts of its design lineage
trace to publicly available, MIT-licensed agent-skill collections. This file
is the honest record of that lineage: what was borrowed, what was rewritten,
and what is entirely ours.

## What the record shows

A measured provenance audit (n-gram containment scan of every shipped file
against the full text of the reference corpora, `.trust/rebirth/` in the
private working tree) was run before release. Every prose passage found to
share expression with an upstream source was **rewritten in our own voice and
structure** until each file measured at or below the noise floor of shared
industry vocabulary. What remains is idea-level influence — which copyright
does not protect and we are not required to disclose — but the credit is
given anyway, because it is true and because ideas have origins worth naming.

## Design lineage by source

### superpowers — Jesse Vincent (MIT)

Conceptual ancestors of four disciplines:

- `expect-fail` — the enforcement of test-first development: a test that has
  never been seen to fail proves nothing (superpowers' TDD discipline)
- `root-cause` — debugging as phase-ordered investigation: find the cause
  before proposing the fix (superpowers' systematic-debugging)
- `no-thanks` — review feedback as claims to verify, never commands to obey;
  agreement is shown in the work, not performed in words
  (superpowers' receiving-code-review)
- `receipts` — completion claims require fresh verification evidence
  (superpowers' verification-before-completion)

### mattpocock-skills — Matt Pocock (MIT)

Conceptual ancestors of three skills:

- `roast-my-code` — structured review against a named smell baseline with
  independent parallel reviewers (mattpocock's code-review)
- `slice-it` — work decomposition into vertically-sliced, dependency-ordered
  tickets approved before execution (mattpocock's to-tickets)
- `breakpoint/spec-export` — the canonical spec artifact: user stories,
  decisions made, acceptance criteria, out-of-scope (mattpocock's spec
  format)

### agent-skills — Addy Osmani (MIT)

- Trigger-evaluation ideas informing `scripts/trigger-eval.mjs` — measuring
  whether skill descriptions actually fire when they should.

### Industry maxims

- "Make the change easy, then make the easy change" — Kent Beck's widely
  quoted aphorism, cited in `slice-it/decomposition.md` as a quotation.

## What is entirely ours

The enforcement machinery — the local contamination gate, the evidence/receipt
ledger pipeline, the veto hooks, the parity pins, the doctor, the eval
battery — has no upstream ancestor. Neither do the chained workflow
(`breakpoint → slice-it → make-it-so → roast-my-code → receipts`), the
Iron Laws as formulated here, the `.trust` ledger system, nor the
engineering-floor synthesis. Measured provenance for every shipped file is
reproducible with the scanner described above.

## License texts of credited sources

All three credited collections are MIT-licensed:

```
MIT License

Copyright (c) 2025 Jesse Vincent
Copyright (c) 2026 Matt Pocock
Copyright (c) 2025 Addy Osmani

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
