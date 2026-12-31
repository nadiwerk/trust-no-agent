#!/usr/bin/env node
/**
 * Fail-first test for the EXPLICIT EVIDENCE PATH (Opsi B).
 *
 * WHY THIS EXISTS — measured 2026-10-26 on two harnesses:
 *
 *   Claude Code 2.1.305  PreToolUse fired 3x for a green vitest run, PostToolUse 0x.
 *   Codex 0.163.0        prints "hook: PostToolUse Completed" and executes nothing.
 *
 * In both, the recorder had no event to listen to, so a green suite wrote no
 * evidence and every commit stayed refused. The gate could DENY but never OPEN.
 * An event that is not delivered cannot be repaired from inside the hook.
 *
 * The honest alternative: an EXPLICIT command the agent runs after a test, which
 * REFUSES to write evidence unless it can verify that a test actually ran and
 * passed. The report that proposed this named the one thing it must never become:
 * "menulis testPassFresh: true manual tanpa run test (itu pemalsuan receipt)".
 *
 * Contract:
 *   record-test-evidence.mjs --run <command...>  run it, verify output + exit, write
 *   --from-log is NOT accepted: a pasted log cannot be distinguished from a forgery
 *   never writes on: no test runner, red exit, missing runner signature,
 *                    failure markers, or a --pass flag with nothing behind it
 *
 * Seam: the CLI (a subprocess), asserting on the state file it writes.
 * Zero dependencies. Run: node scripts/record-evidence.test.mjs
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isTestCommand, verifyLog } from './record-test-evidence.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, 'record-test-evidence.mjs');
const STATE_REL = join('.trust', 'tna-gate-state.json');

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

const repo = () => {
  const d = mkdtempSync(join(tmpdir(), 'tna-evidence-'));
  mkdirSync(join(d, '.trust'), { recursive: true });
  return d;
};
const state = (d) => (existsSync(join(d, STATE_REL)) ? JSON.parse(readFileSync(join(d, STATE_REL), 'utf8')) : null);
const runCli = (args, cwd) => spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8', timeout: 120000 });
const runner = (d, lines, exit = 0) => {
  const body = lines.map((l) => `console.log(${JSON.stringify(l)});`).join('\n');
  writeFileSync(join(d, 'x.test.mjs'), `${body}\nprocess.exit(${exit});\n`);
};
const VITEST_GREEN = [
  ' RUN  v3.2.7 /tmp/example/project',
  ' ✓ src/a.test.ts (3 tests) 2195ms',
  ' Test Files  1 passed (1)',
  '      Tests  3 passed (3)',
];

// ---- E1. A watched green run with a runner signature writes evidence ----
{
  const d = repo();
  runner(d, VITEST_GREEN);
  const r = runCli(['--run', 'node', 'x.test.mjs'], d);
  check('E1 exits 0 on a watched green run with a runner signature', r.status === 0, `${r.stdout}${r.stderr}`.slice(-200));
  check('E1b writes testPassFresh=true', state(d)?.testPassFresh === true, JSON.stringify(state(d)));
  check('E1c records the command that produced it', state(d)?.command === 'node x.test.mjs', String(state(d)?.command));
  check('E1d binds the state to a 64-hex tree hash', /^[a-f0-9]{64}$/.test(String(state(d)?.treeHash ?? '')), String(state(d)?.treeHash));
  rmSync(d, { recursive: true, force: true });
}

// ---- E2. A RED run writes nothing ----
{
  const d = repo();
  runner(d, [...VITEST_GREEN, ' FAIL  src/b.test.ts'], 1);
  const r = runCli(['--run', 'node', 'x.test.mjs'], d);
  check('E2 a red run is refused (non-zero exit)', r.status !== 0, String(r.status));
  check('E2b nothing is written', state(d) === null, JSON.stringify(state(d)));
  rmSync(d, { recursive: true, force: true });
}

// ---- E3. Exit 0 without a runner signature writes nothing ----
// A silent process or a version probe is not a test run; the recorder must
// see the runner's own summary, not merely a zero exit status.
{
  const d = repo();
  runner(d, [], 0);
  const r = runCli(['--run', 'node', 'x.test.mjs'], d);
  check('E3 a silent green run is refused (no runner signature)', r.status !== 0, String(r.status));
  check('E3b nothing is written', state(d) === null, JSON.stringify(state(d)));
  rmSync(d, { recursive: true, force: true });
}

// ---- E4. A pasted log is never accepted ----
// --from-log was forgeable end-to-end: any file holding a copied runner
// summary passed, even when the named command never ran tests.
{
  const d = repo();
  const log = join(d, 'run.log');
  writeFileSync(log, VITEST_GREEN.join('\n'));
  const r = runCli(['--from-log', log, '--command', 'npm test -- --version'], d);
  check('E4 --from-log is refused even with a runner-shaped log', r.status !== 0, String(r.status));
  check('E4b nothing is written', state(d) === null, JSON.stringify(state(d)));
  rmSync(d, { recursive: true, force: true });
}

// ---- E5. The command must actually name a test runner ----
{
  const d = repo();
  const r = runCli(['--run', 'git', 'status'], d);
  check('E5 a non-test command is refused', r.status !== 0, String(r.status));
  check('E5b nothing is written', state(d) === null);
  rmSync(d, { recursive: true, force: true });
}

// ---- E6. No --pass/--force flag exists: a bare claim cannot write evidence ----
{
  const d = repo();
  for (const flag of ['--pass', '--force']) {
    const r = runCli([flag], d);
    check(`E6 ${flag} is not accepted`, r.status !== 0, String(r.status));
  }
  check('E6b nothing is written', state(d) === null);
  rmSync(d, { recursive: true, force: true });
}

// ---- E7. A green run with a signature records; a failure marker vetoes ----
{
  const d = repo();
  runner(d, VITEST_GREEN);
  const r = runCli(['--run', 'node', 'x.test.mjs'], d);
  check('E7 --run with a green test writes evidence', state(d)?.testPassFresh === true,
    `${r.stdout}${r.stderr}`.slice(-160) + ' state=' + JSON.stringify(state(d)));
  rmSync(d, { recursive: true, force: true });

  const d2 = repo();
  runner(d2, [...VITEST_GREEN, '      Tests  1 failed | 3 passed (4)'], 0);
  const r2 = runCli(['--run', 'node', 'x.test.mjs'], d2);
  check('E7b a zero exit with a failure marker is refused', r2.status !== 0, String(r2.status));
  check('E7c and writes nothing', state(d2) === null, JSON.stringify(state(d2)));
  rmSync(d2, { recursive: true, force: true });
}

// ---- E8. The written state is FRESH, so the gate can actually open ----
{
  const d = repo();
  runner(d, VITEST_GREEN);
  runCli(['--run', 'node', 'x.test.mjs'], d);
  const s = state(d);
  const age = Date.now() - Date.parse(s?.updatedAt ?? '');
  check('E8 the timestamp is current (not the stale 2026-10-23 value)', Number.isFinite(age) && age < 60_000, String(s?.updatedAt));
  rmSync(d, { recursive: true, force: true });
}

// ---- E9. A version/help probe exiting 0 is refused ----
// Regression pin for the reviewer reproduction: `npm test -- --version` style
// trivial invocations printed no runner summary and still wrote evidence.
{
  const d = repo();
  runner(d, ['3.2.7'], 0);
  const r = runCli(['--run', 'node', 'x.test.mjs', '--version'], d);
  check('E9 a version probe exiting 0 is refused', r.status !== 0, String(r.status));
  check('E9b nothing is written', state(d) === null, JSON.stringify(state(d)));
  rmSync(d, { recursive: true, force: true });
}

// ---- E10. Node's built-in runner summary is accepted; a failing count vetoes ----
{
  const d = repo();
  runner(d, ['# tests 2', '# pass 2', '# fail 0']);
  const r = runCli(['--run', 'node', '--test', 'x.test.mjs'], d);
  check('E10 node --test summary is accepted', r.status === 0, `${r.stdout}${r.stderr}`.slice(-160));
  check('E10b evidence written', state(d)?.testPassFresh === true, JSON.stringify(state(d)));
  rmSync(d, { recursive: true, force: true });

  const d2 = repo();
  runner(d2, ['# tests 2', '# pass 1', '# fail 1'], 0);
  const r2 = runCli(['--run', 'node', '--test', 'x.test.mjs'], d2);
  check('E10c node --test failing count is refused', r2.status !== 0, String(r2.status));
  check('E10d nothing written', state(d2) === null, JSON.stringify(state(d2)));
  rmSync(d2, { recursive: true, force: true });
}

// ---- E11. Node 24 spec reporter (ℹ tests N) is accepted; failures veto ----
{
  const d = repo();
  writeFileSync(join(d, 'x.test.mjs'), "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('probe passes', () => assert.equal(1, 1));\n");
  const r = runCli(['--run', 'node', '--test', 'x.test.mjs'], d);
  check('E11 Node 24 spec-reporter green run is accepted', r.status === 0, `${r.stdout}${r.stderr}`.slice(-200));
  check('E11b evidence written', state(d)?.testPassFresh === true, JSON.stringify(state(d)));
  rmSync(d, { recursive: true, force: true });
}

{
  const d = repo();
  runner(d, ['✔ probe passes (1.0ms)', 'ℹ tests 1', 'ℹ suites 0', 'ℹ pass 0', 'ℹ fail 1', '✖ probe fails (1.0ms)', '✖ failing tests:'], 0);
  const r = runCli(['--run', 'node', 'x.test.mjs'], d);
  check('E11c Node 24 failure summary vetoes a zero exit', r.status !== 0, String(r.status));
  check('E11d nothing written', state(d) === null, JSON.stringify(state(d)));
  rmSync(d, { recursive: true, force: true });
}

// ---- E12. Seeded fuzz: verifier and command guard stay fail-closed ----
{
  const rand = (seed) => {
    let state = seed >>> 0;
    return () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  };
  const rnd = rand(1212);
  const alphabet = 'abcdxyz';
  const green = VITEST_GREEN.join('\n');
  let threw = false, acceptedBad = false, rejectedGreen = false;
  if (!verifyLog(green).ok) rejectedGreen = true;
  for (let i = 0; i < 40; i++) {
    const junk = Array.from({ length: 3 + Math.floor(rnd() * 6) }, () =>
      Array.from({ length: 4 + Math.floor(rnd() * 8) }, () => alphabet[Math.floor(rnd() * alphabet.length)]).join('')
    ).join(' ');
    try {
      if (verifyLog(junk).ok) acceptedBad = true;
      if (verifyLog(`${green}\n1 failed`).ok) acceptedBad = true;
      if (isTestCommand(`echo ${junk}`)) acceptedBad = true;
      if (!verifyLog(`${green}\n${junk}`).ok) rejectedGreen = true;
    } catch {
      threw = true;
    }
  }
  check('E12 seeded fuzz: verifier rejects signatureless/failure logs, accepts green, command guard rejects prose',
    !threw && !acceptedBad && !rejectedGreen,
    JSON.stringify({ threw, acceptedBad, rejectedGreen }));
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exitCode = failures === 0 ? 0 : 1;
