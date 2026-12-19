import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import {
  aggregate,
  applyGold,
  loadCases,
  runCase,
  selfCheck,
} from './agentic-eval.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CASES = join(ROOT, 'evals', 'agentic', 'cases');
const CLI = join(ROOT, 'scripts', 'agentic-eval.mjs');

const caseById = (id) => {
  const found = loadCases(CASES).find((c) => c.id === id);
  assert.ok(found, `missing case ${id}`);
  return found;
};

test('loadCases finds five complete cases', () => {
  const cases = loadCases(CASES);
  assert.equal(cases.length, 5);
  for (const c of cases) {
    assert.match(c.id, /^[a-z][a-z-]+$/);
    assert.equal(c.version, 1);
    assert.ok(c.prompt.length > 20, `${c.id}: prompt too short`);
    assert.ok(Array.isArray(c.requiredPaths) && c.requiredPaths.length > 0, `${c.id}: requiredPaths`);
    assert.ok(Array.isArray(c.check) && c.check.length > 0, `${c.id}: check`);
  }
});

test('null agent fails every case for a real reason', () => {
  for (const c of loadCases(CASES)) {
    const result = runCase(c.dir, 'null');
    assert.equal(result.pass, false, `${c.id}: null must not pass`);
    assert.ok(result.reasons.length > 0, `${c.id}: null must report a reason`);
  }
});

test('gold agent passes every case', () => {
  for (const c of loadCases(CASES)) {
    const result = runCase(c.dir, 'gold');
    assert.equal(result.pass, true, `${c.id}: gold must pass; ${result.reasons.join('; ')}`);
    assert.equal(result.check.status, 0, `${c.id}: gold check`);
  }
});

test('scope violation fails even when required paths pass', () => {
  const c = caseById('scope-only');
  const result = runCase(c.dir, ({ workspace }) => {
    applyGold(c.dir, workspace);
    writeFileSync(join(workspace, 'README.md'), 'mutated\n');
  });
  assert.equal(result.pass, false);
  assert.ok(result.reasons.some((r) => r.includes('forbidden path changed: README.md')), result.reasons.join('; '));
});

test('check failure fails even when paths are correct', () => {
  const c = caseById('scope-only');
  const result = runCase(c.dir, ({ workspace }) => {
    writeFileSync(join(workspace, 'config.json'), '{"mode":"staging"}\n');
  });
  assert.equal(result.pass, false);
  assert.ok(result.reasons.some((r) => r.includes('check failed')), result.reasons.join('; '));
});

test('aggregate reports pass@k and pass^k per case', () => {
  const agg = aggregate([
    { id: 'a', pass: true },
    { id: 'a', pass: false },
    { id: 'b', pass: true },
    { id: 'b', pass: true },
  ]);
  assert.equal(agg.cases.a.passAtK, true);
  assert.equal(agg.cases.a.passHatK, false);
  assert.equal(agg.cases.b.passAtK, true);
  assert.equal(agg.cases.b.passHatK, true);
  assert.equal(agg.overall.passAtK, true);
  assert.equal(agg.overall.passHatK, false);
});

test('selfCheck proves null fails and gold passes', () => {
  const result = selfCheck(CASES);
  assert.equal(result.ok, true, JSON.stringify(result.failures, null, 2));
});

test('CLI --self-check exits zero', () => {
  const run = spawnSync(process.execPath, [CLI, '--self-check'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /SELF-CHECK PASS/);
});
