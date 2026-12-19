import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cohenKappa, formatKappa, weightedKappa } from './eval-kappa.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLI = join(ROOT, 'scripts', 'eval-kappa.mjs');

const rows = (pairs) => pairs.map(([human, judge], i) => ({ id: `c${i + 1}`, human, judge }));

test('perfect agreement gives kappa 1', () => {
  const result = cohenKappa(rows([['A', 'A'], ['B', 'B'], ['A', 'A'], ['B', 'B']]));
  assert.equal(result.kappa, 1);
  assert.equal(result.observed, 1);
});

test('balanced chance agreement gives kappa 0', () => {
  const result = cohenKappa(rows([['A', 'A'], ['A', 'B'], ['B', 'A'], ['B', 'B']]));
  assert.equal(result.observed, 0.5);
  assert.equal(result.expected, 0.5);
  assert.equal(result.kappa, 0);
});

test('known disagreement gives the expected positive kappa', () => {
  const result = cohenKappa(rows([
    ['A', 'A'], ['A', 'A'], ['A', 'B'],
    ['B', 'B'], ['B', 'B'], ['C', 'C'],
  ]));
  assert.ok(Math.abs(result.observed - 5 / 6) < 1e-12);
  assert.ok(Math.abs(result.expected - 13 / 36) < 1e-12);
  assert.ok(Math.abs(result.kappa - 17 / 23) < 1e-12);
});

test('linear weighted kappa accounts for ordinal distance', () => {
  const result = weightedKappa(rows([
    ['A', 'A'], ['A', 'B'], ['B', 'B'],
    ['B', 'C'], ['C', 'C'], ['C', 'C'],
  ]), { classes: ['A', 'B', 'C'], weights: 'linear' });
  assert.ok(Math.abs(result.kappa - 0.625) < 1e-12);
});

test('quadratic weighted kappa penalizes distant disagreement more', () => {
  const result = weightedKappa(rows([
    ['A', 'A'], ['A', 'B'], ['B', 'B'],
    ['B', 'C'], ['C', 'C'], ['C', 'C'],
  ]), { classes: ['A', 'B', 'C'], weights: 'quadratic' });
  assert.ok(Math.abs(result.kappa - 0.75) < 1e-12);
});

test('weighted kappa rejects an unknown weight scheme', () => {
  assert.throws(() => weightedKappa(rows([['A', 'A'], ['B', 'B']]), { weights: 'cubic' }), /weights/);
});

test('undefined kappa is reported as null, never guessed', () => {
  const result = cohenKappa(rows([['A', 'A'], ['A', 'A']]));
  assert.equal(result.kappa, null);
  assert.match(result.note, /undefined/);
});

test('rejects duplicate ids, empty labels, and unknown classes', () => {
  assert.throws(() => cohenKappa([{ id: 'x', human: 'A', judge: 'A' }, { id: 'x', human: 'B', judge: 'B' }]), /duplicate id/);
  assert.throws(() => cohenKappa([{ id: 'x', human: '', judge: 'A' }, { id: 'y', human: 'B', judge: 'B' }]), /non-empty/);
  assert.throws(() => cohenKappa(rows([['A', 'A'], ['B', 'B']]), { classes: ['A', 'C'] }), /unknown class/);
});

test('formatKappa prints agreement and the matrix', () => {
  const text = formatKappa(cohenKappa(rows([['A', 'A'], ['A', 'B'], ['B', 'A'], ['B', 'B']])));
  assert.match(text, /kappa: 0/);
  assert.match(text, /observed: 0.5/);
  assert.match(text, /A\/A/);
});

test('CLI reads JSONL and exits zero', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tna-kappa-'));
  const file = join(dir, 'labels.jsonl');
  writeFileSync(file, rows([['A', 'A'], ['B', 'B']]).map((r) => JSON.stringify(r)).join('\n') + '\n');
  const run = spawnSync(process.execPath, [CLI, '--labels', file, '--json'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const parsed = JSON.parse(run.stdout);
  assert.equal(parsed.kappa, 1);
});
