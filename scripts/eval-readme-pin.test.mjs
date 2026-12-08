#!/usr/bin/env node
/**
 * Fail-first test for the README-skills-table pin in scripts/eval.mjs.
 * Zero dependencies. Run: node scripts/eval-readme-pin.test.mjs
 *
 * Seam: eval.mjs as a subprocess over the real README, plus one mutation
 * round-trip. The pin was vacuous for weeks — its row regex required
 * single-space pipes while the table uses aligned padding, so it matched
 * zero rows and could never fail (2026-12-06). These checks are the proof
 * the revived pin can fail: a stale row naming an absorbed skill must go
 * RED by name, and a zero-row parse is itself an error, never a pass.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const README = join(ROOT, 'README.md');

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

const runEval = () => {
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'eval.mjs')], { cwd: ROOT, encoding: 'utf8', timeout: 120000 });
  return { status: r.status, out: String(r.stdout ?? '') + String(r.stderr ?? '') };
};

// R1 — the real README passes: every row names a live skill.
const green = runEval();
check('R1 eval is green on the committed README', green.status === 0, `exit=${green.status} :: ${green.out.slice(-200)}`);

// R2 — mutation: re-insert a stale fork-it row; eval must go RED naming it.
const original = readFileSync(README, 'utf8');
const staleRow = '| `fork-it`       | user       | Plan → tracer-bullet tickets with blocking edges                                                 | [docs/skills/fork-it.md](docs/skills/fork-it.md)             |\n';
const anchor = '| `make-it-so`    | user';
if (!original.includes(anchor)) {
  check('R2 mutation anchor row exists in README', false, 'make-it-so row not found');
} else {
  writeFileSync(README, original.replace(anchor, staleRow + anchor));
  try {
    const red = runEval();
    check('R2 stale fork-it row turns eval RED', red.status !== 0, `exit=${red.status}`);
    check('R3 RED output names the unknown skill by name', /unknown skill: fork-it/.test(red.out), red.out.slice(-200));
  } finally {
    writeFileSync(README, original);
  }
  const restored = runEval();
  check('R4 eval returns green after restore', restored.status === 0, `exit=${restored.status}`);
}

// R5 — the zero-row vacuity guard exists in the checker source: a parse that
// yields nothing is reported as an error, never silently skipped.
const src = readFileSync(join(ROOT, 'scripts', 'eval.mjs'), 'utf8');
check('R5 vacuity guard present — zero parsed rows is an error', /vacuous/i.test(src) && /readmeRows\.length/.test(src));

if (failures) { console.log(`${failures} FAILURE(S)`); process.exit(1); }
console.log('ALL PASS');
