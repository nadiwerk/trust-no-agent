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

export function labelTemplate(ids) {
  if (!Array.isArray(ids) || ids.length === 0) throw new Error('label sheet needs at least one sample id');
  const seen = new Set();
  const rows = [];
  for (const raw of ids) {
    const id = String(raw).trim();
    if (!id) throw new Error('sample id must be non-empty');
    if (seen.has(id)) throw new Error(`duplicate id: ${id}`);
    seen.add(id);
    rows.push({ id, human: '', judge: '' });
  }
  return rows;
}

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

export function weightedKappa(rows, options = {}) {
  const scheme = options.weights ?? 'linear';
  if (scheme !== 'linear' && scheme !== 'quadratic') {
    throw new Error('weights must be linear or quadratic');
  }
  const base = cohenKappa(rows, { classes: options.classes });
  const k = base.classes.length;
  if (k < 2) throw new Error('weighted kappa needs at least two classes');
  const index = new Map(base.classes.map((label, i) => [label, i]));
  const n = base.n;
  let observedDisagreement = 0;
  let expectedDisagreement = 0;
  for (const human of base.classes) {
    for (const judge of base.classes) {
      const distance = Math.abs(index.get(human) - index.get(judge)) / (k - 1);
      const weight = scheme === 'linear' ? distance : distance * distance;
      observedDisagreement += weight * base.matrix[human][judge];
    }
  }
  const humanMarginal = {};
  const judgeMarginal = {};
  for (const label of base.classes) {
    humanMarginal[label] = 0;
    judgeMarginal[label] = 0;
    for (const other of base.classes) {
      humanMarginal[label] += base.matrix[label][other];
      judgeMarginal[label] += base.matrix[other][label];
    }
  }
  for (const human of base.classes) {
    for (const judge of base.classes) {
      const distance = Math.abs(index.get(human) - index.get(judge)) / (k - 1);
      const weight = scheme === 'linear' ? distance : distance * distance;
      expectedDisagreement += weight * (humanMarginal[human] / n) * (judgeMarginal[judge] / n);
    }
  }
  const observed = 1 - observedDisagreement / n;
  const expected = 1 - expectedDisagreement;
  const kappa = expectedDisagreement === 0 ? null : 1 - (observedDisagreement / n) / expectedDisagreement;
  return {
    ...base,
    weights: scheme,
    observed,
    expected,
    kappa,
    ...(kappa === null ? { note: 'kappa is undefined because expected weighted disagreement is 0' } : {}),
  };
}

export function formatKappa(result) {
  const label = result.weights ? `weighted kappa (${result.weights})` : 'kappa';
  const lines = [
    `n: ${result.n}`,
    `classes: ${result.classes.join(', ')}`,
    `observed: ${result.observed}`,
    `expected: ${result.expected}`,
    `${label}: ${result.kappa === null ? 'null' : result.kappa}`,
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
  const options = { labels: null, template: null, json: false, weighted: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--labels') options.labels = argv[++i];
    else if (arg === '--template') options.template = argv[++i];
    else if (arg === '--json') options.json = true;
    else if (arg === '--weighted') options.weighted = argv[++i];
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
    console.log('node scripts/eval-kappa.mjs --labels labels.jsonl [--weighted linear|quadratic] [--json]');
    console.log('node scripts/eval-kappa.mjs --template sample-ids.txt');
    return 0;
  }
  if (options.template) {
    const ids = readFileSync(options.template, 'utf8').split(/\r?\n/).filter((line) => line.trim() !== '');
    for (const row of labelTemplate(ids)) console.log(JSON.stringify(row));
    return 0;
  }
  if (!options.labels) throw new Error('--labels is required');
  const rows = readLabels(options.labels);
  const result = options.weighted
    ? weightedKappa(rows, { weights: options.weighted })
    : cohenKappa(rows);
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
