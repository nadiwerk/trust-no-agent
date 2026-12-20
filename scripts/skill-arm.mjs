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
import { existsSync } from 'node:fs';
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

function armCost(results) {
  let known = 0;
  let tokens = 0;
  let usd = 0;
  for (const result of results) {
    const input = Number(result.usage?.input);
    const output = Number(result.usage?.output);
    if (!Number.isInteger(input) || input < 0 || !Number.isInteger(output) || output < 0) continue;
    known += 1;
    tokens += input + output;
    if (Number.isFinite(result.usage?.costUsd) && result.usage.costUsd >= 0) usd += result.usage.costUsd;
  }
  return { runs: results.length, known, tokens, usd: Number(usd.toFixed(6)) };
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
    const usdPerPass = totals.known > 0 && passes > 0 ? Number((totals.usd / passes).toFixed(6)) : null;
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

function runArm(cases, command, trials) {
  const results = [];
  for (const testCase of cases) {
    for (let trial = 0; trial < trials; trial += 1) {
      results.push({
        ...runCase(testCase.dir, command),
        cluster: testCase.cluster ?? testCase.id,
      });
    }
  }
  return results;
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
    return `${label} ${side.tokens} tokens, $${side.usd.toFixed(4)} (${coverage}), ${perPass}${usd}`;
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
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--agent') options.agent = argv[++i];
    else if (arg === '--skill') options.skill = resolve(argv[++i]);
    else if (arg === '--trials') options.trials = Number(argv[++i]);
    else if (arg === '--case') options.caseId = argv[++i];
    else if (arg === '--cases') options.casesRoot = argv[++i];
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
  const control = runArm(selected, controlCommand, options.trials);
  const treatment = runArm(selected, treatmentCommand, options.trials);
  const comparison = compareArms(control, treatment);
  if (options.json) {
    console.log(JSON.stringify({
      skill: options.skill,
      trials: options.trials,
      models: comparison.models,
      control: { command: controlCommand, results: control, aggregate: comparison.control },
      treatment: { command: treatmentCommand, results: treatment, aggregate: comparison.treatment },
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
