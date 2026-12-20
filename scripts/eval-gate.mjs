#!/usr/bin/env node
/**
 * Eval results ledger and gate.
 *
 * A result is evidence only when it names the case versions it measured. A
 * record against an older version is stale, never a pass. The gate blocks on
 * two consecutive clear losses and on a must-pass case with no current
 * evidence. Live runs stay manual; this script judges the records they leave.
 *
 * CLI:
 *   node scripts/eval-gate.mjs --record arm.json --agent '<label>'
 *   node scripts/eval-gate.mjs --check
 *   node scripts/eval-gate.mjs --check --json
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_CASES, loadCases } from './agentic-eval.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_RESULTS = join(ROOT, 'evals', 'agentic', 'results.jsonl');
export const MAX_AGE_DAYS = 90;
const VERDICTS = new Set(['treatment-better', 'control-better', 'no-difference', 'below-resolution']);

function fail(message) {
  throw new Error(message);
}

function nonEmptyString(value, field) {
  if (typeof value !== 'string' || value.trim() === '') fail(`${field} must be a non-empty string`);
  return value.trim();
}

function passCount(row, field) {
  if (!row || typeof row !== 'object') fail(`${field} must be an object`);
  if (!Number.isInteger(row.runs) || row.runs < 1) fail(`${field}.runs must be a positive integer`);
  if (!Number.isInteger(row.passes) || row.passes < 0 || row.passes > row.runs) fail(`${field}.passes out of range`);
  return row;
}

function caseVersions(casesRoot = DEFAULT_CASES) {
  const byId = new Map();
  if (!existsSync(casesRoot)) return byId;
  for (const testCase of loadCases(casesRoot)) byId.set(testCase.id, testCase);
  return byId;
}

export function skillName(arm) {
  if (typeof arm.skill === 'string' && arm.skill.trim()) {
    const name = basename(dirname(arm.skill));
    if (name) return name;
  }
  return nonEmptyString(arm.skillName, 'skillName');
}

export function normalizeRecord(arm, options = {}) {
  if (!arm || typeof arm !== 'object') fail('arm result must be an object');
  const comparison = arm.comparison;
  if (!comparison || typeof comparison !== 'object') fail('comparison is required');
  if (!comparison.perCase || typeof comparison.perCase !== 'object') fail('comparison.perCase is required');
  const floor = Number(comparison.floor?.delta);
  if (!Number.isFinite(floor) || floor < 0 || floor > 1) fail('comparison.floor.delta must be between 0 and 1');
  const verdict = nonEmptyString(comparison.verdict, 'comparison.verdict');
  if (!VERDICTS.has(verdict)) fail(`unknown verdict: ${verdict}`);
  const trials = Number(arm.trials);
  if (!Number.isInteger(trials) || trials < 1) fail('trials must be a positive integer');
  const date = options.date ?? new Date().toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) fail('date must be YYYY-MM-DD');

  const known = caseVersions(options.casesRoot);
  const cases = {};
  for (const [id, row] of Object.entries(comparison.perCase)) {
    const testCase = known.get(id);
    if (!testCase) fail(`unknown case: ${id}`);
    const control = passCount(row.control, `${id}.control`);
    const treatment = passCount(row.treatment, `${id}.treatment`);
    if (control.runs !== treatment.runs) fail(`${id}: arms ran a different number of trials`);
    cases[id] = {
      version: testCase.version,
      control: control.passes,
      treatment: treatment.passes,
      runs: control.runs,
    };
  }
  if (Object.keys(cases).length === 0) fail('a record must cover at least one case');

  return {
    date,
    skill: options.skill ?? skillName(arm),
    agent: nonEmptyString(options.agent, 'agent'),
    trials,
    floor,
    verdict,
    cases,
  };
}

export function appendRecord(path, record) {
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${JSON.stringify(record)}\n`);
}

export function readRecords(path) {
  const text = readFileSync(path, 'utf8');
  const records = [];
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      records.push(JSON.parse(trimmed));
    } catch {
      fail(`line ${index + 1}: not valid JSON`);
    }
  }
  return records;
}

export function validateRecord(record) {
  if (!record || typeof record !== 'object') fail('record must be an object');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(record.date))) fail('date must be YYYY-MM-DD');
  nonEmptyString(record.skill, 'skill');
  nonEmptyString(record.agent, 'agent');
  const trials = Number(record.trials);
  if (!Number.isInteger(trials) || trials < 1) fail('trials must be a positive integer');
  const floor = Number(record.floor);
  if (!Number.isFinite(floor) || floor < 0 || floor > 1) fail('floor must be between 0 and 1');
  if (!VERDICTS.has(record.verdict)) fail(`unknown verdict: ${record.verdict}`);
  if (!record.cases || typeof record.cases !== 'object' || Object.keys(record.cases).length === 0) {
    fail('cases must be a non-empty object');
  }
  for (const [id, row] of Object.entries(record.cases)) {
    if (!/^[a-z][a-z0-9-]*$/.test(id)) fail(`invalid case id: ${id}`);
    if (!Number.isInteger(row.version) || row.version < 1) fail(`${id}: version must be a positive integer`);
    if (!Number.isInteger(row.runs) || row.runs < 1) fail(`${id}: runs must be a positive integer`);
    for (const arm of ['control', 'treatment']) {
      if (!Number.isInteger(row[arm]) || row[arm] < 0) fail(`${id}.${arm} must be a non-negative integer`);
      if (row[arm] > row.runs) fail(`${id}.${arm} exceeds its run count`);
    }
  }
  return record;
}

function verdictDelta(record) {
  let control = 0;
  let treatment = 0;
  let runs = 0;
  for (const row of Object.values(record.cases)) {
    control += row.control;
    treatment += row.treatment;
    runs += row.runs;
  }
  return (treatment - control) / runs;
}

function verdictContradiction(record) {
  const delta = verdictDelta(record);
  if (record.verdict === 'treatment-better' && delta <= 0) return 'treatment-better with a non-positive delta';
  if (record.verdict === 'control-better' && delta >= 0) return 'control-better with a non-negative delta';
  if (record.verdict === 'no-difference' && delta !== 0) return 'no-difference with a non-zero delta';
  if (record.verdict === 'below-resolution' && !(delta !== 0 && Math.abs(delta) < record.floor)) {
    return 'below-resolution outside the floor';
  }
  return null;
}

function daysBetween(from, to) {
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return Math.round((end - start) / 86_400_000);
}

function isLoss(row, floor) {
  const control = row.control / row.runs;
  const treatment = row.treatment / row.runs;
  return control > treatment && control - treatment >= floor;
}

export function checkRecords(records, options = {}) {
  const today = options.today ?? new Date().toISOString().slice(0, 10);
  const maxAgeDays = Number.isInteger(options.maxAgeDays) ? options.maxAgeDays : MAX_AGE_DAYS;
  const known = caseVersions(options.casesRoot);
  const failures = [];
  const stale = [];

  if (!Array.isArray(records) || records.length === 0) {
    return { failures: ['no eval results recorded'], stale, checked: 0 };
  }

  const valid = [];
  for (const [index, record] of records.entries()) {
    try {
      validateRecord(record);
    } catch (error) {
      failures.push(`record ${index + 1}: ${error.message}`);
      continue;
    }
    const age = daysBetween(record.date, today);
    if (age === null) {
      failures.push(`record ${index + 1}: unreadable date`);
      continue;
    }
    if (age < 0) {
      failures.push(`record ${index + 1}: dated in the future`);
      continue;
    }
    const contradiction = verdictContradiction(record);
    if (contradiction) {
      failures.push(`record ${index + 1}: verdict contradicts its counts (${contradiction})`);
      continue;
    }
    if (age > maxAgeDays) {
      stale.push(`${record.skill} ${record.date}: older than ${maxAgeDays} days`);
      continue;
    }
    const current = {};
    for (const [id, row] of Object.entries(record.cases)) {
      const testCase = known.get(id);
      if (!testCase) {
        stale.push(`${id}: case no longer exists`);
        continue;
      }
      if (testCase.version !== row.version) {
        stale.push(`${id}: measured v${row.version}, case is v${testCase.version}`);
        continue;
      }
      current[id] = row;
    }
    if (Object.keys(current).length > 0) valid.push({ ...record, cases: current });
  }

  for (const testCase of known.values()) {
    if (!testCase.mustPass) continue;
    const covered = valid.some((record) => record.cases[testCase.id]);
    if (!covered) failures.push(`must-pass case has no current evidence: ${testCase.id}`);
  }

  const sequences = new Map();
  for (const record of valid) {
    for (const [id, row] of Object.entries(record.cases)) {
      const key = `${record.skill}:${id}`;
      if (!sequences.has(key)) sequences.set(key, []);
      sequences.get(key).push({ record, row });
    }
  }
  for (const [key, list] of sequences) {
    const lastTwo = list.slice(-2);
    if (lastTwo.length < 2) continue;
    if (lastTwo.every(({ record, row }) => isLoss(row, record.floor))) {
      failures.push(`two consecutive clear losses: ${key}`);
    }
  }

  return { failures, stale, checked: valid.length };
}

function parseArgs(argv) {
  const options = {
    results: DEFAULT_RESULTS,
    casesRoot: DEFAULT_CASES,
    record: null,
    agent: null,
    date: null,
    check: false,
    json: false,
    maxAgeDays: MAX_AGE_DAYS,
    today: null,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--record') options.record = argv[++i];
    else if (arg === '--agent') options.agent = argv[++i];
    else if (arg === '--date') options.date = argv[++i];
    else if (arg === '--results') options.results = argv[++i];
    else if (arg === '--cases') options.casesRoot = argv[++i];
    else if (arg === '--check') options.check = true;
    else if (arg === '--json') options.json = true;
    else if (arg === '--max-age-days') options.maxAgeDays = Number(argv[++i]);
    else if (arg === '--today') options.today = argv[++i];
    else if (arg === '--help' || arg === '-h') options.help = true;
    else fail(`unknown argument: ${arg}`);
  }
  return options;
}

function main(argv) {
  const options = parseArgs(argv);
  if (options.help) {
    console.log('node scripts/eval-gate.mjs --record arm.json --agent <label> | --check [--json]');
    return 0;
  }
  if (options.record) {
    const arm = JSON.parse(readFileSync(options.record, 'utf8'));
    const record = normalizeRecord(arm, {
      agent: options.agent,
      date: options.date ?? undefined,
      casesRoot: options.casesRoot,
    });
    appendRecord(options.results, record);
    console.log(`recorded ${record.skill}: ${Object.keys(record.cases).length} case(s), ${record.trials} trial(s), ${record.verdict}`);
    return 0;
  }
  if (!options.check) fail('one of --record or --check is required');
  if (!existsSync(options.results)) {
    console.log(`FAIL: no results file at ${options.results}`);
    return 1;
  }
  const result = checkRecords(readRecords(options.results), {
    casesRoot: options.casesRoot,
    maxAgeDays: options.maxAgeDays,
    today: options.today ?? undefined,
  });
  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    for (const line of result.stale) console.log(`STALE: ${line}`);
    if (result.failures.length === 0) {
      console.log(`OK: ${result.checked} current record(s), no gate failure`);
    } else {
      for (const line of result.failures) console.log(`FAIL: ${line}`);
    }
  }
  return result.failures.length === 0 ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`ERROR: ${error.message}`);
    process.exitCode = 2;
  }
}
