#!/usr/bin/env node
/**
 * Cohen's kappa for grader calibration. Labels are closed-set pairs:
 * one human label and one judge label per case.
 *
 * CLI:
 *   node scripts/eval-kappa.mjs --labels labels.jsonl [--json]
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function cohenKappa(rows, options = {}) {
  if (!Array.isArray(rows) || rows.length < 2) throw new Error('need at least two labelled rows');
  const ids = new Set();
  const seen = new Set();
  for (const row of rows) {
    if (!row || typeof row !== 'object') throw new Error('row must be an object');
    if (typeof row.id !== 'string' || row.id.trim() === '') throw new Error('row id must be a non-empty string');
    if (ids.has(row.id)) throw new Error(`duplicate id: ${row.id}`);
    ids.add(row.id);
    if (typeof row.human !== 'string' || row.human.trim() === '') throw new Error(`row ${row.id}: human label must be non-empty`);
    if (typeof row.judge !== 'string' || row.judge.trim() === '') throw new Error(`row ${row.id}: judge label must be non-empty`);
    seen.add(row.human);
    seen.add(row.judge);
  }

  const classes = options.classes ? [...options.classes] : [...seen].sort();
  if (!classes.length) throw new Error('classes must be non-empty');
  for (const label of seen) {
    if (!classes.includes(label)) throw new Error(`unknown class: ${label}`);
  }

  const matrix = {};
  for (const human of classes) {
    matrix[human] = {};
    for (const judge of classes) matrix[human][judge] = 0;
  }
  for (const row of rows) matrix[row.human][row.judge] += 1;

  const n = rows.length;
  let diagonal = 0;
  for (const label of classes) diagonal += matrix[label][label];
  const observed = diagonal / n;

  let expected = 0;
  for (const label of classes) {
    let human = 0;
    let judge = 0;
    for (const other of classes) {
      human += matrix[label][other];
      judge += matrix[other][label];
    }
    expected += (human / n) * (judge / n);
  }

  const denominator = 1 - expected;
  const kappa = denominator === 0 ? null : (observed - expected) / denominator;
  return {
    n,
    classes,
    observed,
    expected,
    kappa,
    ...(kappa === null ? { note: 'kappa is undefined because expected agreement is 1' } : {}),
    matrix,
  };
}

export function formatKappa(result) {
  const lines = [
    `n: ${result.n}`,
    `classes: ${result.classes.join(', ')}`,
    `observed: ${result.observed}`,
    `expected: ${result.expected}`,
    `kappa: ${result.kappa === null ? 'null' : result.kappa}`,
  ];
  if (result.note) lines.push(`note: ${result.note}`);
  lines.push('matrix:');
  for (const human of result.classes) {
    const cells = result.classes.map((judge) => `${human}/${judge}=${result.matrix[human][judge]}`);
    lines.push(`  ${cells.join('  ')}`);
  }
  return lines.join('\n');
}

function parseArgs(argv) {
  const options = { labels: null, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--labels') options.labels = argv[++i];
    else if (arg === '--json') options.json = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  return options;
}

function readLabels(path) {
  const rows = [];
  const lines = readFileSync(path, 'utf8').split(/\r?\n/);
  for (const [index, line] of lines.entries()) {
    const text = line.trim();
    if (!text) continue;
    let row;
    try {
      row = JSON.parse(text);
    } catch {
      throw new Error(`line ${index + 1}: not valid JSON`);
    }
    rows.push(row);
  }
  return rows;
}

function main(argv) {
  const options = parseArgs(argv);
  if (options.help) {
    console.log('node scripts/eval-kappa.mjs --labels labels.jsonl [--json]');
    return 0;
  }
  if (!options.labels) throw new Error('--labels is required');
  const result = cohenKappa(readLabels(options.labels));
  if (options.json) console.log(JSON.stringify(result, null, 2));
  else console.log(formatKappa(result));
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`ERROR: ${error.message}`);
    process.exitCode = 1;
  }
}
