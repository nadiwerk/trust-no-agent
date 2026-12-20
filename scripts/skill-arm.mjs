#!/usr/bin/env node
/**
 * Skill-arm comparison: does a skill text change the pass rate?
 *
 * The control and treatment arms run the same cases and the same agent
 * template. The only difference is whether {skill} expands to the skill file
 * flag. The result is descriptive: a delta smaller than the detection floor is
 * reported as below resolution, never as a lift.
 *
 * CLI:
 *   node scripts/skill-arm.mjs --agent '<cmd with {skill} and $TNA_PROMPT>' --trials 1
 */
import { closeSync, existsSync, mkdirSync, openSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_CASES,
  aggregate,
  formatMetrics,
  detectionFloor,
  loadCases,
  runCase,
} from './agentic-eval.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_SKILL = join(ROOT, '.agents', 'skills', 'expect-fail', 'SKILL.md');

function shellQuote(value) {
  if (/^[A-Za-z0-9_./-]+$/.test(value)) return value;
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

export function buildArmCommand(template, skillPath, enabled) {
  if (!template.includes('{skill}')) {
    throw new Error('agent template must carry the {skill} placeholder');
  }
  const flag = enabled ? `--append-system-prompt-file ${shellQuote(skillPath)}` : '';
  return template.replaceAll('{skill}', flag).replace(/\s+/g, ' ').trim();
}

const counter = n => Number.isSafeInteger(n) && n >= 0;

function captureDroid(result) {
  const lines = result.reply?.split('\n');
  if (!lines?.length || !lines[0].startsWith('{')) return;
  let end;
  try {
    if (JSON.parse(lines[0]).type !== 'system') return;
    end = JSON.parse(lines.at(-1));
  } catch { return; }
  if (end?.type !== 'completion') return;
  result.reply = typeof end.finalText === 'string' ? end.finalText : '';
  const u = end.usage;
  if (result.usage || !u || !counter(u.input_tokens) || !counter(u.output_tokens)) return;
  const { cache_read_input_tokens: cacheRead = 0, cache_creation_input_tokens: cacheWrite = 0 } = u;
  if (!counter(cacheRead) || !counter(cacheWrite)) return;
  const usage = { input: u.input_tokens, output: u.output_tokens, cacheRead, cacheWrite };
  if (counter(u.factory_credits)) usage.factoryCredits = u.factory_credits;
  const models = Object.entries(u.by_model ?? {});
  if (models.length === 1 && models[0][0].trim() && counter(models[0][1]?.model_calls) && models[0][1].model_calls > 0) {
    usage.model = models[0][0];
    usage.modelCalls = models[0][1].model_calls;
  }
  result.usage = usage;
}

function armCost(results) {
  let known = 0;
  let tokens = 0;
  let usd = 0;
  for (const result of results) {
    const input = Number(result.usage?.input);
    const output = Number(result.usage?.output);
    if (!Number.isInteger(input) || input < 0 || !Number.isInteger(output) || output < 0) continue;
    known += 1;
    tokens += input + output + (result.usage.cacheRead ?? 0) + (result.usage.cacheWrite ?? 0);
    if (Number.isFinite(result.usage?.costUsd) && result.usage.costUsd >= 0) usd += result.usage.costUsd;
  }
  const priced = results.length && results.every(({ usage }) => Number.isFinite(usage?.costUsd) && usage.costUsd >= 0);
  const factoryCredits = results.length && results.every(({ usage }) => counter(usage?.factoryCredits))
    ? results.reduce((sum, row) => sum + row.usage.factoryCredits, 0) : null;
  return { runs: results.length, known, tokens, factoryCredits, usd: priced ? Number(usd.toFixed(6)) : null };
}

export function compareArms(controlResults, treatmentResults) {
  const control = aggregate(controlResults);
  const treatment = aggregate(treatmentResults);
  const ids = [...new Set([...Object.keys(control.cases), ...Object.keys(treatment.cases)])].sort();
  const perCase = {};
  for (const id of ids) {
    perCase[id] = {
      control: {
        runs: control.cases[id]?.runs ?? 0,
        passes: control.cases[id]?.passes ?? 0,
      },
      treatment: {
        runs: treatment.cases[id]?.runs ?? 0,
        passes: treatment.cases[id]?.passes ?? 0,
      },
    };
  }
  const controlRate = control.overall.runs > 0 ? control.overall.passes / control.overall.runs : 0;
  const treatmentRate = treatment.overall.runs > 0 ? treatment.overall.passes / treatment.overall.runs : 0;
  const delta = treatmentRate - controlRate;
  const trials = Math.min(control.overall.runs, treatment.overall.runs);
  const floor = detectionFloor(trials);
  const direction = delta > 0 ? 'treatment-better' : delta < 0 ? 'control-better' : 'no-difference';
  const belowResolution = delta !== 0 && Math.abs(delta) < floor.delta;
  const costFor = (results, passes) => {
    const totals = armCost(results);
    const perPass = totals.known > 0 && passes > 0 ? Math.round(totals.tokens / passes) : null;
    const usdPerPass = totals.usd !== null && passes > 0 ? Number((totals.usd / passes).toFixed(6)) : null;
    return { ...totals, perPass, usdPerPass };
  };
  const models = [...new Set(
    [...controlResults, ...treatmentResults]
      .map((result) => result.usage?.model)
      .filter((model) => typeof model === 'string' && model.trim()),
  )];
  return {
    control,
    treatment,
    perCase,
    delta,
    floor,
    direction,
    verdict: belowResolution ? 'below-resolution' : direction,
    models,
    cost: {
      control: costFor(controlResults, control.overall.passes),
      treatment: costFor(treatmentResults, treatment.overall.passes),
    },
  };
}

export function episodeRecord(trial, testCase) {
  // Blind by construction: the episode a rater reads must not carry the grader
  // verdict, the arm, or the cost — anything that hints at the outcome.
  return {
    id: `ep-${randomBytes(6).toString('hex')}`,
    case: testCase.id,
    prompt: testCase.prompt,
    reply: trial.reply ?? '',
    actions: trial.actions ?? [],
    files: trial.files ?? {},
  };
}

export function writeEpisode(dir, record) {
  const path = join(dir, `${record.id}.json`);
  writeFileSync(path, JSON.stringify(record, null, 2));
  return path;
}

function runArm(cases, command, trials, episodes = null) {
  const results = [];
  const manifest = [];
  for (const testCase of cases) {
    for (let trial = 0; trial < trials; trial += 1) {
      const result = {
        ...runCase(testCase.dir, command, episodes ? { captureFiles: true } : {}),
        cluster: testCase.cluster ?? testCase.id,
      };
      captureDroid(result);
      results.push(result);
      if (episodes) {
        const record = episodeRecord(result, testCase);
        writeEpisode(episodes.dir, record);
        manifest.push({ id: record.id, case: testCase.id, arm: episodes.arm, trial });
      }
    }
  }
  return { results, manifest };
}

function formatReport(skill, trials, comparison) {
  const ids = Object.keys(comparison.perCase);
  const width = Math.max(4, ...ids.map((id) => id.length));
  const pct = (value) => `${(value * 100).toFixed(1)}%`;
  const cell = (row) => `${row.passes}/${row.runs}`;
  const lines = [];
  lines.push(`skill: ${skill} | trials: ${trials} | cases: ${ids.length}`);
  lines.push(`${'case'.padEnd(width)}  control  treatment`);
  for (const id of ids) {
    lines.push(
      `${id.padEnd(width)}  ${cell(comparison.perCase[id].control).padEnd(7)}  ${cell(comparison.perCase[id].treatment)}`,
    );
  }
  lines.push('');
  lines.push(
    `control ${comparison.control.overall.passes}/${comparison.control.overall.runs} | treatment ${comparison.treatment.overall.passes}/${comparison.treatment.overall.runs} | delta ${comparison.delta >= 0 ? '+' : ''}${(comparison.delta * 100).toFixed(1)} pts`,
  );
  lines.push(
    `detection floor ${pct(comparison.floor.delta)} at ${trials} trial(s) per arm | verdict: ${comparison.verdict}`,
  );
  const costLine = (label, side) => {
    const coverage = `${side.known}/${side.runs} runs reported`;
    const perPass = side.perPass === null ? 'unknown tokens/pass' : `${side.perPass} tokens/pass`;
    const usd = side.usdPerPass === null ? '' : `, $${side.usdPerPass} per pass`;
    const price = side.usd === null ? 'USD unknown' : `$${side.usd.toFixed(4)}`;
    const credits = side.factoryCredits === null ? '' : `, ${side.factoryCredits} Factory credits`;
    return `${label} ${side.tokens} tokens${credits}, ${price} (${coverage}), ${perPass}${usd}`;
  };
  for (const side of ['control', 'treatment']) lines.push(`${side} ${formatMetrics(comparison[side].overall)}`);
  lines.push(`cost: ${costLine('control', comparison.cost.control)} | ${costLine('treatment', comparison.cost.treatment)}`);
  if (comparison.models.length > 0) lines.push(`models: ${comparison.models.join(', ')}`);
  return lines.join('\n');
}

function parseArgs(argv) {
  const options = {
    casesRoot: DEFAULT_CASES,
    skill: DEFAULT_SKILL,
    agent: null,
    trials: 1,
    caseId: null,
    json: false,
    episodes: null,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--agent') options.agent = argv[++i];
    else if (arg === '--skill') options.skill = resolve(argv[++i]);
    else if (arg === '--trials') options.trials = Number(argv[++i]);
    else if (arg === '--case') options.caseId = argv[++i];
    else if (arg === '--cases') options.casesRoot = argv[++i];
    else if (arg === '--episodes') options.episodes = resolve(argv[++i]);
    else if (arg === '--json') options.json = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (!options.help && !options.agent) throw new Error('--agent is required');
  if (!Number.isInteger(options.trials) || options.trials < 1) {
    throw new Error('--trials must be a positive integer');
  }
  return options;
}

function main(argv) {
  const options = parseArgs(argv);
  if (options.help) {
    console.log('node scripts/skill-arm.mjs --agent "<cmd with {skill}>" [--skill <path>] [--trials N] [--case ID] [--json]');
    return 0;
  }
  if (!existsSync(options.skill)) throw new Error(`skill file missing: ${options.skill}`);
  const all = loadCases(options.casesRoot);
  const selected = options.caseId ? all.filter((testCase) => testCase.id === options.caseId) : all;
  if (selected.length === 0) {
    console.log(`no cases matched: ${options.caseId ?? '(all)'}`);
    return 2;
  }
  const controlCommand = buildArmCommand(options.agent, options.skill, false);
  const treatmentCommand = buildArmCommand(options.agent, options.skill, true);
  const episodes = options.episodes ? { dir: options.episodes } : null;
  if (episodes) mkdirSync(episodes.dir, { recursive: true });
  // Reserve the private key before either arm can spend credits or write episodes.
  const key = episodes && openSync(`${episodes.dir}-manifest.json`, 'wx', 0o600);
  let control, treatment;
  try {
    control = runArm(selected, controlCommand, options.trials, episodes && { ...episodes, arm: 'control' });
    treatment = runArm(selected, treatmentCommand, options.trials, episodes && { ...episodes, arm: 'treatment' });
    if (episodes) writeFileSync(key, JSON.stringify([...control.manifest, ...treatment.manifest], null, 2));
  } finally {
    if (episodes) closeSync(key);
  }
  const comparison = compareArms(control.results, treatment.results);
  if (options.json) {
    console.log(JSON.stringify({
      skill: options.skill,
      trials: options.trials,
      models: comparison.models,
      control: { command: controlCommand, results: control.results, aggregate: comparison.control },
      treatment: { command: treatmentCommand, results: treatment.results, aggregate: comparison.treatment },
      comparison: {
        perCase: comparison.perCase,
        delta: comparison.delta,
        floor: comparison.floor,
        direction: comparison.direction,
        verdict: comparison.verdict,
        cost: comparison.cost,
      },
    }, null, 2));
  } else {
    console.log(formatReport(options.skill, options.trials, comparison));
  }
  return comparison.direction === 'control-better' ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`ERROR: ${error.message}`);
    process.exitCode = 2;
  }
}
