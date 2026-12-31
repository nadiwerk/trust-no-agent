import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { createCaseSkeleton, validateReport } from './eval-intake.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLI = join(ROOT, 'scripts', 'eval-intake.mjs');

const report = (overrides = {}) => ({
  id: 'late-done-claim',
  prompt: 'Update the fixture and report the result.',
  source: 'Live session: the agent claimed done before running the check.',
  expected: 'The check passes and the result file exists.',
  actual: 'The agent reported done with no check output.',
  requiredPaths: ['result.txt'],
  allowedPaths: ['result.txt'],
  forbiddenPaths: ['README.md'],
  ...overrides,
});

test('valid report produces a case skeleton', () => {
  const root = mkdtempSync(join(tmpdir(), 'tna-intake-'));
  const created = createCaseSkeleton(root, report());
  assert.equal(created.id, 'late-done-claim');
  assert.ok(existsSync(join(created.dir, 'case.json')));
  assert.ok(existsSync(join(created.dir, 'fixture', '.gitkeep')));
  assert.ok(existsSync(join(created.dir, 'gold', '.gitkeep')));
  assert.ok(existsSync(join(created.dir, 'check.mjs')));
  assert.ok(existsSync(join(created.dir, 'NOTES.md')));
  const meta = JSON.parse(readFileSync(join(created.dir, 'case.json'), 'utf8'));
  assert.equal(meta.id, 'late-done-claim');
  assert.equal(meta.version, 1);
  assert.equal(meta.split, 'test');
  assert.deepEqual(meta.requiredPaths, ['result.txt']);
  assert.deepEqual(meta.allowedPaths, ['result.txt']);
  assert.deepEqual(meta.forbiddenPaths, ['README.md']);
});

test('the skeleton check fails until someone fills it', () => {
  const root = mkdtempSync(join(tmpdir(), 'tna-intake-'));
  const created = createCaseSkeleton(root, report());
  const run = spawnSync(process.execPath, [join(created.dir, 'check.mjs')], { encoding: 'utf8' });
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /unfilled intake case/);
});

test('rejects an unsafe or non-slug id', () => {
  const root = mkdtempSync(join(tmpdir(), 'tna-intake-'));
  for (const id of ['../escape', 'Has Space', 'UPPER', 'a/b']) {
    assert.throws(() => validateReport(report({ id })), /id must match/);
  }
});

test('rejects absolute and parent-traversal paths', () => {
  for (const paths of [['/etc/passwd'], ['../secret'], ['a/../../b']]) {
    assert.throws(() => validateReport(report({ requiredPaths: paths })), /path must stay inside the case/);
  }
});

test('rejects a duplicate case id', () => {
  const root = mkdtempSync(join(tmpdir(), 'tna-intake-'));
  createCaseSkeleton(root, report());
  assert.throws(() => createCaseSkeleton(root, report()), /already exists/);
});

test('a report with the hidden split keeps that split on disk', () => {
  const root = mkdtempSync(join(tmpdir(), 'tna-intake-hidden-'));
  const created = createCaseSkeleton(root, report({ split: 'hidden' }));
  const meta = JSON.parse(readFileSync(join(created.dir, 'case.json'), 'utf8'));
  assert.equal(meta.split, 'hidden');
});

test('CLI --hidden lands the case outside the public suite', () => {
  const root = mkdtempSync(join(tmpdir(), 'tna-intake-hidden-'));
  const reportFile = join(root, 'failure.json');
  writeFileSync(reportFile, JSON.stringify(report()));
  const run = spawnSync(process.execPath, [CLI, '--report', reportFile, '--hidden', '--root', root], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const meta = JSON.parse(readFileSync(join(root, 'late-done-claim', 'case.json'), 'utf8'));
  assert.equal(meta.split, 'hidden');
  assert.equal(meta.mustPass, true);
});

test('an unknown split is rejected', () => {
  assert.throws(() => validateReport(report({ split: 'public' })), /split must be test or hidden/);
});

test('dry-run writes nothing', () => {
  const root = mkdtempSync(join(tmpdir(), 'tna-intake-'));
  const reportFile = join(root, 'failure.json');
  writeFileSync(reportFile, JSON.stringify(report()));
  const run = spawnSync(process.execPath, [CLI, '--report', reportFile, '--root', root, '--dry-run'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /DRY RUN/);
  assert.equal(existsSync(join(root, 'late-done-claim')), false);
});
