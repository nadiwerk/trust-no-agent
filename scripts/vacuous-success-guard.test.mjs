#!/usr/bin/env node
/**
 * Fail-first coverage for the vacuous-success guard: a validator or eval that
 * discovers zero skill subjects must fail instead of printing a clean success.
 * Run: node scripts/vacuous-success-guard.test.mjs
 */
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { zeroCheckError } from './vacuous-success-guard.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

check('Z1 zero subjects is an error', typeof zeroCheckError(0, 'fixture validator') === 'string');
check('Z2 missing/non-numeric subjects are errors', typeof zeroCheckError(Number.NaN, 'fixture validator') === 'string');
check('Z3 one subject is not an error', zeroCheckError(1, 'fixture validator') === null);

function fixtureFor(script) {
  const dir = mkdtempSync(join(tmpdir(), 'tna-vacuous-'));
  mkdirSync(join(dir, 'scripts'), { recursive: true });
  mkdirSync(join(dir, 'skills'), { recursive: true });
  mkdirSync(join(dir, 'docs', 'skills'), { recursive: true });
  writeFileSync(join(dir, 'AGENTS.md'), '');
  writeFileSync(join(dir, 'WORKFLOW.md'), '');
  for (const f of ['vacuous-success-guard.mjs', script]) copyFileSync(join(HERE, f), join(dir, 'scripts', f));
  return dir;
}

for (const script of ['validate.mjs', 'trigger-eval.mjs']) {
  const dir = fixtureFor(script);
  const r = spawnSync(process.execPath, [join(dir, 'scripts', script)], { encoding: 'utf8' });
  const text = `${r.stdout}\n${r.stderr}`;
  check(`Z4 ${script} fails on an empty skills tree`, r.status === 1 && /zero|vacuous/i.test(text), `exit=${r.status} tail=${text.trim().split('\n').pop()}`);
  rmSync(dir, { recursive: true, force: true });
}

if (failures) { console.error(`${failures} failing expectation(s)`); process.exit(1); }
console.log('ALL PASS');
