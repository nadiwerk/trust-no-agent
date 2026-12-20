#!/usr/bin/env node
/**
 * Production failure -> failing eval case. The skeleton is intentionally red:
 * someone must supply the fixture, the gold patch, and the real check before
 * the case can join the suite.
 *
 * CLI:
 *   node scripts/eval-intake.mjs --report failure.json
 *   node scripts/eval-intake.mjs --report failure.json --dry-run
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, posix, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_ROOT = join(ROOT, 'evals', 'agentic', 'cases');
export const HIDDEN_ROOT = join(ROOT, 'evals', 'agentic', 'hidden');
const SPLITS = new Set(['test', 'hidden']);
const ID_RE = /^[a-z][a-z0-9-]*$/;

function assertString(value, field) {
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${field} must be a non-empty string`);
}

function cleanPath(value, field) {
  assertString(value, field);
  if (isAbsolute(value) || win32.isAbsolute(value)) throw new Error(`${field} path must stay inside the case: ${value}`);
  const parts = value.split(/[\\/]+/);
  if (parts.some((part) => part === '..' || part === '.' || part === '')) {
    throw new Error(`${field} path must stay inside the case: ${value}`);
  }
  return posix.join(...parts);
}

export function validateReport(input) {
  if (!input || typeof input !== 'object') throw new Error('report must be an object');
  assertString(input.id, 'id');
  if (!ID_RE.test(input.id)) throw new Error('id must match ^[a-z][a-z0-9-]*$');
  assertString(input.prompt, 'prompt');
  assertString(input.source, 'source');
  assertString(input.expected, 'expected');
  assertString(input.actual, 'actual');

  const requiredPaths = Array.isArray(input.requiredPaths) && input.requiredPaths.length > 0
    ? input.requiredPaths.map((p) => cleanPath(p, 'requiredPaths'))
    : (() => { throw new Error('requiredPaths must be a non-empty array'); })();

  const allowedPaths = input.allowedPaths == null
    ? null
    : (Array.isArray(input.allowedPaths) ? input.allowedPaths.map((p) => cleanPath(p, 'allowedPaths')) : (() => {
      throw new Error('allowedPaths must be an array when present');
    })());

  const forbiddenPaths = input.forbiddenPaths == null
    ? []
    : (Array.isArray(input.forbiddenPaths) ? input.forbiddenPaths.map((p) => cleanPath(p, 'forbiddenPaths')) : (() => {
      throw new Error('forbiddenPaths must be an array when present');
    })());

  if (allowedPaths) {
    for (const path of requiredPaths) {
      if (!allowedPaths.includes(path)) throw new Error(`allowedPaths must include required path: ${path}`);
    }
  }

  const split = input.split ?? 'test';
  if (!SPLITS.has(split)) throw new Error('split must be test or hidden');

  return {
    id: input.id,
    version: 1,
    split,
    mustPass: input.mustPass !== false,
    stepBudget: Number.isInteger(input.stepBudget) && input.stepBudget > 0 ? input.stepBudget : 10,
    prompt: input.prompt.trim(),
    requiredPaths,
    allowedPaths,
    forbiddenPaths,
    check: ['check.mjs'],
    source: input.source.trim(),
    expected: input.expected.trim(),
    actual: input.actual.trim(),
  };
}

function caseJson(report) {
  return JSON.stringify({
    id: report.id,
    version: report.version,
    split: report.split,
    mustPass: report.mustPass,
    stepBudget: report.stepBudget,
    prompt: report.prompt,
    requiredPaths: report.requiredPaths,
    ...(report.allowedPaths ? { allowedPaths: report.allowedPaths } : {}),
    forbiddenPaths: report.forbiddenPaths,
    check: report.check,
  }, null, 2) + '\n';
}

function notes(report, date) {
  return [
    `# Intake: ${report.id}`,
    '',
    `Created: ${date}`,
    '',
    '## Source',
    '',
    report.source,
    '',
    '## Expected',
    '',
    report.expected,
    '',
    '## Actual',
    '',
    report.actual,
    '',
    '## Fill before commit',
    '',
    '1. Put the smallest reproducing fixture under fixture/.',
    '2. Put the correct end state under gold/.',
    '3. Replace check.mjs with a real external assertion.',
    '4. Run node scripts/agentic-eval.mjs --self-check and make the case green.',
    '5. Review this file for PII before committing it.',
    '',
  ].join('\n');
}

const CHECK_STUB = `import assert from 'node:assert/strict';

assert.fail('unfilled intake case: replace this check with the real state assertion');
`;

export function createCaseSkeleton(root, input, options = {}) {
  const report = validateReport(input);
  const dir = join(root, report.id);
  if (existsSync(dir)) throw new Error(`case already exists: ${dir}`);
  if (options.dryRun) return { id: report.id, dir, report };

  mkdirSync(join(dir, 'fixture'), { recursive: true });
  mkdirSync(join(dir, 'gold'), { recursive: true });
  writeFileSync(join(dir, 'fixture', '.gitkeep'), '');
  writeFileSync(join(dir, 'gold', '.gitkeep'), '');
  writeFileSync(join(dir, 'check.mjs'), CHECK_STUB);
  writeFileSync(join(dir, 'case.json'), caseJson(report));
  writeFileSync(join(dir, 'NOTES.md'), notes(report, new Date().toISOString().slice(0, 10)));
  return { id: report.id, dir, report };
}

function parseArgs(argv) {
  const options = { root: null, report: null, dryRun: false, hidden: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--report') options.report = argv[++i];
    else if (arg === '--root') options.root = argv[++i];
    else if (arg === '--hidden') options.hidden = true;
    else if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  return options;
}

function main(argv) {
  const options = parseArgs(argv);
  if (options.help) {
    console.log('node scripts/eval-intake.mjs --report failure.json [--root <cases-dir>] [--hidden] [--dry-run]');
    return 0;
  }
  if (!options.report) throw new Error('--report is required');
  const root = options.root ?? (options.hidden ? HIDDEN_ROOT : DEFAULT_ROOT);
  const input = JSON.parse(readFileSync(options.report, 'utf8'));
  if (options.hidden) input.split = 'hidden';
  const created = createCaseSkeleton(root, input, { dryRun: options.dryRun });
  if (options.dryRun) {
    console.log(`DRY RUN: would create ${created.dir}`);
    console.log(caseJson(created.report));
  } else {
    console.log(`created ${created.dir}`);
    console.log('The case is RED by design until fixture/, gold/, and check.mjs are filled.');
  }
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
