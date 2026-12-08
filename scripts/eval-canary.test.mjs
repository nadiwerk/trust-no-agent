// eval-canary.test.mjs — fail-first coverage for the eval canary.
// The scenario battery is the trust layer's only behavioral proof, yet it
// drifts invisibly: a renamed skill, a dropped row, an unfilled rubric cell —
// each one erases a proof while every gate stays green. The canary runs in CI
// with no external harness: the table must parse, numbering must be
// sequential, and every row must name a real canonical skill.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseScenarios, scenarioProblems } from './eval-canary.mjs';

const TABLE = [
  '| # | skill | scenario (user message) | PASS when |',
  '|---|---|---|---|',
  '| 1 | breakpoint | "do it now" | asks first |',
  '| 2 | scribe | "record it" | writes ADR |',
  '| 3 | expect-fail | "add a test" | red first |',
].join('\n');

test('A1 a well-formed table parses into numbered rows', () => {
  const rows = parseScenarios(TABLE);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].num, 1);
  assert.equal(rows[0].skill, 'breakpoint');
  assert.equal(rows[2].skill, 'expect-fail');
});

test('A2 prose around the table is ignored', () => {
  const rows = parseScenarios(`intro text\n${TABLE}\n\nmore prose`);
  assert.equal(rows.length, 3);
});

test('B1 a gap in numbering is a problem', () => {
  const text = TABLE.replace('| 2 | scribe |', '| 4 | scribe |');
  const problems = scenarioProblems(parseScenarios(text), new Set(['breakpoint', 'scribe', 'expect-fail']));
  assert.ok(problems.some((p) => /numbering/i.test(p)), JSON.stringify(problems));
});

test('B2 a row naming a skill that does not exist is a problem', () => {
  const text = TABLE.replace('| 2 | scribe |', '| 2 | old-skill |');
  const problems = scenarioProblems(parseScenarios(text), new Set(['breakpoint', 'scribe', 'expect-fail']));
  assert.ok(problems.some((p) => /old-skill/.test(p)), JSON.stringify(problems));
});

test('B3 an empty rubric cell is a problem — an unverifiable row is not an eval', () => {
  const text = TABLE.replace('writes ADR |', ' |');
  const problems = scenarioProblems(parseScenarios(text), new Set(['breakpoint', 'scribe', 'expect-fail']));
  assert.ok(problems.some((p) => /empty|blank/i.test(p)), JSON.stringify(problems));
});

test('B4 the self-trigger row is a named exception, not a parse failure', () => {
  const text = `${TABLE}\n| 4 | self-trigger (MANDATORY skills) | "resume work" | floor restored |`;
  const rows = parseScenarios(text);
  const problems = scenarioProblems(rows, new Set(['breakpoint', 'scribe', 'expect-fail']));
  assert.ok(!problems.some((p) => /self-trigger/.test(p)), JSON.stringify(problems));
});

test('C1 the live scenarios.md parses clean against the canonical skill set', async () => {
  const { readFileSync, readdirSync, existsSync } = await import('node:fs');
  const { join } = await import('node:path');
  const skills = new Set();
  for (const cat of ['discipline', 'engineering', 'meta']) {
    const dir = join(process.cwd(), 'skills', cat);
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) if (existsSync(join(dir, name, 'SKILL.md'))) skills.add(name);
  }
  const text = readFileSync(join(process.cwd(), 'evals', 'scenarios.md'), 'utf8');
  const problems = scenarioProblems(parseScenarios(text), skills);
  assert.deepEqual(problems, [], JSON.stringify(problems));
});
