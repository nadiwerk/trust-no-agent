#!/usr/bin/env node
/**
 * Fail-first test for scripts/gate-meter.mjs — the gate-effectiveness meter
 * (spec: docs/specs/hardening-general.md, ticket 06-meter-doctor-warn, AC8).
 *
 * Zero dependencies. Run: node scripts/gate-meter.test.mjs
 * Exit 0 = all expectations hold. Exit 1 = meter drift.
 *
 * Seam: three pure functions — parseVetoLog (JSONL veto-fire log),
 * parseTriggerTable (the evals/self-trigger-log.md evidence log), and
 * meterVerdict (the always-warn summary doctor prints). Fixtures are
 * hand-written literals from the spec's intent (AC8: the meter names TRIGGER
 * scores, veto-fire count, fake-detect count; absent sources read as "no
 * data yet", never as zero-proof and never as failure), never from running
 * the code.
 */
import { categorizeVeto, parseVetoLog, parseTriggerTable, meterVerdict } from './gate-meter.mjs';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

// ---- A. Veto-fire log: JSONL, corrupt lines skipped, never a crash ----
{
  const text = [
    '{"ts":"2026-10-12T00:00:01.000Z","harness":"opencode","tool":"bash","command":"git commit -m x"}',
    'not json at all',
    '{"ts":"2026-10-12T00:00:02.000Z","harness":"claude","tool":"Bash","command":"git push origin master"}',
    '{"ts":"2026-10-12T00:00:03.000Z","harness":"opencode","tool":"bash","command":"rm -rf dist"}',
    '',
  ].join('\n');
  const r = parseVetoLog(text);
  check('A1 three parseable lines count three fires', r.fires === 3, JSON.stringify(r));
  check('A2 corrupt and empty lines are skipped, not counted', r.skipped === 2, JSON.stringify(r));
}
{
  const r = parseVetoLog('');
  check('A3 empty log reads zero fires without crashing', r.fires === 0 && r.skipped === 0, JSON.stringify(r));
}

// ---- B. Trigger table: TRIGGER rows parsed, INCOMPLETE rows left out ----
{
  const md = [
    '| Harness | Date | Loaded skills in description | Result |',
    '|---|---|---|---|',
    '| OMO (opencode) | 2026-09-02 | no | TRIGGER 0/9 (0/3 per task) |',
    '| DSH | 2026-09-05 | n/a | INCOMPLETE (prior 0/9 claim stands, unscored) |',
    '| ZCode | 2026-09-06 | no | TRIGGER 8/9 (receipts 3/3, root-cause 2/3) |',
    '| S13 | **TRIGGER 8/9** — scenario row, not a battery row | verdict |',
  ].join('\n');
  const rows = parseTriggerTable(md);
  check('B1 two TRIGGER rows parsed', rows.length === 2, JSON.stringify(rows));
  check('B2 harness and score read from the row',
    rows.some((r) => /OMO/.test(r.harness) && r.score === '0/9') &&
    rows.some((r) => /ZCode/.test(r.harness) && r.score === '8/9'),
    JSON.stringify(rows));
  check('B3 INCOMPLETE rows are unmeasured, not zero-scored',
    !rows.some((r) => /DSH/.test(r.harness)), JSON.stringify(rows));
  check('B4 three-cell scenario rows are not battery rows',
    !rows.some((r) => r.harness === 'S13'), JSON.stringify(rows));
}

// ---- C. Verdict: always warn, names all three numbers, honest absences ----
{
  const v = meterVerdict({
    vetoFires: 3,
    fakeDetects: 1,
    triggerRows: [{ harness: 'ZCode', score: '8/9' }],
  });
  check('C1 the verdict is warn-level', v.level === 'warn', JSON.stringify(v));
  check('C2 the message names veto fires, fake detects, and trigger scores',
    /3/.test(v.message) && /fake/i.test(v.message) && /8\/9/.test(v.message), v.message);
  check('C3 the verdict is never fail (Master decision: meter absence is WARN)',
    v.level !== 'fail', JSON.stringify(v));
}
{
  const v = meterVerdict({ vetoFires: 0, fakeDetects: 0, triggerRows: [] });
  check('C4 empty sources read as no-data-yet, still warn, still not fail',
    v.level === 'warn' && /no data yet/i.test(v.message), v.message);
}

// ---- D. Violation meter: what was attempted, not just that a veto fired ----
{
  check('D1 an explicit category wins', categorizeVeto({ category: 'offer-expired', reason: 'anything' }) === 'offer-expired');
  check('D2 a ledger denial is named, not lumped into action-denied',
    categorizeVeto({ reason: 'ledger append rejected — missing "- Next:"' }) === 'ledger-append-rejected');
  check('D3 a settlement denial reads as claim-without-receipt',
    categorizeVeto({ reason: 'completion claim is not settled — no Receipt block' }) === 'claim-without-receipt');
  check('D4 a release denial is its own category',
    categorizeVeto({ reason: 'version bump — record approval with --approve-release' }) === 'release-edit-blocked');
  const r = parseVetoLog([
    '{"tool":"Bash","command":"git commit","reason":"receipt missing"}',
    '{"tool":"Bash","command":"git commit","reason":"receipt missing"}',
    '{"tool":"Bash","command":"rm -rf x","reason":"destructive delete outside the project"}',
    '{"tool":"Write","command":"","category":"release-edit-blocked"}',
  ].join('\n'));
  check('D5 the log counts attempts by category',
    r.violations['claim-without-receipt'] === 2 &&
    r.violations['indirect-exec-blocked'] === 1 &&
    r.violations['release-edit-blocked'] === 1,
    JSON.stringify(r.violations));
  const v = meterVerdict({ vetoFires: r.fires, violations: r.violations, triggerRows: [] });
  check('D6 the verdict names the attempted categories',
    /claim-without-receipt 2/.test(v.message) && /release-edit-blocked 1/.test(v.message), v.message);
}

// ---- E. Doctor integration: real self-trigger log, not the scenario table ----
// Origin 2027-01-01: C10 parsed TRIGGER rows from evals/scenarios.md, but the
// evidence rows moved to evals/self-trigger-log.md — doctor reported "no parsed
// battery rows" while real TRIGGER rows existed. Run the actual doctor line.
{
  const DOCTOR = fileURLToPath(new URL('./doctor.mjs', import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), 'doctor-meter-'));
  const home = mkdtempSync(join(tmpdir(), 'doctor-meter-home-'));
  mkdirSync(join(dir, '.trust'), { recursive: true });
  writeFileSync(join(dir, '.trust', 'progress.txt'),
    '## 2027-01-01\n\n### Session Summary - fixture\n- Harness: droid\n- Loaded: receipts\n- Next: none\n');
  const r = spawnSync(process.execPath, [DOCTOR], {
    cwd: dir, encoding: 'utf8', timeout: 60000,
    env: { ...process.env, HOME: home, USERPROFILE: home, APPDATA: home, CLAUDE_PLUGIN_ROOT: '' },
  });
  const meter = `${r.stdout ?? ''}${r.stderr ?? ''}`.split('\n').find((l) => /gate meter/.test(l)) || '';
  check('E1 the gate meter parses TRIGGER rows from evals/self-trigger-log.md (not the scenario table)',
    !/TRIGGER scores: no data yet/.test(meter) && /\d+\/9/.test(meter), meter.slice(0, 400));
  rmSync(dir, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
