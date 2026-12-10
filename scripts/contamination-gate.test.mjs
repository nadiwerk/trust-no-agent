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

// ---- I. baseline ratchet: pinned content suppressed, unpinned content fails ----
{
  const violations = scanContent('line with poteto-mode\nline with pstack\n', 'a.md');
  const baseline = { 'a.md': [violations[0].hash] };
  const { known, fresh } = applyBaseline(violations, baseline);
  check('I1 pinned content suppressed as known', known.length === 1 && known[0].line === 1, JSON.stringify(known));
  check('I2 unpinned content is fresh', fresh.length === 1 && fresh[0].line === 2, JSON.stringify(fresh));
  const legacy = applyBaseline(violations, { 'a.md': [1, 2] });
  check('I3 legacy numeric pins never suppress — the fragile format is dead',
    legacy.fresh.length === 2, JSON.stringify(legacy));
}

// ---- J. content-anchored pins survive line shifts (the release-breakage class) ----
// Measured incident 2026-12-10: the 23-line ## [1.1.0] entry inserted at the
// top of CHANGELOG.md shifted every pinned position +23, so the release commit
// failed its own gate — 10 fresh findings that were the same previously-known
// lines, only moved. A pin that names a line NUMBER breaks on every edit above
// it; a pin that names the line CONTENT cannot. The baseline must anchor on
// what the line says, not where it sits.
{
  const dir = mkdtempSync(join(tmpdir(), 'cg-shift-'));
  const git = (args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
  git(['init', '-q']);
  git(['config', 'user.email', 't@t']);
  git(['config', 'user.name', 't']);
  writeFileSync(join(dir, 'notes.md'), 'header line\nmention of pstack here\ntrailer\n');
  git(['add', '.']);
  git(['commit', '-qm', 'seed']);
  const before = scanTree(dir);
  const contaminated = before.violations.filter((v) => v.file === 'notes.md');
  check('J0 fixture produces exactly one violation at line 2',
    contaminated.length === 1 && contaminated[0].line === 2, JSON.stringify(contaminated));
  // Pin the violation the way --write-baseline does, then shift the file.
  const baseline = {};
  for (const v of contaminated) (baseline[v.file] ??= []).push(v.hash);
  writeFileSync(join(dir, 'notes.md'), 'release entry line 1\nrelease entry line 2\nrelease entry line 3\nheader line\nmention of pstack here\ntrailer\n');
  git(['add', '.']);
  git(['commit', '-qm', 'insert release entry above']);
  const after = scanTree(dir);
  const shifted = after.violations.filter((v) => v.file === 'notes.md');
  check('J1 the same content moved down to line 5',
    shifted.length === 1 && shifted[0].line === 5, JSON.stringify(shifted));
  const { known, fresh } = applyBaseline(shifted, baseline);
  check('J2 content-anchored pin still suppresses after the shift',
    known.length === 1 && fresh.length === 0,
    `known=${JSON.stringify(known)} fresh=${JSON.stringify(fresh)}`);
  // An edited line is a different pin — silence here would hide rephrased
  // contamination behind a stale anchor.
  writeFileSync(join(dir, 'notes.md'), 'header line\nmention of pstack here, rephrased\ntrailer\n');
  git(['add', '.']);
  git(['commit', '-qm', 'rephrase the contaminated line']);
  const rephrased = scanTree(dir).violations.filter((v) => v.file === 'notes.md');
  const again = applyBaseline(rephrased, baseline);
  check('J3 editing the line invalidates its pin — rephrased content is fresh',
    again.fresh.length === 1, `fresh=${JSON.stringify(again.fresh)}`);
}

// ---- K. hash stability: the anchor is the content, not the position ----
{
  const v1 = scanContent('mention of pstack here', 'x.md')[0];
  const v2 = scanContent('a\nmention of pstack here', 'x.md')[0];
  check('K1 same content at different lines carries the same hash',
    v1 && v2 && v1.hash === v2.hash && v1.line !== v2.line,
    JSON.stringify({ v1, v2 }));
  const v3 = scanContent('mention of pstack here!', 'x.md')[0];
  check('K2 different content carries a different hash',
    v1 && v3 && v1.hash !== v3.hash, JSON.stringify({ v1, v3 }));
}

console.log(`\n${failures === 0 ? 'OK — all expectations hold' : `${failures} failure(s)`}`);
process.exit(failures === 0 ? 0 : 1);
