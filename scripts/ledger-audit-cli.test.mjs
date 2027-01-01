#!/usr/bin/env node
/**
 * Fail-first test for the ledger-audit CLI (H4).
 * Doctor pointed at `node scripts/ledger-audit.mjs` which was a library with no
 * main: exit 0 and zero output. The CLI must actually run the audit, print
 * actionable findings, and return an exit code that reflects them.
 *
 * Run: node scripts/ledger-audit-cli.test.mjs
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runLedgerChecks } from './doctor-ledger-checks.mjs';
import { auditLedger, triageFindings } from './ledger-audit.mjs';

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

const CLI = fileURLToPath(new URL('./ledger-audit.mjs', import.meta.url));
const ROOT = fileURLToPath(new URL('..', import.meta.url));

function fixture(ledgerText) {
  const dir = mkdtempSync(join(tmpdir(), 'tna-ledger-cli-'));
  mkdirSync(join(dir, '.trust'), { recursive: true });
  writeFileSync(join(dir, '.trust', 'progress.txt'), ledgerText);
  return dir;
}

const run = (args, cwd = ROOT) => spawnSync(process.execPath, [CLI, ...args], {
  cwd, encoding: 'utf8', timeout: 20000,
});

const withFinding = fixture([
  '## 2026-12-23 — fix bug',
  '- fixed the parser and tests pass',
  '',
].join('\n'));
const r = run(['--detail', '--root', withFinding, '--today', '2026-12-23']);
check('L1 --detail prints the finding list', r.status === 1 && /next-gap|loaded-gap/.test(r.stdout), `status=${r.status} out=${r.stdout.slice(0, 240)}`);
check('L2 --detail returns nonzero when findings exist', r.status === 1, `status=${r.status}`);

const nf = run(['--detail', '--no-fail', '--root', withFinding, '--today', '2026-12-23']);
check('L3 --no-fail prints findings and exits 0 (advisory doctor detail)',
  nf.status === 0 && /next-gap|loaded-gap/.test(nf.stdout), `status=${nf.status} out=${nf.stdout.slice(0, 240)}`);

const clean = fixture([
  '## 2026-12-23 — routine note',
  '#### Receipt',
  '**Verdict** — note only',
  '- constraints satisfied — no code claimed',
  '- evidence fresh — node scripts/validate.mjs → 0, this turn',
  '- scope held — audit fixture only',
  '- subject verified — fixture ledger',
  '- fail-first proven — n/a fixture',
  '**Evidence** — node scripts/validate.mjs → 0, this turn',
  '**Open** — none',
  '**Next** — none',
  '- Loaded: receipts',
  '- Next: none',
  '',
].join('\n'));
writeFileSync(join(clean, 'AGENTS.md'), '# fixture\n\n```proof-commands\nnode scripts/validate.mjs\n```\n');
const rc = run(['--detail', '--root', clean, '--today', '2026-12-23']);
check('L4 clean ledger exits 0 and reports no findings',
  rc.status === 0 && /0 finding|no findings/i.test(rc.stdout), `status=${rc.status} out=${rc.stdout.slice(0, 240)}`);

const gaps = fixture('### Session Summary - unit\n- Root cause found: selector leaked\n');
const rg = run(['--detail', '--root', gaps, '--today', '2026-12-23']);
check('L5 undated ledger exits 2 and reports the unprovable gap',
  rg.status === 2 && /gap|unprovable/i.test(rg.stdout), `status=${rg.status} out=${rg.stdout.slice(0, 240)}`);

// Doctor's printed detail command must itself work: --detail --no-fail on a
// ledger with findings exits 0 and prints them.
{
  const warns = [];
  await runLedgerChecks({
    cwd: withFinding,
    ROOT,
    repoMode: true,
    pass: () => {},
    warn: (m) => warns.push(m),
    fail: () => {},
  });
  const line = warns.find((m) => /ledger-audit\.mjs/.test(m)) || '';
  check('D1 doctor detail line names the working CLI command',
    /detail: node scripts\/ledger-audit\.mjs --detail --no-fail/.test(line), line);
  check('D1b the doctor command shape exits 0 with findings output',
    nf.status === 0 && nf.stdout.trim().length > 0 && /next-gap|loaded-gap/.test(nf.stdout),
    `status=${nf.status} out=${nf.stdout.slice(0, 160)}`);
}

// T10: a resolved recurrence is grandfathered with its own reason while other
// recurrences and dated findings stay actionable.
{
  const r = triageFindings([
    { date: 'tier', kind: 'recurring-pattern', message: 'the term "overlay" appears in the root_cause of 3 distinct lessons' },
    { date: 'tier', kind: 'recurring-pattern', message: 'the term "widget" appears in the root_cause of 3 distinct lessons' },
    { date: '2026-12-27', kind: 'next-gap', message: 'entry 2026-12-27 carries no "- Next:" line' },
  ], {
    grandfatherThrough: '2026-12-26',
    reason: 'historical entries written before the 2026-12-27 plan',
    resolvedRecurrences: [{ term: 'overlay', reason: 'resolved by permanent guards: W1, L1, F1 + pre-commit meter' }],
  });
  check('T10 a resolved recurrence is grandfathered with its own reason while other recurrences stay actionable',
    r.grandfathered.length === 1
      && r.grandfathered[0].kind === 'recurring-pattern'
      && r.grandfathered[0].reason === 'resolved by permanent guards: W1, L1, F1 + pre-commit meter'
      && r.actionable.some((f) => f.kind === 'recurring-pattern' && /widget/.test(f.message))
      && r.actionable.some((f) => f.kind === 'next-gap'));
}

// P6: framework component nouns are not failure classes. Three distinct
// ledger/audit failures must not cluster on the generic component nouns alone.
{
  const mk = (rc) => `Lesson: root_cause = ${rc} | correction = fix [2027-01-01]`;
  const res = auditLedger({
    ledgerText: '## 2027-01-01\n- Loaded: receipts\n- Verification: node scripts/validate.mjs 1/1, exit 0\n- Next: none\n',
    today: new Date('2027-01-01T00:00:00Z'),
    lessonsText: [
      mk('ledger-audit omitted Next metadata'),
      mk('ledger audit triage accepted date-only policy'),
      mk('ledger-audit tests grew over budget'),
    ].join('\n'),
  });
  check('P6 generic component nouns ledger and audit never form a recurring failure class',
    !res.findings.some((f) => f.kind === 'recurring-pattern'),
    JSON.stringify(res.findings));
}

rmSync(withFinding, { recursive: true, force: true });
rmSync(clean, { recursive: true, force: true });
rmSync(gaps, { recursive: true, force: true });
process.exit(failures ? 1 : 0);
