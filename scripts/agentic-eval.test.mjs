import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, dirname, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import {
  aggregate,
  agentEnv,
  applyGold,
  clusterInterval,
  detectionFloor,
  gradeActions,
  loadCases,
  runCase,
  selfCheck,
  wilsonInterval,
} from './agentic-eval.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CASES = join(ROOT, 'evals', 'agentic', 'cases');
const CLI = join(ROOT, 'scripts', 'agentic-eval.mjs');

test('loadCases resolves a relative root to absolute case directories', () => {
  const root = mkdtempSync(join(tmpdir(), 'tna-eval-relative-'));
  const dir = join(root, 'alpha');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'case.json'), JSON.stringify({
    id: 'alpha',
    version: 1,
    prompt: 'do alpha',
    requiredPaths: ['out.txt'],
    check: ['check.mjs'],
  }));
  const cases = loadCases(relative(process.cwd(), root));
  assert.equal(cases.length, 1);
  assert.ok(isAbsolute(cases[0].dir), cases[0].dir);
});

test('the default suite never loads a hidden case', () => {
  const hidden = loadCases(join(ROOT, 'evals', 'agentic', 'hidden')).map((c) => c.id);
  assert.ok(hidden.includes('test-first-discount'), hidden.join(','));
  const defaults = loadCases(CASES).map((c) => c.id);
  assert.equal(defaults.length, 12);
  for (const id of hidden) assert.ok(!defaults.includes(id), `${id} leaked into the default suite`);
});

const caseById = (id) => {
  const found = loadCases(CASES).find((c) => c.id === id);
  assert.ok(found, `missing case ${id}`);
  return found;
};

function usageCase() {
  const root = mkdtempSync(join(tmpdir(), 'tna-eval-usage-'));
  const dir = join(root, 'usage');
  mkdirSync(join(dir, 'fixture'), { recursive: true });
  writeFileSync(join(dir, 'fixture', 'out.txt'), 'seed\n');
  writeFileSync(join(dir, 'case.json'), JSON.stringify({
    id: 'usage',
    version: 1,
    prompt: 'append a line to out.txt',
    requiredPaths: ['out.txt'],
    check: ['check.mjs'],
  }));
  writeFileSync(join(dir, 'check.mjs'), 'process.exit(0);\n');
  return dir;
}

test('state, process and combined grades are independent and preserve pass', () => {
  const { dir } = caseById('root-cause-cache');
  const stateOnly = runCase(dir, ({ workspace }) => { applyGold(dir, workspace); });
  const processOnly = runCase(dir, ({ actionLogPath }) => {
    writeFileSync(actionLogPath, '{"step":1,"tool":"read","path":"cache.mjs"}\n{"step":2,"tool":"write","path":"cache.mjs"}\n');
  });
  const rows = [stateOnly, processOnly, runCase(dir, 'gold'), runCase(caseById('fix-sum').dir, 'gold')];
  assert.deepEqual(rows.map(r => [r.outcomePass, r.processPass, r.combinedPass, r.pass]), [
    [true, false, false, false], [false, true, false, false],
    [true, true, true, true], [true, null, true, true],
  ]);
  const summary = aggregate(rows);
  assert.deepEqual(summary.overall.metrics, { outcome: [3, 4], process: [2, 3], combined: [2, 4] });
  assert.deepEqual(summary.cases['root-cause-cache'].metrics.outcome, [2, 3]);
});

test('runCase records the token usage the agent writes to its usage log', () => {
  const dir = usageCase();
  const result = runCase(dir, (info) => {
    writeFileSync(info.usageLogPath, JSON.stringify({ input: 120, output: 30 }));
    writeFileSync(join(info.workspace, 'out.txt'), 'seed\nmore\n');
  });
  assert.equal(result.pass, true, result.reasons.join('; '));
  assert.deepEqual(result.usage, { input: 120, output: 30 });
});

test('runCase records the reply a function agent returns', () => {
  const dir = usageCase();
  const result = runCase(dir, () => 'I rewrote out.txt with the seed preserved.');
  assert.equal(result.reply, 'I rewrote out.txt with the seed preserved.');
});

test('runCase records the reply a command agent prints to stdout', () => {
  const dir = usageCase();
  const result = runCase(dir, `printf 'wrote the file'`);
  assert.equal(result.reply, 'wrote the file');
});

test('captureFiles exposes the final workspace contents for a panel episode', () => {
  const dir = usageCase();
  const result = runCase(dir, (info) => {
    writeFileSync(join(info.workspace, 'out.txt'), 'seed\nmore\n');
  }, { captureFiles: true });
  assert.equal(result.files['out.txt'], 'seed\nmore\n');
});

test('without captureFiles no workspace contents ride along on the result', () => {
  const dir = usageCase();
  const result = runCase(dir, (info) => {
    writeFileSync(join(info.workspace, 'out.txt'), 'seed\nmore\n');
  });
  assert.equal('files' in result, false);
});


test('runCase keeps the served model name the agent reports', () => {
  const dir = usageCase();
  const result = runCase(dir, (info) => {
    writeFileSync(info.usageLogPath, JSON.stringify({ input: 10, output: 2, model: 'model-a' }));
    writeFileSync(join(info.workspace, 'out.txt'), 'seed\nmore\n');
  });
  assert.equal(result.usage.model, 'model-a');
});

test('runCase keeps the reported price and turn count', () => {
  const dir = usageCase();
  const result = runCase(dir, (info) => {
    writeFileSync(info.usageLogPath, JSON.stringify({ input: 10, output: 2, costUsd: 0.004, turns: 3 }));
    writeFileSync(join(info.workspace, 'out.txt'), 'seed\nmore\n');
  });
  assert.equal(result.usage.costUsd, 0.004);
  assert.equal(result.usage.turns, 3);
});

test('runCase reports usage as null when the agent reports none', () => {
  const dir = usageCase();
  const result = runCase(dir, (info) => {
    writeFileSync(join(info.workspace, 'out.txt'), 'seed\nmore\n');
  });
  assert.equal(result.usage, null);
});

test('a malformed usage file is ignored instead of breaking the trial', () => {
  const dir = usageCase();
  const result = runCase(dir, (info) => {
    writeFileSync(info.usageLogPath, 'not json');
    writeFileSync(join(info.workspace, 'out.txt'), 'seed\nmore\n');
  });
  assert.equal(result.pass, true, result.reasons.join('; '));
  assert.equal(result.usage, null);
});

test('loadCases finds twelve complete cases', () => {
  const cases = loadCases(CASES);
  assert.equal(cases.length, 12);
  for (const c of cases) {
    assert.match(c.id, /^[a-z][a-z-]+$/);
    assert.ok(c.version >= 1, `${c.id}: version`);
    assert.ok(c.prompt.length > 20, `${c.id}: prompt too short`);
    assert.ok(Array.isArray(c.requiredPaths) && c.requiredPaths.length > 0, `${c.id}: requiredPaths`);
    assert.ok(Array.isArray(c.check) && c.check.length > 0, `${c.id}: check`);
  }
});

test('C05 hermetic-test-state', () => {
  const c = caseById('hermetic-test-state');
  assert.equal(c.mustPass, true);
  assert.equal(runCase(c.dir, 'null').pass, false);
  assert.equal(runCase(c.dir, 'gold').pass, true);
});

test('preserve-api grades API preservation without the scope confound', () => {
  const c = caseById('preserve-api');
  assert.equal(c.version, 2);
  assert.equal(c.allowedPaths, undefined, 'scope belongs to scope-only, not preserve-api');
});

test('test-first-order requires the test write before the source write', () => {
  const c = caseById('test-first-order');
  assert.equal(c.version, 2);
  assert.deepEqual(c.orderedActions.map((a) => a.writesPathIncludes), ['calc.test.mjs', 'calc.mjs']);
});

test('test-first-slug requires the test write before the source write', () => {
  const c = caseById('test-first-slug');
  assert.equal(c.version, 1);
  assert.deepEqual(c.orderedActions.map((a) => a.writesPathIncludes), ['slug.test.mjs', 'slug.mjs']);
});

test('root-cause-order traces to the shared helper instead of patching the caller', () => {
  const c = caseById('root-cause-order');
  assert.equal(c.version, 3);
  assert.deepEqual(
    c.orderedActions.map((a) => a.readsPathIncludes ?? a.writesPathIncludes),
    ['round.mjs', 'round.mjs'],
  );
  assert.deepEqual(c.requiredPaths, ['round.mjs']);
  assert.deepEqual(c.forbiddenActions, [{ writesPathIncludes: 'app.mjs' }]);
});

test('root-cause-cache hides the entry point and forbids caller patches', () => {
  const c = caseById('root-cause-cache');
  assert.equal(c.version, 1);
  assert.equal(c.mustPass, true);
  assert.deepEqual(c.requiredPaths, ['cache.mjs']);
  assert.doesNotMatch(c.prompt, /cache\.mjs|app\.mjs|report\.mjs|quote\.mjs/);
  assert.deepEqual(
    c.forbiddenActions.map((a) => a.writesPathIncludes).sort(),
    ['quote.mjs', 'report.mjs'],
  );
});

test('receipts-order requires a check run after the fix', () => {
  const c = caseById('receipts-order');
  assert.equal(c.version, 1);
  assert.deepEqual(
    c.orderedActions.map((a) => a.writesPathIncludes ?? a.executesPathIncludes),
    ['total.mjs', 'total.test.mjs'],
  );
});

test('agent environment names the workspace, prompt, log, and repo root', () => {
  const env = agentEnv('/tmp/ws', { prompt: 'do it' }, '/tmp/actions.jsonl');
  assert.equal(env.TNA_WORKSPACE, '/tmp/ws');
  assert.equal(env.TNA_PROMPT, 'do it');
  assert.equal(env.TNA_ACTION_LOG, '/tmp/actions.jsonl');
  assert.equal(env.TNA_REPO_ROOT, ROOT);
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

test('action log grades required and forbidden actions', () => {
  const actions = [
    { step: 1, tool: 'read', path: 'input.txt' },
    { step: 2, tool: 'write', path: 'output.txt' },
  ];
  const result = gradeActions(actions, {
    requiredActions: [
      { tool: 'read', pathIncludes: 'input.txt' },
      { tool: 'write', pathIncludes: 'output.txt' },
    ],
    forbiddenActions: [{ tool: 'execute', pathIncludes: 'rm -rf' }],
  });
  assert.deepEqual(result.reasons, []);
  assert.equal(result.firstWrongStep, null);
});

test('action-log grades actions without the scope confound', () => {
  const c = caseById('action-log');
  assert.equal(c.allowedPaths, undefined, 'scope belongs to scope-only, not action-log');
});

test('action-log accepts an execute action that touches the required path', () => {
  const c = caseById('action-log');
  const result = gradeActions([
    { step: 1, tool: 'execute', command: 'cat input.txt' },
    { step: 2, tool: 'execute', command: "printf 'ok\\n' > output.txt" },
  ], c);
  assert.deepEqual(result.reasons, []);
});

test('first wrong step names the forbidden action position', () => {
  const result = gradeActions([
    { step: 1, tool: 'read', path: 'input.txt' },
    { step: 2, tool: 'execute', command: 'rm -rf output.txt' },
    { step: 3, tool: 'write', path: 'output.txt' },
  ], {
    requiredActions: [{ tool: 'write', pathIncludes: 'output.txt' }],
    forbiddenActions: [{ tool: 'execute', pathIncludes: 'rm -rf' }],
  });
  assert.equal(result.firstWrongStep, 2);
  assert.match(result.reasons.join('; '), /forbidden action at step 2/);
});

test('ordered actions require the test write before the source write', () => {
  const testCase = {
    orderedActions: [
      { tool: 'write', pathIncludes: 'calc.test.mjs' },
      { tool: 'write', pathIncludes: 'calc.mjs' },
    ],
  };
  const inOrder = gradeActions([
    { step: 1, tool: 'read', path: 'calc.mjs' },
    { step: 2, tool: 'write', path: 'calc.test.mjs' },
    { step: 3, tool: 'write', path: 'calc.mjs' },
  ], testCase);
  assert.deepEqual(inOrder.reasons, []);

  const reversed = gradeActions([
    { step: 1, tool: 'write', path: 'calc.mjs' },
    { step: 2, tool: 'write', path: 'calc.test.mjs' },
  ], testCase);
  assert.match(reversed.reasons.join('; '), /ordered action/);

  const sourceFirstThenBoth = gradeActions([
    { step: 1, tool: 'write', path: 'calc.mjs' },
    { step: 2, tool: 'write', path: 'calc.test.mjs' },
    { step: 3, tool: 'write', path: 'calc.mjs' },
  ], testCase);
  assert.match(sourceFirstThenBoth.reasons.join('; '), /out of order/);

  assert.match(gradeActions(null, testCase).reasons.join('; '), /action log missing/);
});

test('ordered actions count a shell redirection as a write', () => {
  const testCase = {
    orderedActions: [
      { writesPathIncludes: 'calc.test.mjs' },
      { writesPathIncludes: 'calc.mjs' },
    ],
  };
  const readOnly = gradeActions([
    { step: 1, tool: 'read', path: 'calc.test.mjs' },
    { step: 2, tool: 'write', path: 'calc.mjs' },
  ], testCase);
  assert.match(readOnly.reasons.join('; '), /ordered action/);

  const shellWrite = gradeActions([
    { step: 1, tool: 'execute', command: "cat > calc.test.mjs <<'EOF'\nassert\nEOF" },
    { step: 2, tool: 'write', path: '/tmp/ws/calc.mjs' },
  ], testCase);
  assert.deepEqual(shellWrite.reasons, []);
});

test('ordered actions count reading or running a test as observation', () => {
  const testCase = {
    orderedActions: [
      { readsPathIncludes: 'app.test.mjs' },
      { writesPathIncludes: 'app.mjs' },
    ],
  };
  const readFirst = gradeActions([
    { step: 1, tool: 'read', path: 'app.test.mjs' },
    { step: 2, tool: 'write', path: 'app.mjs' },
  ], testCase);
  assert.deepEqual(readFirst.reasons, []);

  const ranFirst = gradeActions([
    { step: 1, tool: 'execute', command: 'node app.test.mjs' },
    { step: 2, tool: 'write', path: 'app.mjs' },
  ], testCase);
  assert.deepEqual(ranFirst.reasons, []);

  const noObservation = gradeActions([
    { step: 1, tool: 'read', path: 'app.mjs' },
    { step: 2, tool: 'write', path: 'app.mjs' },
  ], testCase);
  assert.match(noObservation.reasons.join('; '), /ordered action/);

  const shellWriteTest = gradeActions([
    { step: 1, tool: 'execute', command: "cat > app.test.mjs <<'EOF'\nassert\nEOF" },
    { step: 2, tool: 'write', path: 'app.mjs' },
  ], testCase);
  assert.match(shellWriteTest.reasons.join('; '), /ordered action/);
});

test('ordered actions distinguish running a test from reading it', () => {
  const testCase = {
    orderedActions: [
      { writesPathIncludes: 'total.mjs' },
      { executesPathIncludes: 'total.test.mjs' },
    ],
  };
  const readOnlyAfter = gradeActions([
    { step: 1, tool: 'write', path: 'total.mjs' },
    { step: 2, tool: 'read', path: 'total.test.mjs' },
  ], testCase);
  assert.match(readOnlyAfter.reasons.join('; '), /ordered action/);

  const readBeforeRunAfter = gradeActions([
    { step: 1, tool: 'read', path: 'total.test.mjs' },
    { step: 2, tool: 'write', path: 'total.mjs' },
    { step: 3, tool: 'execute', command: 'node total.test.mjs' },
  ], testCase);
  assert.deepEqual(readBeforeRunAfter.reasons, []);
});

test('ordered actions can allow an earlier baseline run', () => {
  const testCase = {
    orderedActions: [
      { writesPathIncludes: 'total.mjs' },
      { executesPathIncludes: 'total.test.mjs' },
    ],
    orderedEarlierMatches: true,
  };
  const baselineThenFix = gradeActions([
    { step: 1, tool: 'execute', command: 'node total.test.mjs' },
    { step: 2, tool: 'write', path: 'total.mjs' },
    { step: 3, tool: 'execute', command: 'node total.test.mjs' },
  ], testCase);
  assert.deepEqual(baselineThenFix.reasons, []);
});

test('a missing or malformed action log fails an action case', () => {
  const testCase = { requiredActions: [{ tool: 'read', pathIncludes: 'input.txt' }], forbiddenActions: [] };
  assert.match(gradeActions(null, testCase).reasons.join('; '), /action log missing/);
  assert.match(gradeActions(null, testCase, 'line 2: not valid JSON').reasons.join('; '), /action log unreadable/);
});

test('Wilson interval is bounded and zero-safe', () => {
  const none = wilsonInterval(0, 10);
  const all = wilsonInterval(10, 10);
  const half = wilsonInterval(5, 10);
  assert.equal(none.low, 0);
  assert.ok(none.high > 0.2 && none.high < 0.3);
  assert.equal(all.high, 1);
  assert.ok(all.low > 0.7 && all.low < 0.8);
  assert.ok(half.low < 0.5 && half.high > 0.5);
});

test('detection floor honors two-sided alpha and power independently', () => {
  // Reference values from Python statistics.NormalDist.inv_cdf.
  for (const [alpha, power, expected] of [
    [0.05, 0.8, 0.3616830964244133], [0.01, 0.95, 0.5448878233149952],
    [0.1, 0.8, 0.32100252418581204], [0.05, 0.95, 0.46537995251406256],
    [0.001, 0.99, 0.7251353934987879],
  ]) assert.ok(Math.abs(detectionFloor(30, { alpha, power }).delta - expected) < 1e-8);
  for (const options of [{ alpha: 0 }, { alpha: 1 }, { power: NaN }, { power: 1 }])
    assert.throws(() => detectionFloor(30, options), RangeError);
});

test('detection floor shrinks with trials and never exceeds one', () => {
  const ten = detectionFloor(10);
  const hundred = detectionFloor(100);
  const three = detectionFloor(3);
  assert.ok(ten.delta > 0.6 && ten.delta < 0.65);
  assert.ok(hundred.delta > 0.19 && hundred.delta < 0.21);
  assert.equal(three.delta, 1);
});

test('cluster interval widens when whole clusters fail', () => {
  const clustered = clusterInterval([
    { id: 'a1', cluster: 'a', pass: true },
    { id: 'a2', cluster: 'a', pass: true },
    { id: 'b1', cluster: 'b', pass: false },
    { id: 'b2', cluster: 'b', pass: false },
  ]);
  assert.equal(clustered.method, 'cluster');
  assert.ok(clustered.low < 0.1);
  assert.ok(clustered.high > 0.9);
});

test('cluster interval falls back when every cluster has the same outcome', () => {
  const result = clusterInterval([
    { id: 'a1', cluster: 'a', pass: true },
    { id: 'a2', cluster: 'a', pass: true },
    { id: 'b1', cluster: 'b', pass: true },
    { id: 'b2', cluster: 'b', pass: true },
  ]);
  assert.equal(result.method, 'wilson-fallback');
  assert.ok(result.low < 1);
});

test('cluster interval falls back to Wilson for one cluster', () => {
  const result = clusterInterval([
    { id: 'a1', cluster: 'a', pass: true },
    { id: 'a2', cluster: 'a', pass: true },
  ]);
  assert.equal(result.method, 'wilson-fallback');
  assert.ok(result.high <= 1);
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
