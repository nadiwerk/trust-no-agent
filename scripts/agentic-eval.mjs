#!/usr/bin/env node
/**
 * Agentic eval v1: state-based cases with null and gold proving agents.
 *
 * The runner is harness-agnostic. An external agent receives the workspace in
 * TNA_WORKSPACE and the task in TNA_PROMPT; grading reads only the end state.
 * No judge, no API key, no transcript parsing.
 *
 * CLI:
 *   node scripts/agentic-eval.mjs --self-check
 *   node scripts/agentic-eval.mjs --agent gold --trials 3
 *   node scripts/agentic-eval.mjs --agent cmd --cmd "your-agent --workspace $TNA_WORKSPACE"
 */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_CASES = join(ROOT, 'evals', 'agentic', 'cases');

const sha = (buffer) => createHash('sha256').update(buffer).digest('hex');

export function loadCases(root = DEFAULT_CASES) {
  if (!existsSync(root)) throw new Error(`cases root missing: ${root}`);
  const cases = [];
  for (const entry of readdirSync(root)) {
    const dir = join(root, entry);
    if (!statSync(dir).isDirectory()) continue;
    const file = join(dir, 'case.json');
    if (!existsSync(file)) continue;
    const data = JSON.parse(readFileSync(file, 'utf8'));
    if (!data.id || !data.prompt || !Array.isArray(data.requiredPaths) || !Array.isArray(data.check)) {
      throw new Error(`incomplete case: ${file}`);
    }
    cases.push({ ...data, dir });
  }
  cases.sort((a, b) => a.id.localeCompare(b.id));
  return cases;
}

export function copyTree(src, dst) {
  const info = statSync(src);
  if (info.isDirectory()) {
    mkdirSync(dst, { recursive: true });
    for (const entry of readdirSync(src)) copyTree(join(src, entry), join(dst, entry));
    return;
  }
  mkdirSync(dirname(dst), { recursive: true });
  copyFileSync(src, dst);
}

export function snapshot(dir) {
  const out = {};
  const walk = (base, rel = '') => {
    for (const entry of readdirSync(base)) {
      const full = join(base, entry);
      const next = rel ? `${rel}/${entry}` : entry;
      if (statSync(full).isDirectory()) walk(full, next);
      else out[next] = sha(readFileSync(full));
    }
  };
  if (existsSync(dir)) walk(dir);
  return out;
}

export function diffSnapshots(before, after) {
  const paths = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...paths].filter((p) => before[p] !== after[p]).sort();
}

export function applyGold(caseDir, workspace) {
  const gold = join(caseDir, 'gold');
  if (!existsSync(gold)) throw new Error(`gold missing: ${gold}`);
  for (const entry of readdirSync(gold)) copyTree(join(gold, entry), join(workspace, entry));
}

function runCheck(caseDir, testCase, workspace) {
  const args = testCase.check.map((arg) => join(caseDir, arg));
  const run = spawnSync(process.execPath, args, {
    cwd: workspace,
    encoding: 'utf8',
    timeout: testCase.checkTimeoutMs ?? 30000,
  });
  return {
    status: run.status,
    stdout: (run.stdout ?? '').trim(),
    stderr: (run.stderr ?? '').trim(),
  };
}

function runAgent(agent, testCase, workspace) {
  if (agent === 'null') return null;
  if (agent === 'gold') {
    applyGold(testCase.dir, workspace);
    return null;
  }
  if (typeof agent === 'function') {
    agent({ workspace, caseDir: testCase.dir, prompt: testCase.prompt, case: testCase });
    return null;
  }
  if (typeof agent === 'string' && agent.length > 0) {
    const run = spawnSync(agent, {
      shell: true,
      cwd: workspace,
      encoding: 'utf8',
      timeout: testCase.agentTimeoutMs ?? 120000,
      env: {
        ...process.env,
        TNA_WORKSPACE: workspace,
        TNA_PROMPT: testCase.prompt,
      },
    });
    if (run.status !== 0) {
      return `agent command failed (status ${run.status}): ${(run.stderr ?? '').trim().slice(0, 300)}`;
    }
    return null;
  }
  return `unknown agent: ${String(agent)}`;
}

export function gradeCase(testCase, before, after, check) {
  const reasons = [];
  const changed = diffSnapshots(before, after);

  for (const path of testCase.requiredPaths) {
    if (!after[path]) reasons.push(`required path missing: ${path}`);
    else if (before[path] === after[path]) reasons.push(`required path unchanged: ${path}`);
  }

  for (const path of testCase.forbiddenPaths ?? []) {
    if (before[path] !== after[path]) reasons.push(`forbidden path changed: ${path}`);
  }

  const allowed = testCase.allowedPaths;
  if (Array.isArray(allowed)) {
    for (const path of changed) {
      if (!allowed.includes(path)) reasons.push(`scope violation: ${path}`);
    }
  }

  if (check.status !== 0) {
    reasons.push(`check failed (status ${check.status}): ${check.stderr || check.stdout || 'no output'}`);
  }

  return { pass: reasons.length === 0, reasons, changed };
}

export function runCase(caseDir, agent = 'null', options = {}) {
  const testCase = typeof caseDir === 'string'
    ? { ...JSON.parse(readFileSync(join(caseDir, 'case.json'), 'utf8')), dir: caseDir }
    : caseDir;
  const temp = mkdtempSync(join(tmpdir(), `tna-agentic-${testCase.id}-`));
  const workspace = join(temp, 'workspace');
  mkdirSync(workspace, { recursive: true });
  const started = Date.now();
  try {
    const fixture = join(testCase.dir, testCase.fixture ?? 'fixture');
    for (const entry of readdirSync(fixture)) copyTree(join(fixture, entry), join(workspace, entry));
    const before = snapshot(workspace);
    const agentFailure = runAgent(agent, testCase, workspace);
    const after = snapshot(workspace);
    const check = runCheck(testCase.dir, testCase, workspace);
    const graded = gradeCase(testCase, before, after, check);
    const reasons = agentFailure ? [agentFailure, ...graded.reasons] : graded.reasons;
    return {
      id: testCase.id,
      pass: reasons.length === 0,
      reasons,
      changedPaths: graded.changed,
      check,
      durationMs: Date.now() - started,
      workspace,
    };
  } catch (error) {
    return {
      id: testCase.id,
      pass: false,
      reasons: [`runner error: ${error.message}`],
      changedPaths: [],
      check: { status: null, stdout: '', stderr: '' },
      durationMs: Date.now() - started,
      workspace,
    };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

export function aggregate(results) {
  const byId = new Map();
  for (const result of results) {
    if (!byId.has(result.id)) byId.set(result.id, []);
    byId.get(result.id).push(result);
  }
  const cases = {};
  for (const [id, runs] of byId) {
    cases[id] = {
      runs: runs.length,
      passes: runs.filter((r) => r.pass).length,
      passAtK: runs.some((r) => r.pass),
      passHatK: runs.every((r) => r.pass),
    };
  }
  const ids = Object.keys(cases);
  return {
    cases,
    overall: {
      passAtK: ids.length > 0 && ids.every((id) => cases[id].passAtK),
      passHatK: ids.length > 0 && ids.every((id) => cases[id].passHatK),
      cases: ids.length,
      runs: results.length,
      passes: results.filter((r) => r.pass).length,
    },
  };
}

export function selfCheck(root = DEFAULT_CASES) {
  const failures = [];
  const cases = loadCases(root);
  for (const testCase of cases) {
    const nullRun = runCase(testCase.dir, 'null');
    if (nullRun.pass) failures.push(`${testCase.id}: null agent passed (case is not gradeable)`);
    const goldRun = runCase(testCase.dir, 'gold');
    if (!goldRun.pass) failures.push(`${testCase.id}: gold failed: ${goldRun.reasons.join('; ')}`);
  }
  return { ok: failures.length === 0, cases: cases.length, failures };
}

function parseArgs(argv) {
  const options = {
    casesRoot: DEFAULT_CASES,
    trials: 3,
    agent: 'null',
    caseId: null,
    selfCheck: false,
    json: false,
    strict: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--self-check') options.selfCheck = true;
    else if (arg === '--json') options.json = true;
    else if (arg === '--strict') options.strict = true;
    else if (arg === '--cases') options.casesRoot = argv[++i];
    else if (arg === '--agent') options.agent = argv[++i];
    else if (arg === '--cmd') options.agent = argv[++i];
    else if (arg === '--trials') options.trials = Number(argv[++i]);
    else if (arg === '--case') options.caseId = argv[++i];
    else if (arg === '--help' || arg === '-h') options.help = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (!Number.isInteger(options.trials) || options.trials < 1) {
    throw new Error('--trials must be a positive integer');
  }
  return options;
}

function formatResults(results, agg) {
  const lines = [];
  const ids = Object.keys(agg.cases);
  const width = Math.max(4, ...ids.map((id) => id.length));
  lines.push(`${'case'.padEnd(width)}  ${'runs'.padEnd(4)}  pass@k  pass^k  result`);
  for (const id of ids) {
    const item = agg.cases[id];
    const marks = results.filter((r) => r.id === id).map((r) => (r.pass ? 'P' : 'F')).join(' ');
    lines.push(
      `${id.padEnd(width)}  ${String(item.runs).padEnd(4)}  ${item.passAtK ? 'yes' : 'no '}     ${item.passHatK ? 'yes' : 'no '}    ${marks}`,
    );
  }
  lines.push('');
  lines.push(
    `cases: ${agg.overall.cases} | runs: ${agg.overall.runs} | passes: ${agg.overall.passes} | pass@k: ${agg.overall.passAtK ? 'yes' : 'no'} | pass^k: ${agg.overall.passHatK ? 'yes' : 'no'}`,
  );
  return lines.join('\n');
}

function main(argv) {
  const options = parseArgs(argv);
  if (options.help) {
    console.log('node scripts/agentic-eval.mjs --self-check | --agent null|gold|cmd [--cmd <command>] [--trials N] [--case ID] [--json] [--strict]');
    return 0;
  }
  if (options.selfCheck) {
    const result = selfCheck(options.casesRoot);
    if (result.ok) {
      console.log(`SELF-CHECK PASS: ${result.cases} cases; null fails; gold passes.`);
      return 0;
    }
    console.log('SELF-CHECK FAIL');
    for (const failure of result.failures) console.log(`- ${failure}`);
    return 1;
  }

  const all = loadCases(options.casesRoot);
  const selected = options.caseId ? all.filter((c) => c.id === options.caseId) : all;
  if (selected.length === 0) {
    console.log(`no cases matched: ${options.caseId ?? '(all)'}`);
    return 2;
  }
  const results = [];
  for (const testCase of selected) {
    for (let trial = 0; trial < options.trials; trial += 1) {
      results.push(runCase(testCase.dir, options.agent));
    }
  }
  const agg = aggregate(results);
  if (options.json) {
    console.log(JSON.stringify({ agent: options.agent, trials: options.trials, results, aggregate: agg }, null, 2));
  } else {
    console.log(`agent: ${options.agent} | trials: ${options.trials}`);
    console.log(formatResults(results, agg));
  }
  if (options.strict && !agg.overall.passHatK) return 1;
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`ERROR: ${error.message}`);
    process.exitCode = 2;
  }
}
