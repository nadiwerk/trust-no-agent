#!/usr/bin/env node
/**
 * record-test-evidence — the EXPLICIT evidence path (Opsi B, 2026-10-26).
 *
 * WHY THIS EXISTS
 * ---------------
 * The automatic recorder listens for a `PostToolUse` / `tools/result` event. On
 * two harnesses that event is not delivered at all, measured the same day:
 *
 *   Claude Code 2.1.305   PreToolUse fired 3x for a green vitest run; PostToolUse 0x
 *   Codex 0.163.0         prints "hook: PostToolUse Completed", executes nothing
 *
 * So a green suite wrote no evidence, and every commit stayed refused: the gate
 * could DENY but never OPEN. An event that never arrives cannot be repaired from
 * inside the hook — the honest alternative is a command the agent runs itself,
 * which refuses to write anything it cannot VERIFY.
 *
 * THE RULE THIS MUST NEVER BREAK (from the report that proposed this option):
 *   "Menulis testPassFresh: true manual tanpa run test (itu pemalsuan receipt)."
 * There is no `--pass` flag. Evidence is written only when this script executes
 * the test command itself and sees a test runner's own output: a runner
 * signature, a pass count, and no failure. A pasted log (`--from-log`) is not
 * accepted: any file can carry a copied runner summary, so it proves nothing.
 *
 * Usage:
 *   node scripts/record-test-evidence.mjs --run <command...>
 *
 * Exit 0 = evidence written. Exit 1 = refused, with the reason named.
 * Zero dependencies.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { bindingFields } from './evidence-binding.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const STATE_FILE = join('.trust', 'tna-gate-state.json');

/**
 * Runner signatures — the proof that a TEST FRAMEWORK produced this text, not a
 * human typing "all green". Deliberately specific: a bare "passed" is not a
 * signature, because anyone can write it.
 */
const RUNNER_SIGNATURES = [
  /Test Files\s+\d+\s+(passed|failed)/i,          // vitest
  /Tests:\s+.*\d+\s+passed/i,                      // jest
  /\d+\s+passed.*\n.*\d+\s+failed/i,               // jest (combined)
  /=====.*\d+\s+passed.*=====/i,                   // pytest
  /test result:\s+(ok|FAILED)/i,                   // cargo
  /^(ok|FAIL)\s+\S+\s+[\d.]+s$/m,                  // go test
  /\bALL PASS\b/i,                                 // node:test / project runners
  /(?:#|ℹ)\s+tests\s+[1-9]\d*/i,                   // node --test TAP/spec summary (non-zero tests)
];

/** Failure markers that veto a pass even when a pass count is present. */
const FAILURE_MARKERS = [
  /\d+\s+failed/i,
  /test result:\s+FAILED/i,
  /^\s*FAIL\b/m,
  /\b[1-9]\d*\s+failing\b/i,
  /(?:#|ℹ)\s*(?:fail|cancelled)\s+[1-9]\d*/i,
  /✗|✕|✖|❯\s+\S+\.test\./,
];

/** A test runner must be NAMED by the command. */
const RUNNER_COMMAND = /(vitest|jest|pytest|cargo\s+test|go\s+test|npm\s+(run\s+)?test|pnpm\s+(run\s+)?test|yarn\s+(run\s+)?test|bun\s+test|node\s+--test\b|node\s+\S*\.test\.|deno\s+test|python\s+-m\s+pytest)/i;

/** Did the recorded command actually invoke a test runner? */
export function isTestCommand(command) {
  return RUNNER_COMMAND.test(String(command ?? ''));
}

/**
 * Verify a captured test-run log. Returns { ok, reason }.
 * Refuses when the text has no runner signature, when a failure marker is
 * present, or when there is no pass evidence at all.
 */
export function verifyLog(text) {
  const body = String(text ?? '');
  if (body.trim() === '') return { ok: false, reason: 'the log is empty' };

  const signature = RUNNER_SIGNATURES.find((re) => re.test(body));
  if (!signature) {
    return { ok: false, reason: 'no test-runner signature in the log (a runner prints its own summary; prose is not proof)' };
  }
  const failure = FAILURE_MARKERS.find((re) => re.test(body));
  if (failure) {
    return { ok: false, reason: `the log reports failures (${failure})` };
  }
  return { ok: true, reason: 'runner signature present, no failure marker' };
}

/** Write the evidence file. Refuses an unknown outcome (never a guessed pass). */
export function writeEvidence(dir, { command }) {
  if (!isTestCommand(command)) return { ok: false, reason: `the command does not name a test runner: ${JSON.stringify(command)}` };
  const fields = bindingFields(dir);
  if (!/^[a-f0-9]{64}$/.test(String(fields.treeHash ?? ''))) {
    return { ok: false, reason: `could not fingerprint the worktree: ${fields.treeHash ?? 'missing'}` };
  }
  try {
    mkdirSync(join(dir, '.trust'), { recursive: true });
    writeFileSync(
      join(dir, STATE_FILE),
      `${JSON.stringify({ testPassFresh: true, command, ...fields, updatedAt: new Date().toISOString(), source: 'record-test-evidence' }, null, 2)}\n`,
    );
    return { ok: true, reason: 'evidence written' };
  } catch (e) {
    return { ok: false, reason: `could not write the state file: ${e?.message ?? e}` };
  }
}

function usage() {
  console.error('usage:');
  console.error('  node scripts/record-test-evidence.mjs --run <test command...>');
  console.error('');
  console.error('There is deliberately no --pass or --from-log flag: evidence is written');
  console.error('only when this script runs the test itself and sees the runner\'s own output.');
}

function main() {
  const args = process.argv.slice(2);
  const dir = process.cwd();

  // --pass/--force/--from-log must never be accepted; name each refusal so the
  // contract is legible and a forged pasted log cannot masquerade as a run.
  if (args.includes('--pass') || args.includes('--force')) {
    console.error('refused: evidence cannot be asserted. There is no --pass/--force flag — run the test and let its output be verified.');
    process.exit(1);
  }
  if (args.includes('--from-log')) {
    console.error('refused: --from-log is not accepted — a pasted log cannot be distinguished from a forged one; the recorder only writes evidence for a test run it executes itself (--run <test command>)');
    process.exit(1);
  }

  const runAt = args.indexOf('--run');
  if (runAt >= 0) {
    const argv = args.slice(runAt + 1).filter((a) => a !== '--');
    if (argv.length === 0) { usage(); process.exit(1); }
    const command = argv.join(' ');
    if (!isTestCommand(command)) {
      console.error(`refused: --run must invoke a test runner (got ${JSON.stringify(command)})`);
      process.exit(1);
    }
    // Run it through the shell so npm/npx resolve as the user expects.
    const r = spawnSync(command, { shell: true, encoding: 'utf8', timeout: 30 * 60 * 1000 });
    const text = `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
    if (r.status !== 0) {
      console.error(`refused: the test run exited ${r.status}`);
      process.exit(1);
    }
    // Watching the exit status is not enough on its own: a version probe or a
    // silent wrapper also exits 0 without running a test. Require the runner's
    // own summary and let failure markers veto even a zero exit.
    const verdict = verifyLog(text);
    if (!verdict.ok) {
      console.error(`refused: the run exited 0 but ${verdict.reason}`);
      process.exit(1);
    }
    const written = writeEvidence(dir, { command });
    if (!written.ok) { console.error(`refused: ${written.reason}`); process.exit(1); }
    console.log(`evidence written: ${command}`);
    console.log(`verified: exit status 0 observed by this script; ${verdict.reason}`);
    process.exit(0);
  }

  usage();
  process.exit(1);
}

if (process.argv[1] && process.argv[1].endsWith('record-test-evidence.mjs')) main();
