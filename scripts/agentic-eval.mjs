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
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_CASES = join(ROOT, 'evals', 'agentic', 'cases');

const sha = (buffer) => createHash('sha256').update(buffer).digest('hex');

export function loadCases(root = DEFAULT_CASES) {
  root = resolve(root);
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

export function applyGold(caseDir, workspace, actionLogPath = null) {
  const gold = join(caseDir, 'gold');
  if (!existsSync(gold)) throw new Error(`gold missing: ${gold}`);
  for (const entry of readdirSync(gold)) copyTree(join(gold, entry), join(workspace, entry));
  const goldActions = join(caseDir, 'gold-actions.jsonl');
  if (actionLogPath && existsSync(goldActions)) copyFileSync(goldActions, actionLogPath);
}

export function readActionLog(path) {
  if (!path || !existsSync(path)) return { actions: null, error: null };
  const actions = [];
  const lines = readFileSync(path, 'utf8').split(/\r?\n/);
  for (const [index, line] of lines.entries()) {
    const text = line.trim();
    if (!text) continue;
    try {
      const action = JSON.parse(text);
      if (!action || typeof action !== 'object') throw new Error('not an object');
      actions.push(action);
    } catch {
      return { actions, error: `line ${index + 1}: not valid JSON` };
    }
  }
  return { actions, error: null };
}

function shellWriteTargets(command) {
  const targets = [];
  const tokens = String(command ?? '').split(/\s+/);
  for (let i = 0; i < tokens.length; i += 1) {
    if (tokens[i] === 'tee') {
      let j = i + 1;
      while (tokens[j]?.startsWith('-')) j += 1;
      if (tokens[j]) targets.push(tokens[j]);
    }
    const arrow = tokens[i].lastIndexOf('>');
    if (arrow === -1) continue;
    let target = tokens[i].slice(arrow + 1).replace(/^>+/, '');
    if (!target) target = tokens[++i] ?? '';
    if (target) targets.push(target);
  }
  return targets;
}

function actionWritesPath(action, needle) {
  if (action.tool === 'write') return String(action.path ?? '').includes(needle);
  if (action.tool === 'execute') {
    return shellWriteTargets(String(action.command ?? '')).some((path) => path.includes(needle));
  }
  return false;
}

function actionExecutesPath(action, needle) {
  if (action.tool !== 'execute') return false;
  const command = String(action.command ?? '');
  if (!command.includes(needle)) return false;
  return !shellWriteTargets(command).some((path) => path.includes(needle));
}

function actionReadsPath(action, needle) {
  if (action.tool === 'read') return String(action.path ?? '').includes(needle);
  return actionExecutesPath(action, needle);
}

function actionMatches(action, matcher) {
  if (matcher.tool && action.tool !== matcher.tool) return false;
  if (matcher.writesPathIncludes && !actionWritesPath(action, matcher.writesPathIncludes)) return false;
  if (matcher.readsPathIncludes && !actionReadsPath(action, matcher.readsPathIncludes)) return false;
  if (matcher.executesPathIncludes && !actionExecutesPath(action, matcher.executesPathIncludes)) return false;
  const haystack = JSON.stringify(action);
  for (const field of ['pathIncludes', 'commandIncludes', 'textIncludes']) {
    if (matcher[field] && !haystack.includes(matcher[field])) return false;
  }
  return true;
}

function actionLabel(matcher) {
  const parts = [matcher.tool ?? 'action'];
  for (const field of ['pathIncludes', 'writesPathIncludes', 'readsPathIncludes', 'executesPathIncludes', 'commandIncludes', 'textIncludes']) {
    if (matcher[field]) parts.push(`${field}=${matcher[field]}`);
  }
  return parts.join(' ');
}

export function gradeActions(actions, testCase, logError = null) {
  const required = testCase.requiredActions ?? [];
  const forbidden = testCase.forbiddenActions ?? [];
  const ordered = testCase.orderedActions ?? [];
  if (required.length === 0 && forbidden.length === 0 && ordered.length === 0) {
    return { reasons: [], firstWrongStep: null };
  }
  if (logError) return { reasons: [`action log unreadable: ${logError}`], firstWrongStep: null };
  if (actions === null) return { reasons: ['action log missing'], firstWrongStep: null };

  const reasons = [];
  for (const matcher of required) {
    if (!actions.some((action) => actionMatches(action, matcher))) {
      reasons.push(`required action missing: ${actionLabel(matcher)}`);
    }
  }

  let firstWrongStep = null;
  const allowEarlier = testCase.orderedEarlierMatches === true;
  let cursor = 0;
  for (const [index, action] of actions.entries()) {
    if (cursor >= ordered.length) break;
    if (actionMatches(action, ordered[cursor])) {
      cursor += 1;
      continue;
    }
    const later = allowEarlier
      ? -1
      : ordered.findIndex((matcher, at) => at > cursor && actionMatches(action, matcher));
    if (later !== -1) {
      firstWrongStep = Number.isInteger(action.step) ? action.step : index + 1;
      reasons.push(`ordered action out of order at step ${firstWrongStep}: expected ${actionLabel(ordered[cursor])}`);
      break;
    }
  }
  if (cursor < ordered.length && firstWrongStep === null) {
    reasons.push(`ordered action missing or out of order: ${actionLabel(ordered[cursor])}`);
  }

  for (const [index, action] of actions.entries()) {
    for (const matcher of forbidden) {
      if (actionMatches(action, matcher)) {
        const step = Number.isInteger(action.step) ? action.step : index + 1;
        if (firstWrongStep === null) firstWrongStep = step;
        reasons.push(`forbidden action at step ${step}: ${action.tool ?? 'unknown'}`);
        break;
      }
    }
  }
  return { reasons, firstWrongStep };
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

export function agentEnv(workspace, testCase, actionLogPath, usageLogPath = '') {
  return {
    ...process.env,
    TNA_WORKSPACE: workspace,
    TNA_PROMPT: testCase.prompt,
    TNA_ACTION_LOG: actionLogPath,
    TNA_USAGE_LOG: usageLogPath,
    TNA_REPO_ROOT: ROOT,
  };
}

function readUsage(path) {
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    const input = Number(parsed?.input);
    const output = Number(parsed?.output);
    if (!Number.isInteger(input) || input < 0) return null;
    if (!Number.isInteger(output) || output < 0) return null;
    const model = typeof parsed?.model === 'string' && parsed.model.trim() ? parsed.model.trim() : null;
    const usage = { input, output };
    if (Number.isFinite(parsed?.costUsd) && parsed.costUsd >= 0) usage.costUsd = parsed.costUsd;
    if (Number.isInteger(parsed?.turns) && parsed.turns >= 0) usage.turns = parsed.turns;
    if (model) usage.model = model;
    return usage;
  } catch {
    return null;
  }
}

function runAgent(agent, testCase, workspace, actionLogPath, usageLogPath) {
  if (agent === 'null') return null;
  if (agent === 'gold') {
    applyGold(testCase.dir, workspace, actionLogPath);
    return null;
  }
  if (typeof agent === 'function') {
    agent({
      workspace,
      caseDir: testCase.dir,
      prompt: testCase.prompt,
      case: testCase,
      actionLogPath,
      usageLogPath,
    });
    return null;
  }
  if (typeof agent === 'string' && agent.length > 0) {
    const run = spawnSync(agent, {
      shell: true,
      cwd: workspace,
      encoding: 'utf8',
      // Must stay above the wrapper's own 240s limit: when the outer spawn wins
      // the race, a slow trial is recorded as a failed trial instead of timing out
      // inside the agent where the retry policy can see it.
      timeout: testCase.agentTimeoutMs ?? 300000,
      env: agentEnv(workspace, testCase, actionLogPath, usageLogPath),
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
  const actionLogPath = join(temp, 'actions.jsonl');
  const usageLogPath = join(temp, 'usage.json');
  mkdirSync(workspace, { recursive: true });
  const started = Date.now();
  try {
    const fixture = join(testCase.dir, testCase.fixture ?? 'fixture');
    for (const entry of readdirSync(fixture)) copyTree(join(fixture, entry), join(workspace, entry));
    const before = snapshot(workspace);
    const agentFailure = runAgent(agent, testCase, workspace, actionLogPath, usageLogPath);
    const after = snapshot(workspace);
    const check = runCheck(testCase.dir, testCase, workspace);
    const graded = gradeCase(testCase, before, after, check);
    const actionLog = readActionLog(actionLogPath);
    const actionGrade = gradeActions(actionLog.actions, testCase, actionLog.error);
    const reasons = [
      ...(agentFailure ? [agentFailure] : []),
      ...graded.reasons,
      ...actionGrade.reasons,
    ];
    return {
      id: testCase.id,
      pass: reasons.length === 0,
      reasons,
      changedPaths: graded.changed,
      actions: actionLog.actions,
      actionLogError: actionLog.error,
      firstWrongStep: actionGrade.firstWrongStep,
      check,
      usage: readUsage(usageLogPath),
      durationMs: Date.now() - started,
    };
  } catch (error) {
    return {
      id: testCase.id,
      pass: false,
      reasons: [`runner error: ${error.message}`],
      changedPaths: [],
      actions: null,
      actionLogError: null,
      firstWrongStep: null,
      check: { status: null, stdout: '', stderr: '' },
      usage: null,
      durationMs: Date.now() - started,
    };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

export function wilsonInterval(successes, trials, z = 1.96) {
  if (!Number.isInteger(trials) || trials <= 0) return { low: 0, high: 1 };
  const p = successes / trials;
  const denominator = 1 + (z * z) / trials;
  const centre = (p + (z * z) / (2 * trials)) / denominator;
  const margin = (z * Math.sqrt((p * (1 - p)) / trials + (z * z) / (4 * trials * trials))) / denominator;
  return { low: Math.max(0, centre - margin), high: Math.min(1, centre + margin) };
}

export function detectionFloor(trials, options = {}) {
  const alpha = options.alpha ?? 0.05;
  const power = options.power ?? 0.8;
  const baseline = options.baseline ?? 0.5;
  const zAlpha = 1.959963984540054;
  const zPower = 0.8416212335729143;
  const delta = (zAlpha + zPower) * Math.sqrt((2 * baseline * (1 - baseline)) / trials);
  return {
    trials,
    baseline,
    alpha,
    power,
    delta: Math.min(1, delta),
  };
}

export function clusterInterval(results, z = 1.96) {
  const clusters = new Map();
  for (const result of results) {
    const key = result.cluster ?? result.id;
    if (!clusters.has(key)) clusters.set(key, []);
    clusters.get(key).push(result.pass ? 1 : 0);
  }
  const trials = results.length;
  if (trials === 0) return { low: 0, high: 1, method: 'cluster' };
  if (clusters.size < 2) {
    const passes = results.filter((result) => result.pass).length;
    return { ...wilsonInterval(passes, trials, z), method: 'wilson-fallback' };
  }
  const p = results.filter((result) => result.pass).length / trials;
  let variance = 0;
  for (const outcomes of clusters.values()) {
    const influence = outcomes.reduce((sum, outcome) => sum + (outcome - p), 0);
    variance += influence * influence;
  }
  variance /= trials * trials;
  if (variance === 0) {
    const passes = results.filter((result) => result.pass).length;
    return { ...wilsonInterval(passes, trials, z), method: 'wilson-fallback' };
  }
  const margin = z * Math.sqrt(variance);
  return { low: Math.max(0, p - margin), high: Math.min(1, p + margin), method: 'cluster' };
}

export function aggregate(results) {
  const byId = new Map();
  for (const result of results) {
    if (!byId.has(result.id)) byId.set(result.id, []);
    byId.get(result.id).push(result);
  }
  const cases = {};
  for (const [id, runs] of byId) {
    const passes = runs.filter((r) => r.pass).length;
    const totalDurationMs = runs.reduce((sum, r) => sum + (r.durationMs ?? 0), 0);
    cases[id] = {
      runs: runs.length,
      passes,
      passAtK: runs.some((r) => r.pass),
      passHatK: runs.every((r) => r.pass),
      interval: wilsonInterval(passes, runs.length),
      detectionFloor: detectionFloor(runs.length),
      totalDurationMs,
      avgDurationMs: totalDurationMs / runs.length,
      costPerPassMs: passes > 0 ? totalDurationMs / passes : null,
    };
  }
  const ids = Object.keys(cases);
  const passes = results.filter((r) => r.pass).length;
  const totalDurationMs = results.reduce((sum, r) => sum + (r.durationMs ?? 0), 0);
  return {
    cases,
    overall: {
      passAtK: ids.length > 0 && ids.every((id) => cases[id].passAtK),
      passHatK: ids.length > 0 && ids.every((id) => cases[id].passHatK),
      cases: ids.length,
      runs: results.length,
      passes,
      interval: wilsonInterval(passes, results.length),
      clusterInterval: clusterInterval(results),
      detectionFloor: detectionFloor(results.length),
      totalDurationMs,
      avgDurationMs: results.length > 0 ? totalDurationMs / results.length : 0,
      costPerPassMs: passes > 0 ? totalDurationMs / passes : null,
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
  const pct = (value) => `${(value * 100).toFixed(1)}%`;
  lines.push(
    `cases: ${agg.overall.cases} | runs: ${agg.overall.runs} | passes: ${agg.overall.passes} | pass@k: ${agg.overall.passAtK ? 'yes' : 'no'} | pass^k: ${agg.overall.passHatK ? 'yes' : 'no'}`,
  );
  const clustered = agg.overall.clusterInterval.method === 'cluster'
    ? ` | clustered: ${pct(agg.overall.clusterInterval.low)}..${pct(agg.overall.clusterInterval.high)}`
    : '';
  lines.push(
    `95% interval: ${pct(agg.overall.interval.low)}..${pct(agg.overall.interval.high)}${clustered} | detection floor: ${pct(agg.overall.detectionFloor.delta)} | avg ${Math.round(agg.overall.avgDurationMs)}ms/run | per pass ${agg.overall.costPerPassMs === null ? 'n/a' : `${Math.round(agg.overall.costPerPassMs)}ms`}`,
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
      results.push({ ...runCase(testCase.dir, options.agent), cluster: testCase.cluster ?? testCase.id });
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
