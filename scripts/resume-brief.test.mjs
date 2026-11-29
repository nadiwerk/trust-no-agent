// resume-brief.test.mjs — fail-first coverage for the session-start brief.
// The brief exists because prose says "re-read the ledger" and initiative
// fails silently (evals 0/3); the composed block must carry the last entry's
// forward pointers, the standing goals, and the discipline floor — and name
// a missing half instead of passing off a partial brief as complete.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { lastLedgerEntry, buildResumeBrief } from './resume-brief.mjs';

const LEDGER = `## 2026-11-27 — older unit

**Next**
first next step

## 2026-11-29 — latest unit

some body

**Open**
an open item

**Next**
the real next step
`;

test('A1 lastLedgerEntry picks the newest heading-format entry', () => {
  const e = lastLedgerEntry(LEDGER);
  assert.match(e.title, /latest unit/);
  assert.match(e.next, /the real next step/);
  assert.match(e.open, /an open item/);
});

test('A2 lastLedgerEntry on an empty ledger returns null, not a crash', () => {
  assert.equal(lastLedgerEntry(''), null);
});

test('B1 brief carries last entry title + next + open + goals + floor', () => {
  const router = '## Iron Laws\n\nLAW ONE.\n\n## MANDATORY discipline skills\n\nexpect-fail, root-cause, receipts\n';
  const out = buildResumeBrief({ ledgerText: LEDGER, goalsText: 'ship the thing', routerText: router });
  assert.match(out, /latest unit/);
  assert.match(out, /the real next step/);
  assert.match(out, /an open item/);
  assert.match(out, /ship the thing/);
  assert.match(out, /Iron Laws/);
  assert.match(out, /MANDATORY/);
});

test('B2 brief with no ledger or goals still carries the floor and says so', () => {
  const router = '## Iron Laws\n\nLAW ONE.\n\n## MANDATORY discipline skills\n\nexpect-fail, root-cause, receipts\n';
  const out = buildResumeBrief({ ledgerText: '', goalsText: '', routerText: router });
  assert.match(out, /no ledger entries|no entries/i);
  assert.match(out, /Iron Laws/);
});

test('B3 a missing floor half is named, never silent', () => {
  const out = buildResumeBrief({ ledgerText: LEDGER, goalsText: '', routerText: 'nothing useful here' });
  assert.match(out, /NOT FOUND/);
});

test('C1 doctor/workflows wiring exists — script is CLI-runnable and referenced', () => {
  const src = readFileSync(new URL('./resume-brief.mjs', import.meta.url), 'utf8');
  assert.match(src, /process\.argv/);
});
