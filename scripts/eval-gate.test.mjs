import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import {
  appendRecord,
  checkRecords,
  normalizeRecord,
  readRecords,
  routerMandatory,
  validateRecord,
} from './eval-gate.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLI = join(ROOT, 'scripts', 'eval-gate.mjs');
const TODAY = '2026-12-20';

function casesRoot(cases) {
  const root = mkdtempSync(join(tmpdir(), 'tna-gate-cases-'));
  for (const [id, version] of Object.entries(cases)) {
    const dir = join(root, id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'case.json'), JSON.stringify({
      id,
      version,
      split: 'test',
      mustPass: true,
      stepBudget: 5,
      prompt: `do ${id}`,
      requiredPaths: ['out.txt'],
      check: ['check.mjs'],
    }));
    writeFileSync(join(dir, 'check.mjs'), 'process.exit(0);\n');
  }
  return root;
}

const arm = (overrides = {}) => ({
  skill: '/repo/.agents/skills/expect-fail/SKILL.md',
  trials: 3,
  comparison: {
    perCase: {
      alpha: { control: { runs: 3, passes: 1 }, treatment: { runs: 3, passes: 3 } },
    },
    delta: 0.667,
    floor: { delta: 1 },
    verdict: 'below-resolution',
  },
  ...overrides,
});

function record(overrides = {}) {
  return {
    date: TODAY,
    skill: 'expect-fail',
    agent: 'claude -p --bare',
    trials: 3,
    floor: 1,
    verdict: 'no-difference',
    cases: { alpha: { version: 1, control: 3, treatment: 3, runs: 3 } },
    ...overrides,
  };
}

test('normalizeRecord stores the case version it measured', () => {
  const root = casesRoot({ alpha: 4 });
  const normalized = normalizeRecord(arm(), { agent: 'claude -p --bare', date: TODAY, casesRoot: root });
  assert.equal(normalized.skill, 'expect-fail');
  assert.equal(normalized.date, TODAY);
  assert.deepEqual(normalized.cases.alpha, { version: 4, control: 1, treatment: 3, runs: 3 });
  assert.equal(normalized.verdict, 'below-resolution');
});

test('normalizeRecord rejects arms with a different trial count', () => {
  const root = casesRoot({ alpha: 1 });
  const broken = arm();
  broken.comparison.perCase.alpha.treatment.runs = 2;
  broken.comparison.perCase.alpha.treatment.passes = 2;
  assert.throws(
    () => normalizeRecord(broken, { agent: 'x', casesRoot: root }),
    /different number of trials/,
  );
});

test('appendRecord and readRecords round-trip one line per record', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tna-gate-ledger-'));
  const path = join(dir, 'results.jsonl');
  appendRecord(path, record());
  appendRecord(path, record({ skill: 'root-cause' }));
  const lines = readFileSync(path, 'utf8').trim().split('\n');
  assert.equal(lines.length, 2);
  assert.equal(readRecords(path).length, 2);
});

test('a current, covered, loss-free ledger passes', () => {
  const root = casesRoot({ alpha: 1 });
  const result = checkRecords([record()], { casesRoot: root, today: TODAY });
  assert.deepEqual(result.failures, []);
  assert.equal(result.checked, 1);
});

test('a must-pass case with no current evidence fails', () => {
  const root = casesRoot({ alpha: 1, beta: 1 });
  const result = checkRecords([record()], { casesRoot: root, today: TODAY });
  assert.match(result.failures.join('\n'), /must-pass case has no current evidence: beta/);
});

test('a record against an older case version is stale and cannot cover the case', () => {
  const root = casesRoot({ alpha: 2 });
  const result = checkRecords([record()], { casesRoot: root, today: TODAY });
  assert.match(result.stale.join('\n'), /alpha: measured v1, case is v2/);
  assert.match(result.failures.join('\n'), /must-pass case has no current evidence: alpha/);
});

test('a record older than the window is stale, not a pass', () => {
  const root = casesRoot({ alpha: 1 });
  const result = checkRecords([record({ date: '2026-01-01' })], { casesRoot: root, today: TODAY });
  assert.match(result.stale.join('\n'), /older than 90 days/);
  assert.match(result.failures.join('\n'), /must-pass case has no current evidence: alpha/);
});

test('two consecutive clear losses fail the gate', () => {
  const root = casesRoot({ alpha: 1 });
  const loss = record({
    floor: 0.5,
    verdict: 'control-better',
    cases: { alpha: { version: 1, control: 3, treatment: 0, runs: 3 } },
  });
  const result = checkRecords([loss, loss], { casesRoot: root, today: TODAY });
  assert.match(result.failures.join('\n'), /two consecutive clear losses: expect-fail:alpha/);
});

test('one loss followed by a win is not a gate failure', () => {
  const root = casesRoot({ alpha: 1 });
  const loss = record({
    floor: 0.5,
    verdict: 'control-better',
    cases: { alpha: { version: 1, control: 3, treatment: 0, runs: 3 } },
  });
  const result = checkRecords([loss, record()], { casesRoot: root, today: TODAY });
  assert.deepEqual(result.failures, []);
});

test('a verdict that contradicts its counts is rejected', () => {
  const root = casesRoot({ alpha: 1 });
  const lying = record({
    verdict: 'treatment-better',
    cases: { alpha: { version: 1, control: 3, treatment: 1, runs: 3 } },
  });
  const result = checkRecords([lying], { casesRoot: root, today: TODAY });
  assert.match(result.failures.join('\n'), /verdict contradicts/);
});

test('evidence classification separates priced lifts from unmeasured claims', () => {
  const root = casesRoot({ alpha: 1 });
  const lift = (overrides = {}) => record({ verdict: 'treatment-better',
    cases: { alpha: { version: 1, control: 0, treatment: 3, runs: 3 } }, ...overrides });
  const priced = lift({ model: 'm1', cost: { control: { runs: 3, known: 3, tokens: 3000 },
    treatment: { runs: 3, known: 3, tokens: 9000 } } });
  const result = checkRecords([lift(), priced], { casesRoot: root, today: TODAY });
  assert.equal(result.evidence.labeled, 1);
  assert.equal(result.evidence.fullyPriced, 1);
  assert.deepEqual(result.evidence.liftClaims, [
    { skill: 'expect-fail', date: TODAY, labeled: false, priced: false, efficiencyClaim: false, historical: false },
    { skill: 'expect-fail', date: TODAY, labeled: true, priced: true, efficiencyClaim: true, historical: false }]);
});

test('a malformed record is a failure, never a silent skip', () => {
  assert.throws(() => validateRecord({}), /date must be/);
  const root = casesRoot({ alpha: 1 });
  const result = checkRecords([{ nope: true }], { casesRoot: root, today: TODAY });
  assert.match(result.failures.join('\n'), /record 1:/);
});

test('an empty ledger fails instead of claiming coverage', () => {
  const result = checkRecords([], {});
  assert.match(result.failures.join('\n'), /no eval results recorded/);
});

const MODELS = {
  models: [
    { label: 'strong-model', tier: 'strong' },
    { label: 'weak-model', tier: 'weak' },
  ],
};

const cost = (overrides = {}) => ({
  control: { runs: 3, known: 3, tokens: 1200 },
  treatment: { runs: 3, known: 3, tokens: 1800 },
  ...overrides,
});

test('normalizeRecord keeps the model label and the token cost', () => {
  const root = casesRoot({ alpha: 1 });
  const priced = arm();
  priced.comparison.cost = cost();
  const normalized = normalizeRecord(priced, {
    agent: 'claude -p --bare',
    model: 'strong-model',
    date: TODAY,
    casesRoot: root,
  });
  assert.equal(normalized.model, 'strong-model');
  assert.equal(normalized.cost.treatment.tokens, 1800);
  assert.equal(normalized.cost.control.known, 3);
});

test('normalizeRecord takes the served model when the arm names exactly one', () => {
  const root = casesRoot({ alpha: 1 });
  const served = arm();
  served.models = ['model-a'];
  const normalized = normalizeRecord(served, { agent: 'claude -p --bare', casesRoot: root });
  assert.equal(normalized.model, 'model-a');
});

test('a record without a model label warns instead of passing silently', () => {
  const root = casesRoot({ alpha: 1 });
  const result = checkRecords([record()], { casesRoot: root, today: TODAY, models: MODELS });
  assert.deepEqual(result.failures, []);
  assert.match(result.warnings.join('\n'), /model gap/);
});

test('a historical unlabeled lift is quality-only without active model or cost warnings', () => {
  const root = casesRoot({ alpha: 1 });
  const legacy = record({
    historical: true,
    verdict: 'treatment-better',
    floor: 1,
    cases: { alpha: { version: 1, control: 0, treatment: 3, runs: 3 } },
  });
  const result = checkRecords([legacy], { casesRoot: root, today: TODAY, models: MODELS });
  assert.deepEqual(result.failures, []);
  assert.doesNotMatch(result.warnings.join('\n'), /model gap/);
  assert.doesNotMatch(result.warnings.join('\n'), /cost gap/);
  assert.match(result.warnings.join('\n'), /strong-tier gap/);
  assert.equal(result.evidence.historical, 1);
  assert.deepEqual(result.evidence.liftClaims, [
    { skill: 'expect-fail', date: TODAY, labeled: false, priced: false, efficiencyClaim: false, historical: true },
  ]);
});

test('a historical record still covers a must-pass case', () => {
  const root = casesRoot({ alpha: 1, beta: 1 });
  const legacy = record({
    historical: true,
    verdict: 'treatment-better',
    floor: 1,
    cases: { alpha: { version: 1, control: 0, treatment: 3, runs: 3 } },
  });
  const current = record({
    model: 'strong-model',
    cases: { beta: { version: 1, control: 3, treatment: 3, runs: 3 } },
  });
  const result = checkRecords([legacy, current], { casesRoot: root, today: TODAY, models: MODELS });
  assert.deepEqual(result.failures, []);
  assert.equal(result.evidence.historical, 1);
});

test('validateRecord rejects a non-boolean historical marker', () => {
  assert.throws(() => validateRecord(record({ historical: 'yes' })), /historical must be a boolean/);
});

test('validateRecord rejects a historical record with a backfilled model', () => {
  assert.throws(
    () => validateRecord(record({ historical: true, model: 'strong-model' })),
    /historical records must remain unattributed and unpriced/,
  );
});

test('validateRecord rejects a historical record with backfilled cost', () => {
  assert.throws(
    () => validateRecord(record({ historical: true, cost: cost() })),
    /historical records must remain unattributed and unpriced/,
  );
});

test('an attributed historical lift cannot claim efficiency or strong-tier coverage', () => {
  const root = casesRoot({ alpha: 1 });
  const legacy = record({
    historical: true,
    model: 'strong-model',
    verdict: 'treatment-better',
    floor: 1,
    cases: { alpha: { version: 1, control: 0, treatment: 3, runs: 3 } },
    cost: cost(),
  });
  const result = checkRecords([legacy], { casesRoot: root, today: TODAY, models: MODELS });
  assert.match(result.failures.join('\n'), /historical records must remain unattributed and unpriced/);
  assert.match(result.warnings.join('\n'), /strong-tier gap/);
  assert.equal(result.evidence.liftClaims.some((claim) => claim.efficiencyClaim), false);
});

test('CLI --check reports historical evidence separately from active lift warnings', () => {
  const root = casesRoot({ alpha: 1 });
  const dir = mkdtempSync(join(tmpdir(), 'tna-gate-cli-'));
  const path = join(dir, 'results.jsonl');
  const legacy = record({
    historical: true,
    verdict: 'treatment-better',
    floor: 1,
    cases: { alpha: { version: 1, control: 0, treatment: 3, runs: 3 } },
  });
  writeFileSync(path, `${JSON.stringify(legacy)}\n`);
  const result = spawnSync(process.execPath, [CLI, '--check', '--results', path, '--cases', root, '--today', TODAY], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /EVIDENCE: 0 labeled, 0 fully priced, 1 historical record\(s\), 1 historical lift claim\(s\), 0 active lift claim\(s\) without attribution or price/);
  assert.doesNotMatch(result.stdout, /WARN: model gap/);
  assert.doesNotMatch(result.stdout, /WARN: cost gap/);
});

test('a treatment lift without token cost warns', () => {
  const root = casesRoot({ alpha: 1 });
  const lift = record({
    model: 'strong-model',
    verdict: 'treatment-better',
    floor: 1,
    cases: { alpha: { version: 1, control: 0, treatment: 3, runs: 3 } },
  });
  const result = checkRecords([lift], { casesRoot: root, today: TODAY, models: MODELS });
  assert.match(result.warnings.join('\n'), /cost gap: .*expect-fail/);
});

test('partial token coverage is still a cost gap', () => {
  const root = casesRoot({ alpha: 1 });
  const lift = record({
    model: 'strong-model',
    verdict: 'treatment-better',
    floor: 1,
    cases: { alpha: { version: 1, control: 0, treatment: 3, runs: 3 } },
    cost: cost({ treatment: { runs: 3, known: 1, tokens: 600 } }),
  });
  const result = checkRecords([lift], { casesRoot: root, today: TODAY, models: MODELS });
  assert.match(result.warnings.join('\n'), /cost gap: .*expect-fail/);
});

test('a priced lift on a strong model draws no cost or model warning', () => {
  const root = casesRoot({ alpha: 1 });
  const lift = record({
    model: 'strong-model',
    verdict: 'treatment-better',
    floor: 1,
    cases: { alpha: { version: 1, control: 0, treatment: 3, runs: 3 } },
    cost: cost(),
  });
  const result = checkRecords([lift], { casesRoot: root, today: TODAY, models: MODELS });
  assert.deepEqual(result.warnings, []);
});

test('two consecutive saturated records require a retirement decision', () => {
  const root = casesRoot({ alpha: 1 });
  const flat = record({ model: 'strong-model' });
  const result = checkRecords([flat, flat], { casesRoot: root, today: TODAY, models: MODELS });
  assert.match(result.failures.join('\n'), /retirement decision: expect-fail/);
});

test('a retirement decision dated after the pair clears the gate', () => {
  const root = casesRoot({ alpha: 1 });
  const flat = record({ model: 'strong-model' });
  const result = checkRecords([flat, flat], {
    casesRoot: root,
    today: TODAY,
    models: MODELS,
    retirements: [{ date: TODAY, skill: 'expect-fail', decision: 'kept', reason: 'floor is 100% at three trials' }],
  });
  assert.deepEqual(result.failures, []);
});

test('a retirement decision older than the last saturated record does not clear it', () => {
  const root = casesRoot({ alpha: 1 });
  const flat = record({ model: 'strong-model' });
  const result = checkRecords([flat, flat], {
    casesRoot: root,
    today: TODAY,
    models: MODELS,
    retirements: [{ date: '2026-01-01', skill: 'expect-fail', decision: 'kept', reason: 'stale decision' }],
  });
  assert.match(result.failures.join('\n'), /retirement decision: expect-fail/);
});

test('retiring a skill must also leave the router MANDATORY list', () => {
  const root = casesRoot({ alpha: 1 });
  const flat = record({ model: 'strong-model' });
  const routerText = '- **`expect-fail`** — before writing tests.\n';
  const result = checkRecords([flat, flat], {
    casesRoot: root,
    today: TODAY,
    models: MODELS,
    retirements: [{ date: TODAY, skill: 'expect-fail', decision: 'retired', reason: 'two flat records' }],
    routerText,
  });
  assert.match(result.failures.join('\n'), /still lists expect-fail as MANDATORY/);

  const cleaned = checkRecords([flat, flat], {
    casesRoot: root,
    today: TODAY,
    models: MODELS,
    retirements: [{ date: TODAY, skill: 'expect-fail', decision: 'retired', reason: 'two flat records' }],
    routerText: '- **`receipts`** — done claims.\n',
  });
  assert.deepEqual(cleaned.failures, []);
});

test('the gate warns when no record comes from a strong-tier model', () => {
  const root = casesRoot({ alpha: 1 });
  const weak = record({ model: 'weak-model' });
  const result = checkRecords([weak], { casesRoot: root, today: TODAY, models: MODELS });
  assert.match(result.warnings.join('\n'), /strong-tier gap/);
});

test('a record from a model no longer declared current is stale', () => {
  const root = casesRoot({ alpha: 1 });
  const old = record({ model: 'retired-model' });
  const result = checkRecords([old], { casesRoot: root, today: TODAY, models: MODELS });
  assert.match(result.stale.join('\n'), /retired-model is not a current model/);
});

test('an empty router string is an honest absence, a malformed one is an error', () => {
  assert.equal(routerMandatory('').size, 0);
  assert.throws(() => routerMandatory('no bold skill names here'), /carries no MANDATORY skill names/);
});

test('CLI --check exits 0 on a valid ledger and 1 on a failing one', () => {
  const root = casesRoot({ alpha: 1 });
  const dir = mkdtempSync(join(tmpdir(), 'tna-gate-cli-'));
  const path = join(dir, 'results.jsonl');
  writeFileSync(path, `${JSON.stringify(record())}\n`);
  const ok = spawnSync(process.execPath, [CLI, '--check', '--results', path, '--cases', root, '--today', TODAY], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);

  writeFileSync(path, `${JSON.stringify(record({ date: '2026-01-01' }))}\n`);
  const bad = spawnSync(process.execPath, [CLI, '--check', '--results', path, '--cases', root, '--today', TODAY], { encoding: 'utf8' });
  assert.equal(bad.status, 1, bad.stdout + bad.stderr);
  assert.match(bad.stdout, /must-pass case has no current evidence/);
});
