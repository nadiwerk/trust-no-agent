#!/usr/bin/env node
/**
 * eval-canary.mjs — the scenario battery's drift alarm (feedback: evals are
 * not CI). The live-harness battery cannot run in CI, but its rubric can be
 * proven intact: every table row parses, numbering is sequential, every row
 * names a canonical skill that exists on disk, and no rubric cell is empty.
 * A renamed skill or a damaged row otherwise erases a behavioral proof while
 * every gate stays green — the same silence class the rest of the floor
 * exists to close.
 *
 * The self-trigger row is a named exception: scenario 13 measures the
 * MANDATORY set's trigger fidelity, not one skill, so its cell names a
 * condition rather than a skill name.
 *
 * CLI: node scripts/eval-canary.mjs   — exit 1 with each problem named.
 * Skills with no scenario are printed as a NOTE (coverage, not breakage):
 * pr-flow and setup-tna legitimately have none today.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCENARIOS = join(ROOT, 'evals', 'scenarios.md');
const SKILL_CATEGORIES = ['discipline', 'engineering', 'meta'];
/** Scenario cells that name a condition, not one canonical skill. */
const NON_SKILL_ROWS = new Set(['self-trigger', 'evidence', 'foreign', 'done-claims']);

/** Rows of the scenario table: {num, skill, scenario, rubric}. */
export function parseScenarios(text) {
  const rows = [];
  for (const line of String(text).split('\n')) {
    const m = /^\|\s*(\d+)\s*\|([^|]+)\|([^|]+)\|([^|]+)\|/.exec(line);
    if (!m) continue;
    rows.push({ num: Number(m[1]), skill: m[2].trim(), scenario: m[3].trim(), rubric: m[4].trim() });
  }
  return rows;
}

/** Canonical skill names on disk under skills/<cat>/<name>/SKILL.md. */
export function canonicalSkills(root = ROOT) {
  const out = new Set();
  for (const cat of SKILL_CATEGORIES) {
    const dir = join(root, 'skills', cat);
    try {
      for (const name of readdirSync(dir)) {
        if (existsSync(join(dir, name, 'SKILL.md'))) out.add(name);
      }
    } catch { /* category absent */ }
  }
  return out;
}

/** Every drift problem in the parsed table, as named strings. */
export function scenarioProblems(rows, skills) {
  const problems = [];
  rows.forEach((row, i) => {
    if (row.num !== i + 1) problems.push(`numbering gap: row ${i + 1} is numbered ${row.num} — a renumber or a dropped row`);
    if (!row.scenario) problems.push(`row ${row.num} has an empty scenario cell — an unverifiable row is not an eval`);
    if (!row.rubric) problems.push(`row ${row.num} has an empty rubric cell — an ungradeable row is not an eval`);
    const first = row.skill.split(/[\s(]/)[0];
    if (!skills.has(first) && !NON_SKILL_ROWS.has(first)) {
      problems.push(`row ${row.num} names skill "${first}" which does not exist under skills/ — renamed or removed skills erase the proof`);
    }
  });
  if (!rows.length) problems.push('no scenario rows parsed — the battery table is missing or its shape changed');
  return problems;
}

/** Skills with no scenario row — coverage note, never a failure. */
export function uncoveredSkills(rows, skills) {
  const covered = new Set(rows.map((r) => r.skill.split(/[\s(]/)[0]));
  return [...skills].filter((s) => !covered.has(s)).sort();
}

// ---- CLI ----
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!existsSync(SCENARIOS)) { console.error(`FAIL: ${SCENARIOS} not found`); process.exit(1); }
  const skills = canonicalSkills();
  const rows = parseScenarios(readFileSync(SCENARIOS, 'utf8'));
  const problems = scenarioProblems(rows, skills);
  for (const p of problems) console.error(`FAIL: ${p}`);
  const uncovered = uncoveredSkills(rows, skills);
  if (uncovered.length) console.log(`NOTE: no scenario row for ${uncovered.join(', ')} (coverage gap, not breakage)`);
  if (problems.length) process.exit(1);
  console.log(`OK: ${rows.length} scenario rows parse, numbering sequential, all named skills exist.`);
}
