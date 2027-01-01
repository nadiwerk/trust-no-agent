#!/usr/bin/env node
/**
 * Fail-first test for the enforcement cost ratchet (audit-gabungan item 10).
 *
 * The ratchet blocks surface growth by default, and a re-pin is only accepted
 * with a recorded reason + offset plan (plus owner sign-off when growing), so
 * a ceiling can never be loosened silently. Shrinkage is allowed and recorded.
 *
 * Zero dependencies. Run: node scripts/enforcement-surface.test.mjs
 */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const SOURCE = join(HERE, 'enforcement-surface.mjs');

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

function fixture({ fileLines = 10, baseline = { scripts: 1, lines: 11, updated: '2026-01-01' } } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'tna-surface-'));
  mkdirSync(join(dir, 'scripts'), { recursive: true });
  mkdirSync(join(dir, 'bin'), { recursive: true });
  copyFileSync(SOURCE, join(dir, 'bin', 'enforcement-surface.mjs'));
  writeFileSync(join(dir, 'scripts', 'a.mjs'), 'x\n'.repeat(fileLines));
  if (baseline !== null) writeFileSync(join(dir, '.surface-baseline.json'), JSON.stringify(baseline, null, 2) + '\n');
  return { dir, cli: join(dir, 'bin', 'enforcement-surface.mjs') };
}

const run = (cli, args = []) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });

// ---- A. Baseline check: within ceiling passes, growth fails with the cure named ----
{
  const { dir, cli } = fixture();
  const same = run(cli);
  check('A1 a surface at the pinned ceiling passes', same.status === 0 && /PASS/.test(same.stdout), same.stdout + same.stderr);

  writeFileSync(join(dir, 'scripts', 'b.mjs'), 'y\n');
  const grown = run(cli);
  check('A2 growth without an offset fails the ratchet',
    grown.status !== 0 && /offset|grew|grow/i.test(grown.stdout + grown.stderr), grown.stdout + grown.stderr);
  rmSync(dir, { recursive: true, force: true });
}

// ---- B. Growth re-pin requires reason + offset + owner sign-off ----
{
  const { dir, cli } = fixture();
  writeFileSync(join(dir, 'scripts', 'b.mjs'), 'y\n');

  const noReason = run(cli, ['--update-baseline', '--offset', 'remove one duplicate validator']);
  check('B1 a re-pin without a reason is rejected',
    noReason.status !== 0 && /reason/i.test(noReason.stdout + noReason.stderr), noReason.stdout + noReason.stderr);

  const noOffset = run(cli, ['--update-baseline', '--reason', 'new guard', '--signoff', 'owner']);
  check('B2 a growth re-pin without an offset plan is rejected',
    noOffset.status !== 0 && /offset/i.test(noOffset.stdout + noOffset.stderr), noOffset.stdout + noOffset.stderr);

  const noSignoff = run(cli, ['--update-baseline', '--reason', 'new guard', '--offset', 'remove duplicate validator']);
  check('B3 a growth re-pin without owner sign-off is rejected',
    noSignoff.status !== 0 && /sign-?off|owner/i.test(noSignoff.stdout + noSignoff.stderr), noSignoff.stdout + noSignoff.stderr);
  rmSync(dir, { recursive: true, force: true });
}

// ---- C. A justified growth re-pin is recorded and holds ----
{
  const { dir, cli } = fixture();
  writeFileSync(join(dir, 'scripts', 'b.mjs'), 'y\n');
  const pinned = run(cli, [
    '--update-baseline', '--reason', 'new receipt contract merges three parsers',
    '--offset', 'delete duplicate parser in adapter', '--signoff', 'owner', '--date', '2026-12-27',
  ]);
  check('C1 a growth re-pin with reason, offset and sign-off succeeds',
    pinned.status === 0 && /pinned/i.test(pinned.stdout), pinned.stdout + pinned.stderr);
  const baseline = JSON.parse(readFileSync(join(dir, '.surface-baseline.json'), 'utf8'));
  check('C2 the baseline records the counts, reason, offset, sign-off and history',
    baseline.scripts === 2 && baseline.lines === 13
    && baseline.reason === 'new receipt contract merges three parsers'
    && baseline.offset === 'delete duplicate parser in adapter'
    && baseline.signoff === 'owner'
    && baseline.updated === '2026-12-27'
    && Array.isArray(baseline.history) && baseline.history.length === 1
    && baseline.history[0].reason === baseline.reason,
    JSON.stringify(baseline));
  const after = run(cli);
  check('C3 the ratchet passes against the justified new ceiling', after.status === 0 && /PASS/.test(after.stdout), after.stdout);
  rmSync(dir, { recursive: true, force: true });
}

// ---- D. Shrinkage is welcome and recorded; a silent re-pin is still refused ----
{
  const { dir, cli } = fixture({
    baseline: { scripts: 2, lines: 13, updated: '2026-12-27', reason: 'prior', offset: 'prior', signoff: 'owner' },
  });
  const silent = run(cli, ['--update-baseline']);
  check('D1 even a shrink re-pin without a reason is rejected',
    silent.status !== 0 && /reason/i.test(silent.stdout + silent.stderr), silent.stdout + silent.stderr);

  const shrink = run(cli, ['--update-baseline', '--reason', 'removed the duplicate parser', '--date', '2026-12-28']);
  check('D2 a shrink re-pin succeeds with a reason',
    shrink.status === 0 && /pinned|improved|shrank/i.test(shrink.stdout), shrink.stdout + shrink.stderr);
  const baseline = JSON.parse(readFileSync(join(dir, '.surface-baseline.json'), 'utf8'));
  check('D3 the shrink is recorded in the baseline history',
    baseline.scripts === 1 && baseline.lines === 11
    && baseline.updated === '2026-12-28'
    && Array.isArray(baseline.history) && baseline.history.length === 1
    && baseline.history[0].reason === 'removed the duplicate parser'
    && baseline.history[0].from.lines === 13 && baseline.history[0].to.lines === 11,
    JSON.stringify(baseline));
  const after = run(cli);
  check('D4 the ratchet passes at the tighter ceiling', after.status === 0 && /PASS/.test(after.stdout), after.stdout);
  rmSync(dir, { recursive: true, force: true });
}

// ---- E. Missing baseline still fails closed ----
{
  const { dir, cli } = fixture({ baseline: null });
  const missing = run(cli);
  check('E1 a missing baseline fails the ratchet', missing.status !== 0 && /baseline/i.test(missing.stdout + missing.stderr), missing.stdout);
  check('E2 the missing-baseline failure offers no silent pass', !existsSync(join(dir, '.surface-baseline.json')));
  rmSync(dir, { recursive: true, force: true });
}

// ---- F. The repo pre-commit hook runs the meter before a commit lands ----
// Structural fix for the 2027-01-01 lesson: the meter existed and CI ran it,
// but pre-commit did not, so a local commit could grow the surface and fail
// only at push time. The hook is the local door; pin its wiring.
{
  const preCommit = readFileSync(join(ROOT, 'scripts', 'hooks', 'pre-commit'), 'utf8');
  check('F1 pre-commit runs enforcement-surface.mjs before a commit lands',
    /enforcement-surface\.mjs/.test(preCommit), 'scripts/hooks/pre-commit does not call enforcement-surface.mjs');
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
