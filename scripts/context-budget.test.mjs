#!/usr/bin/env node
/**
 * Fail-first contract for scripts/context-budget.mjs.
 *
 * The budget exists because every always-on token is paid on every turn:
 * the router, the skill descriptions, and the reinjection floor. A budget
 * that only measures one file cannot see the aggregate grow.
 *
 * Seam: measureContextBudget(root) and compareBudget(measured, baseline) are
 * pure over a directory; fixtures are hand-written, never copied from the
 * implementation's output.
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  measureContextBudget, compareBudget, baselineFrom, formatBudget,
} from './context-budget.mjs';

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

const repo = fileURLToPath(new URL('../', import.meta.url));
const standing = measureContextBudget(repo);
check('always-on budget <= 3600 estimated tokens', standing.totalChars <= 14400, String(standing.totalChars));
const mandatory = ['discipline/receipts', 'engineering/root-cause', 'engineering/expect-fail'];
const chars = mandatory.reduce((n, skill) => n + readFileSync(join(repo, 'skills', skill, 'SKILL.md'), 'utf8').length, 0);
check('mandatory cores <= 4000 estimated tokens', chars <= 16000, String(chars));

const dir = mkdtempSync(join(tmpdir(), 'tna-context-'));
try {
  writeFileSync(join(dir, 'AGENTS.md'), '# Router\n\nrouter text here\n');
  writeFileSync(join(dir, 'WORKFLOW.md'), '# Workflow\n\nworkflow text here\n');
  mkdirSync(join(dir, 'skills', 'engineering', 'alpha'), { recursive: true });
  mkdirSync(join(dir, 'skills', 'engineering', 'beta'), { recursive: true });
  writeFileSync(join(dir, 'skills', 'engineering', 'alpha', 'SKILL.md'),
    '---\nname: alpha\ndescription: "alpha description"\n---\n\nbody\n');
  writeFileSync(join(dir, 'skills', 'engineering', 'beta', 'SKILL.md'),
    '---\nname: beta\ndescription: "beta description"\n---\n\nbody\n');
  // A vendored copy is not another skill: the startup registry names alpha once.
  mkdirSync(join(dir, 'skills', 'meta', 'setup-tna', 'skills', 'engineering', 'alpha'), { recursive: true });
  writeFileSync(join(dir, 'skills', 'meta', 'setup-tna', 'skills', 'engineering', 'alpha', 'SKILL.md'),
    '---\nname: alpha\ndescription: "duplicate alpha description that must not count"\n---\n');

  const m = measureContextBudget(dir);
  check('M1 router characters are the sum of both router files',
    m.routerChars === readFileSync(join(dir, 'AGENTS.md'), 'utf8').length +
      readFileSync(join(dir, 'WORKFLOW.md'), 'utf8').length,
    String(m.routerChars));
  check('M2 skill characters include the two top-level names and descriptions',
    m.skillChars === ('alpha'.length + 'alpha description'.length + 'beta'.length + 'beta description'.length),
    String(m.skillChars));
  check('M3 vendored nested skill copies are not counted',
    m.skills.length === 2 && m.skills.includes('alpha') && m.skills.includes('beta'),
    JSON.stringify(m.skills));
  check('M4 the floor is measured from the router text',
    m.floorChars > 0 && m.floorChars < m.routerChars + 1000,
    String(m.floorChars));
  check('M5 total is the sum of the three components',
    m.totalChars === m.routerChars + m.skillChars + m.floorChars,
    `${m.totalChars}`);
  check('M6 token estimate is labelled chars/4',
    m.estTokens === Math.round(m.totalChars / 4),
    String(m.estTokens));

  const baseline = baselineFrom(m, '2026-12-19');
  check('B1 baseline pins every component and the total',
    baseline.limits.routerChars === m.routerChars &&
    baseline.limits.skillChars === m.skillChars &&
    baseline.limits.floorChars === m.floorChars &&
    baseline.limits.totalChars === m.totalChars,
    JSON.stringify(baseline));
  check('B2 the same measurement passes its own baseline',
    compareBudget(m, baseline).ok,
    JSON.stringify(compareBudget(m, baseline)));

  const grown = { ...m, skillChars: m.skillChars + 1, totalChars: m.totalChars + 1 };
  const verdict = compareBudget(grown, baseline);
  check('B3 growth fails and names the component',
    verdict.ok === false && verdict.violations.some((v) => v.component === 'skillChars'),
    JSON.stringify(verdict));
  check('B4 the report prints all components',
    /router/i.test(formatBudget(m)) && /skills/i.test(formatBudget(m)) && /floor/i.test(formatBudget(m)),
    formatBudget(m));

  const cli = fileURLToPath(new URL('./context-budget.mjs', import.meta.url));
  const update = spawnSync(process.execPath, [cli, '--root', dir, '--update-baseline'], { encoding: 'utf8' });
  check('C1 --update-baseline writes the baseline file',
    update.status === 0 && JSON.parse(readFileSync(join(dir, '.context-baseline.json'), 'utf8')).limits.totalChars === m.totalChars,
    `status=${update.status} ${update.stderr}`);
  const pass = spawnSync(process.execPath, [cli, '--root', dir], { encoding: 'utf8' });
  check('C2 the CLI passes on the pinned baseline', pass.status === 0, `status=${pass.status} ${pass.stdout} ${pass.stderr}`);
  writeFileSync(join(dir, 'skills', 'engineering', 'beta', 'SKILL.md'),
    '---\nname: beta\ndescription: "beta description that grew past the pin"\n---\n');
  const fail = spawnSync(process.execPath, [cli, '--root', dir], { encoding: 'utf8' });
  check('C3 the CLI fails when a description grows', fail.status === 1 && /skill/i.test(fail.stdout), `status=${fail.status} ${fail.stdout}`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} FAILURE(S)` : '\nALL PASS');
process.exit(failures ? 1 : 0);
