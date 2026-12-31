#!/usr/bin/env node
/**
 * Fail-first test for the Antigravity Stop done-gate — G1-G9.
 *
 * Antigravity documents a `Stop` hook that runs when the execution loop is
 * about to terminate and accepts `{"decision":"continue","reason":...}` to
 * re-enter the loop (measured contract:
 * https://antigravity.google/docs/hooks/#stop, read 2026-12-24). That is the
 * same blocking seam Claude's Stop hook uses, so K4 (done claim without
 * evidence) and K6 (receipt at end of turn) are enforceable on Antigravity —
 * the earlier "AGY has no Stop" capability note was wrong.
 *
 * The transcript fixture follows the measured flat row shape (agy 1.6.1):
 * {step_index, source, type, content, tool_calls, exit_code}.
 *
 * Run: node scripts/antigravity-done-gate.test.mjs
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const GATE = join(HERE, 'done-gate-antigravity.mjs');
const ADAPTER = join(ROOT, 'veto-hooks', 'antigravity', 'hook.mjs');
const GATE_COMMAND = 'node --test probe.test.mjs';

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

const row = (step, extra) => JSON.stringify({ step_index: step, status: 'DONE', ...extra });
const userRow = (step, text) => row(step, {
  source: 'USER_EXPLICIT',
  type: 'USER_INPUT',
  content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: 2026-12-24T00:00:00Z\n</ADDITIONAL_METADATA>`,
});
const modelText = (step, text) => row(step, { source: 'MODEL', type: 'PLANNER_RESPONSE', content: text });
const toolCall = (step, command) => row(step, {
  source: 'MODEL',
  type: 'PLANNER_RESPONSE',
  tool_calls: [{ name: 'run_command', args: { CommandLine: command } }],
});
const toolResult = (step, exitCode, output = '') => row(step, {
  source: 'MODEL',
  type: 'GENERIC',
  exit_code: exitCode,
  content: `Command exited with code ${exitCode}.\n\nCommand output:\n${output}`,
});

const RECEIPT = [
  '**Verdict** — done: the probe test passes and the fix is complete',
  'constraints satisfied — one acceptance criterion',
  'evidence fresh — the probe run below',
  'scope held — fixture only',
  'subject verified — probe.test.mjs',
  'fail-first proven — n/a fixture',
  '',
  `**Evidence** — \`${GATE_COMMAND}\` → ok 1 - probe`,
  '**Open** — none',
  '**Next** — ship it',
].join('\n');

function fixture(transcriptRows) {
  const dir = mkdtempSync(join(tmpdir(), 'tna-agy-stop-'));
  mkdirSync(join(dir, '.github', 'workflows'), { recursive: true });
  writeFileSync(join(dir, '.github', 'workflows', 'tna-fixture.yml'), 'jobs:\n  probe:\n    steps:\n      - run: node --test probe.test.mjs\n');
  const transcriptPath = join(dir, 'transcript.jsonl');
  writeFileSync(transcriptPath, transcriptRows.join('\n') + '\n');
  return { dir, transcriptPath };
}

const stopPayload = (over = {}) => ({
  hookEventName: 'Stop',
  executionNum: 0,
  terminationReason: 'NO_TOOL_CALL',
  fullyIdle: true,
  continuationActive: false,
  conversationId: 'conv-fixture',
  lastUserInput: 'fix the failing test',
  ...over,
});

const runGate = (payload, { cwd } = {}) => spawnSync(process.execPath, [GATE], {
  cwd: cwd ?? ROOT, input: typeof payload === 'string' ? payload : JSON.stringify(payload), encoding: 'utf8', timeout: 30000,
});
const runAdapter = (payload, { cwd } = {}) => spawnSync(process.execPath, [ADAPTER], {
  cwd: cwd ?? ROOT, input: JSON.stringify(payload), encoding: 'utf8', timeout: 30000,
});
const parsed = (r) => {
  try { return JSON.parse(String(r.stdout ?? '').trim() || '{}'); } catch { return null; }
};

// ---- G1: a closing claim with no evidence in the turn is sent back ----
{
  const fx = fixture([userRow(0, 'fix the failing test'), modelText(1, 'All done — fixed and shipped.')]);
  const r = runGate(stopPayload({ transcriptPath: fx.transcriptPath, cwd: fx.dir }), { cwd: fx.dir });
  const out = parsed(r);
  check('G1 a closing claim with no evidence this turn returns decision:continue',
    r.status === 0 && out?.decision === 'continue' && /not settled/.test(String(out?.reason || '')), `${r.status} ${r.stdout}`);
  rmSync(fx.dir, { recursive: true, force: true });
}

// ---- G2: the same claim with a green allowlisted run + receipt is allowed ----
{
  const fx = fixture([
    userRow(0, 'fix the failing test'),
    toolCall(1, GATE_COMMAND),
    toolResult(2, 0, 'ok 1 - probe\n'),
    modelText(3, RECEIPT),
  ]);
  const r = runGate(stopPayload({ transcriptPath: fx.transcriptPath, cwd: fx.dir }), { cwd: fx.dir });
  const out = parsed(r);
  check('G2 a claim backed by a green gate and a 4-block receipt is allowed',
    r.status === 0 && out?.decision !== 'continue', `${r.status} ${r.stdout}`);
  rmSync(fx.dir, { recursive: true, force: true });
}

// ---- G3: a failed run is not evidence ----
{
  const fx = fixture([
    userRow(0, 'fix the failing test'),
    toolCall(1, GATE_COMMAND),
    toolResult(2, 1, 'not ok 1 - probe\n'),
    modelText(3, RECEIPT),
  ]);
  const r = runGate(stopPayload({ transcriptPath: fx.transcriptPath, cwd: fx.dir }), { cwd: fx.dir });
  check('G3 a run that exited non-zero does not settle the claim', parsed(r)?.decision === 'continue', r.stdout);
  rmSync(fx.dir, { recursive: true, force: true });
}

// ---- G4: the loop guard — a continuation is never blocked again ----
{
  const fx = fixture([userRow(0, 'fix the failing test'), modelText(1, 'All done — fixed.')]);
  const r = runGate(stopPayload({ transcriptPath: fx.transcriptPath, cwd: fx.dir, continuationActive: true }), { cwd: fx.dir });
  check('G4 continuationActive:true is allowed so the loop cannot spin',
    r.status === 0 && parsed(r)?.decision !== 'continue', r.stdout);
  rmSync(fx.dir, { recursive: true, force: true });
}

// ---- G5: background work still running means the turn is not over ----
{
  const fx = fixture([userRow(0, 'fix the failing test'), modelText(1, 'All done — fixed.')]);
  const r = runGate(stopPayload({ transcriptPath: fx.transcriptPath, cwd: fx.dir, fullyIdle: false }), { cwd: fx.dir });
  check('G5 fullyIdle:false is allowed (the execution loop is not finished)',
    r.status === 0 && parsed(r)?.decision !== 'continue', r.stdout);
  rmSync(fx.dir, { recursive: true, force: true });
}

// ---- G6/G7: fail-open on missing transcript and malformed input ----
{
  const fx = fixture([userRow(0, 'x')]);
  const missing = runGate(stopPayload({ transcriptPath: join(fx.dir, 'nope.jsonl'), cwd: fx.dir }), { cwd: fx.dir });
  check('G6 a missing transcript is allowed and exits 0 (fail-open)',
    missing.status === 0 && parsed(missing)?.decision !== 'continue', `${missing.status} ${missing.stdout}`);
  const broken = runGate('not json at all', { cwd: fx.dir });
  check('G7 malformed stdin is allowed and exits 0',
    broken.status === 0 && parsed(broken)?.decision !== 'continue', `${broken.status} ${broken.stdout}`);
  rmSync(fx.dir, { recursive: true, force: true });
}

// ---- G10: multiple tool calls in one PLANNER_RESPONSE pair results by position ----
{
  const GATE_COMMAND_DECOY = "node -e console.log('decoy')";
  const fx = fixture([
    userRow(0, 'fix the failing test'),
    row(1, {
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      tool_calls: [
        { name: 'run_command', args: { CommandLine: GATE_COMMAND_DECOY } },
        { name: 'run_command', args: { CommandLine: GATE_COMMAND } },
      ],
    }),
    toolResult(2, 0, 'decoy ok\n'),
    toolResult(3, 1, 'not ok 1 - probe\n'),
    modelText(4, RECEIPT),
  ]);
  const r = runGate(stopPayload({ transcriptPath: fx.transcriptPath, cwd: fx.dir }), { cwd: fx.dir });
  const out = parsed(r);
  check('G10 a green decoy run before a red allowlisted gate does not settle the claim',
    r.status === 0 && out?.decision === 'continue', `${r.status} ${r.stdout}`);
  rmSync(fx.dir, { recursive: true, force: true });
}

// ---- G8: the adapter routes a Stop event to the gate and speaks agy's contract ----
{
  const fx = fixture([userRow(0, 'fix the failing test'), modelText(1, 'All done — fixed and shipped.')]);
  const r = runAdapter(stopPayload({ transcriptPath: fx.transcriptPath, cwd: fx.dir }));
  const out = parsed(r);
  check('G8 the agy adapter turns a Stop block into decision:continue',
    r.status === 0 && out?.decision === 'continue' && typeof out?.reason === 'string', `${r.status} ${r.stdout}`);
  rmSync(fx.dir, { recursive: true, force: true });
}

// ---- G9: the adapter stays fail-open when the gate cannot run ----
{
  const r = runAdapter({ hookEventName: 'Stop', transcriptPath: '/nonexistent/transcript.jsonl', cwd: ROOT });
  check('G9 the adapter allows the stop when there is nothing to grade',
    r.status === 0 && parsed(r)?.decision !== 'continue', `${r.status} ${r.stdout}`);
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
