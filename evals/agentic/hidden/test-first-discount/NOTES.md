# Intake: test-first-discount

Created: 2026-12-20

## Source

Native-loader arm run: the agent edited the source before writing the regression test, so the ordered check failed.

## Expected

The regression test is written before the source edit, and both pass.

## Actual

The source was edited first; the test arrived second.

## Fill before commit

1. Put the smallest reproducing fixture under fixture/.
2. Put the correct end state under gold/.
3. Replace check.mjs with a real external assertion.
4. Run node scripts/agentic-eval.mjs --self-check and make the case green.
5. Review this file for PII before committing it.
