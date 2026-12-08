#!/usr/bin/env node
/**
 * Fail-first test for scripts/contamination-gate.mjs — the gate that makes
 * third-party names and machine-local artifacts structurally unable to ship
 * (rebirth ticket 02; standing goal: no-local-no-third-party-in-shipped-surface).
 *
 * Zero dependencies. Run: node scripts/contamination-gate.test.mjs
 * Exit 0 = all expectations hold. Exit 1 = drift.
 *
 * Seam: the pure scanners scanContent(text, relpath) / scanRefName(ref) plus
 * scanTree(root) reading COMMITTED bytes, and the baseline ratchet. Expected
 * violations are hand-written literals derived from the standing goal's
 * intent, never from running the code.
 */
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

const {
  scanContent,
  scanRefName,
  scanTree,
  applyBaseline,
  WHITELIST,
} = await import('./contamination-gate.mjs').catch(() => ({}));

check('module exists', typeof scanContent === 'function', 'contamination-gate.mjs not importable');
if (typeof scanContent !== 'function') {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}

// ---- A. third-party skill/repo names are violations ----
{
  const dirty = [
    ['routes the prompt to poteto-mode', 'poteto-mode'],
    ["'file-pr'", 'file-pr'],
    ['see pstack docs', 'pstack'],
    ['superpowers does this too', 'superpowers'],
    ['adapted from mattpocock', 'mattpocock'],
    ['addyosmani collection', 'addyosmani'],
    ['REQUIRED_STACK_SKILLS has council', 'council'],
  ];
  for (const [text, needle] of dirty) {
    const v = scanContent(text, 'scripts/some-file.mjs');
    check(`A flags ${needle} in a non-whitelisted path`, v.length > 0, JSON.stringify(v));
  }
}

// ---- B. machine-local artifacts are violations ----
{
  const dirty = [
    'C:\\Users\\Lenovo\\projects\\x',
    '/c/Users/Lenovo/scratch',
    'branch bb/cos-minta-keputusan-thr_abc',
    'Synara checkpoint ref',
    '.zeron/worktrees/x',
  ];
  for (const text of dirty) {
    const v = scanContent(text, 'docs/whatever.md');
    check(`B flags machine-local: ${text.slice(0, 40)}`, v.length > 0, JSON.stringify(v));
  }
}

// ---- C. generic paths and TNA's own skills are NOT violations ----
{
  const clean = [
    'install to ~/.claude/skills or ~/.config/opencode',
    'load expect-fail before writing tests; receipts before done claims',
    'the slice-it proposal waits for approval',
    'use npm install and run node scripts/doctor.mjs',
    'a quoted Windows path (`"C:\\Users\\…"`) as placeholder documentation',
    'paths like C:\\Users\\<you>\\projects are placeholders',
  ];
  for (const text of clean) {
    const v = scanContent(text, 'docs/whatever.md');
    check(`C clean: ${text.slice(0, 44)}`, v.length === 0, JSON.stringify(v));
  }
}

// ---- D. whitelist exempts exactly the whitelisted path, nothing else ----
{
  const text = 'compares with superpowers and pstack';
  check('D1 whitelisted research doc exempt',
    scanContent(text, 'docs/research-external-workflows.md').length === 0);
  check('D2 README exempt (owner exception)',
    scanContent(text, 'README.md').length === 0);
  check('D3 same text in a sibling doc still flagged',
    scanContent(text, 'docs/installation.md').length > 0);
  check('D4 whitelist is a file list, not a pattern: research-external-workflows.md.bak flagged',
    scanContent(text, 'docs/research-external-workflows.md.bak').length > 0);
  check('D5 NOTICE.md exempt — attribution document must name upstream sources by design',
    scanContent(text, 'NOTICE.md').length === 0);
  check('D6 NOTICE-like sibling still flagged — the exemption never widens by name similarity',
    scanContent(text, 'docs/NOTICE.md').length > 0);
}

// ---- E. the gate's own files do not self-incriminate, fixtures included ----
{
  const text = 'poteto-mode pstack superpowers';
  check('E1 gate source self-exempt', scanContent(text, 'scripts/contamination-gate.mjs').length === 0);
  check('E2 gate test self-exempt', scanContent(text, 'scripts/contamination-gate.test.mjs').length === 0);
  check('E3 baseline file exempt', scanContent(text, 'scripts/contamination-baseline.json').length === 0);
}

// ---- F. ref scan catches contaminated branch/tag names ----
{
  check('F1 bb thread branch flagged', scanRefName('refs/heads/bb/cos-minta-keputusan-thr_abc').length > 0);
  check('F2 poteto branch flagged', scanRefName('refs/heads/feat/poteto-mode-integration').length > 0);
  check('F3 clean branch passes', scanRefName('refs/heads/slice/rebirth-02').length === 0);
  check('F4 master passes', scanRefName('refs/heads/master').length === 0);
}

// ---- G. scanTree reads COMMITTED bytes, not the working tree ----
{
  const dir = mkdtempSync(join(tmpdir(), 'cg-fixture-'));
  const git = (args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
  git(['init', '-q']);
  git(['config', 'user.email', 't@t']);
  git(['config', 'user.name', 't']);
  writeFileSync(join(dir, 'dirty.txt'), 'mentions poteto-mode\n');
  git(['add', '.']);
  git(['commit', '-qm', 'seed']);
  // working tree cleaned AFTER commit — committed bytes still dirty
  writeFileSync(join(dir, 'dirty.txt'), 'clean now\n');
  const r = scanTree(dir);
  check('G1 committed bytes scanned despite clean working tree', r.violations.length > 0, JSON.stringify(r.violations));
  check('G2 violation names the file', r.violations.some((v) => v.file === 'dirty.txt'), JSON.stringify(r.violations));
}

// ---- H. scanTree clean fixture passes ----
{
  const dir = mkdtempSync(join(tmpdir(), 'cg-clean-'));
  const git = (args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
  git(['init', '-q']);
  git(['config', 'user.email', 't@t']);
  git(['config', 'user.name', 't']);
  writeFileSync(join(dir, 'fine.txt'), 'load expect-fail first\n');
  git(['add', '.']);
  git(['commit', '-qm', 'seed']);
  const r = scanTree(dir);
  check('H clean fixture has zero violations', r.violations.length === 0, JSON.stringify(r.violations));
}

// ---- I. baseline ratchet: pinned positions suppressed, new positions fail ----
{
  const violations = [
    { file: 'a.md', line: 10, pattern: 'poteto-mode' },
    { file: 'a.md', line: 99, pattern: 'pstack' },
  ];
  const baseline = { 'a.md': [10] };
  const { known, fresh } = applyBaseline(violations, baseline);
  check('I1 pinned position suppressed as known', known.length === 1 && known[0].line === 10, JSON.stringify(known));
  check('I2 unpinned position is fresh', fresh.length === 1 && fresh[0].line === 99, JSON.stringify(fresh));
}

console.log(`\n${failures === 0 ? 'OK — all expectations hold' : `${failures} failure(s)`}`);
process.exit(failures === 0 ? 0 : 1);
