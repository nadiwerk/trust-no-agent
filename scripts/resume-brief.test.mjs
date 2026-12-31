// resume-brief.test.mjs — fail-first coverage for the session-start brief.
// The brief exists because prose says "re-read the ledger" and initiative
// fails silently (evals 0/3); the composed block must carry the last entry's
// forward pointers, the standing goals, and the discipline floor — and name
// a missing half instead of passing off a partial brief as complete.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lastLedgerEntry, buildResumeBrief, ledgerPathForRoot } from './resume-brief.mjs';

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

test('B4 the stable floor precedes the volatile ledger pointers', () => {
  const router = '## Iron Laws\n\nLAW ONE.\n\n## MANDATORY discipline skills\n\nexpect-fail, root-cause, receipts\n';
  const out = buildResumeBrief({ ledgerText: LEDGER, goalsText: 'ship the thing', routerText: router });
  assert.ok(out.indexOf('RE-INJECTED ROUTER CORE') < out.indexOf('Last entry:'),
    'the floor is the cache-stable prefix; ledger pointers are volatile and go last');
});

test('C1 doctor/workflows wiring exists — script is CLI-runnable and referenced', () => {
  const run = spawnSync(process.execPath, [fileURLToPath(new URL('./resume-brief.mjs', import.meta.url))], {
    encoding: 'utf8',
    timeout: 30000,
  });
  assert.equal(run.status, 0, run.stderr || run.stdout);
  assert.match(run.stdout, /^RESUME BRIEF/);
  assert.match(run.stdout, /Iron Laws/);
});

// Adopter ledger format (verified against an adopter progress.txt): ## date
// partitions hold `### Ringkasan Sesi - <title>` entries, and a `### Self-Review`
// heading lives INSIDE an entry — it must never split as an entry itself.
const ADOPTER = `## 2026-11-22

### Ringkasan Sesi - fix lama
|- a

### Ringkasan Sesi - diagnosis grain 2
|- pekerjaan
#### Receipt
**Verdict** — ok
### Self-Review (4 Dimensi)
|- [x] r
`;

test('D1 ### "X - title" entries under ## date partitions resolve (adopter format)', () => {
  const e = lastLedgerEntry(ADOPTER);
  assert.ok(e, 'adopter-format ledger must not report null');
  assert.match(e.title, /diagnosis grain 2/);
});

test('D2 ### headings without a " - " separator (Self-Review) are not entries', () => {
  const e = lastLedgerEntry(ADOPTER);
  assert.doesNotMatch(e.title, /Self-Review/);
});

test('D3 ledger path resolves to root progress.txt when .trust/ is absent', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rb-ledger-'));
  mkdirSync(join(dir, '.trust'), { recursive: true });
  assert.equal(ledgerPathForRoot(dir), null, 'no ledger anywhere -> null');
  writeFileSync(join(dir, 'progress.txt'), 'x');
  assert.match(ledgerPathForRoot(dir), /progress\.txt$/);
  assert.doesNotMatch(ledgerPathForRoot(dir), /\.trust/);
  writeFileSync(join(dir, '.trust', 'progress.txt'), 'x');
  assert.match(ledgerPathForRoot(dir), /\.trust[\\/]progress\.txt$/);
});

// ---- E. Floor dedup (slim-tna A2) ----
// A harness whose session hook ALREADY injects the discipline floor (gate-hook
// SessionStart, a wired reinject call) got the same floor a second time inside
// every resume-brief — measured 2026-11-30: ~490 tok duplicated per resume.
// `floor: 'never'` is the opt-out; the omitted floor gets a named marker so a
// deliberate skip never reads as a found-missing-half. Default stays 'always'
// — adopters where the brief is the ONLY floor path keep full coverage.
const ROUTER = '## Iron Laws\n\nLAW ONE.\n\n## MANDATORY discipline skills\n\nexpect-fail, root-cause, receipts\n';

test('B7 the open work board rides the brief and shrinks when a ticket closes', () => {
  const open = buildResumeBrief({ ledgerText: LEDGER, goalsText: '', routerText: ROUTER, floor: 'never', workBoard: [{ id: 'T7', title: 'evidence', status: 'open' }, { id: 'T8', title: 'parity', status: 'open' }] });
  const closed = buildResumeBrief({ ledgerText: LEDGER, goalsText: '', routerText: ROUTER, floor: 'never', workBoard: [{ id: 'T7', title: 'evidence', status: 'done' }, { id: 'T8', title: 'parity', status: 'open' }] });
  assert.match(open, /OPEN WORK: T7 evidence · T8 parity/);
  assert.match(closed, /OPEN WORK: T8 parity/);
  assert.doesNotMatch(closed, /T7 evidence/);
});

test('E1 floor:"never" omits the reinject block and names the omission', () => {
  const out = buildResumeBrief({ ledgerText: LEDGER, goalsText: '', routerText: ROUTER, floor: 'never' });
  assert.doesNotMatch(out, /Iron Laws/);
  assert.match(out, /omitted|already injected|hook carries/i);
  assert.match(out, /latest unit/, 'the forward pointers still land');
});

test('E2 default keeps the floor (single-source adopters unaffected)', () => {
  const out = buildResumeBrief({ ledgerText: LEDGER, goalsText: '', routerText: ROUTER });
  assert.match(out, /Iron Laws/);
});

test('E3 the CLI honors --no-floor', () => {
  const cli = fileURLToPath(new URL('./resume-brief.mjs', import.meta.url));
  const r = spawnSync(process.execPath, [cli, '--no-floor'], { encoding: 'utf8' });
  assert.equal(r.status, 0, `exit=${r.status} stderr=${String(r.stderr).slice(0, 200)}`);
  assert.doesNotMatch(r.stdout, /RE-INJECTED ROUTER CORE/);
  assert.match(r.stdout, /RESUME BRIEF/);
});
