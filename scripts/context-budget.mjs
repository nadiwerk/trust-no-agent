#!/usr/bin/env node
/**
 * context-budget — the startup surface meter.
 *
 * Every token that is always loaded is paid on every turn: the router, the
 * skill registry's descriptions, and the reinjection floor. Measuring one
 * file cannot see the aggregate grow, so this script pins all three and fails
 * when any component crosses its baseline.
 *
 * Estimator: chars/4, the same coarse convention as file-budget and
 * agents-size. No tokenizer dependency; the label says "estTokens".
 *
 * Usage:
 *   node scripts/context-budget.mjs                 # check the pinned baseline
 *   node scripts/context-budget.mjs --report        # print components
 *   node scripts/context-budget.mjs --update-baseline
 *   node scripts/context-budget.mjs --root <dir>    # fixtures/tests
 */
import { readFileSync, readdirSync, existsSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildReinject } from './reinject.mjs';

export const BASELINE_FILE = '.context-baseline.json';
const COMPONENTS = ['routerChars', 'skillChars', 'floorChars', 'totalChars'];

/** Read a file, returning '' when absent. */
const read = (path) => {
  try { return readFileSync(path, 'utf8'); } catch { return ''; }
};

/** The description + name of one skill's frontmatter. */
function skillLabel(text) {
  // exec, not match: a missing frontmatter is a handled fallback (the skill
  // has no registry label), not a pin whose zero-match must fail a gate.
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!fm) return null;
  const field = (name) => {
    const m = new RegExp(`^${name}:\\s*(.+)$`, 'm').exec(fm[1]);
    if (!m) return '';
    return m[1].trim().replace(/^["'](.*)["']$/, '$1');
  };
  const name = field('name');
  if (!name) return null;
  return { name, description: field('description') };
}

/**
 * Measure the always-on surface under `root`.
 * Skills are read at skills/<category>/<skill>/SKILL.md; vendored copies under
 * setup-tna/skills/ are duplicates of the same registry and never counted.
 */
export function measureContextBudget(root) {
  if (typeof root !== 'string' || root.trim() === '') throw new Error('root is required');
  const readRouter = (name) => {
    const path = join(root, name);
    if (!existsSync(path)) {
      throw new Error(`${name} is missing under ${root} — router surface is required for a non-vacuous budget`);
    }
    const text = read(path);
    if (!text.trim()) {
      throw new Error(`${name} is blank under ${root} — router surface is required for a non-vacuous budget`);
    }
    return text;
  };
  const agents = readRouter('AGENTS.md');
  const workflow = readRouter('WORKFLOW.md');
  const routerChars = agents.length + workflow.length;
  const floorChars = buildReinject(`${agents}\n\n${workflow}`).length;

  const skills = [];
  let skillChars = 0;
  const skillsRoot = join(root, 'skills');
  if (existsSync(skillsRoot)) {
    for (const category of readdirSync(skillsRoot, { withFileTypes: true })) {
      if (!category.isDirectory()) continue;
      const categoryDir = join(skillsRoot, category.name);
      for (const skill of readdirSync(categoryDir, { withFileTypes: true })) {
        if (!skill.isDirectory()) continue;
        const label = skillLabel(read(join(categoryDir, skill.name, 'SKILL.md')));
        if (!label) continue;
        skills.push(label.name);
        skillChars += label.name.length + label.description.length;
      }
    }
  }

  const totalChars = routerChars + skillChars + floorChars;
  return {
    routerChars,
    skillChars,
    floorChars,
    totalChars,
    estTokens: Math.round(totalChars / 4),
    skills: skills.sort(),
  };
}

/** Pin every component at its measured value. Growth is a deliberate re-pin. */
export function baselineFrom(measured, updated = new Date().toISOString().slice(0, 10)) {
  return {
    limits: Object.fromEntries(COMPONENTS.map((name) => [name, measured[name]])),
    updated,
  };
}

/** Compare one measurement against a baseline; every overrun is named. */
export function compareBudget(measured, baseline) {
  const limits = baseline?.limits ?? {};
  const violations = COMPONENTS
    .filter((component) => Number.isFinite(limits[component]) && measured[component] > limits[component])
    .map((component) => ({
      component,
      measured: measured[component],
      limit: limits[component],
    }));
  const missing = COMPONENTS.filter((component) => !Number.isFinite(limits[component]));
  return { ok: violations.length === 0 && missing.length === 0, violations, missing };
}

/** Human-readable report; no emojis, no hidden status. */
export function formatBudget(measured, verdict = null) {
  const lines = [
    `context budget: ${measured.totalChars} chars (~${measured.estTokens} tokens at chars/4)`,
    `  router ${measured.routerChars}`,
    `  skills ${measured.skillChars} (${measured.skills.length}: ${measured.skills.join(', ')})`,
    `  floor  ${measured.floorChars}`,
  ];
  if (verdict) {
    if (verdict.ok) lines.push('PASS: within the pinned baseline');
    else {
      for (const v of verdict.violations) {
        lines.push(`FAIL: ${v.component} ${v.measured} > ${v.limit}`);
      }
      for (const component of verdict.missing) lines.push(`FAIL: baseline missing ${component}`);
    }
  }
  return lines.join('\n');
}

// ---- CLI ----
if (process.argv[1] && process.argv[1].endsWith('context-budget.mjs')) {
  const args = process.argv.slice(2);
  const rootArg = args.indexOf('--root');
  const root = rootArg >= 0 ? args[rootArg + 1] : join(dirname(fileURLToPath(import.meta.url)), '..');
  if (!root) {
    console.error('usage: node scripts/context-budget.mjs [--root <dir>] [--report] [--update-baseline]');
    process.exit(2);
  }

  let measured;
  try { measured = measureContextBudget(root); } catch (e) {
    console.error(`context-budget: ${e.message}`);
    process.exit(2);
  }

  if (args.includes('--update-baseline')) {
    const baseline = baselineFrom(measured);
    writeFileSync(join(root, BASELINE_FILE), JSON.stringify(baseline, null, 2) + '\n');
    console.log(formatBudget(measured));
    console.log(`baseline pinned: ${join(root, BASELINE_FILE)}`);
    process.exit(0);
  }

  const baselinePath = join(root, BASELINE_FILE);
  if (!existsSync(baselinePath)) {
    console.log(formatBudget(measured));
    console.error(`context-budget: no baseline at ${baselinePath} — run --update-baseline`);
    process.exit(1);
  }
  let baseline;
  try { baseline = JSON.parse(read(baselinePath)); } catch (e) {
    console.error(`context-budget: invalid baseline: ${e.message}`);
    process.exit(2);
  }

  const verdict = compareBudget(measured, baseline);
  console.log(formatBudget(measured, verdict));
  process.exit(verdict.ok ? 0 : 1);
}
