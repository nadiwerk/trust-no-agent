#!/usr/bin/env node
/**
 * done-gate-devin fail-first expectations (ticket 7, G6/G9).
 *
 * The devin Stop payload carries only stop_hook_active — no transcript — so
 * the done-gate is a state machine across events: SessionStart resets,
 * PostToolUse observes writes/verify-runs, Stop evaluates and may block.
 * Reference design: the machine-level devin done-gate proven live on this
 * machine since 2026-11-19; generalized here (TNA ledger convention, no
 * project-specific UI rules). Zero dependencies.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const GATE = join(HERE, '..', 'plugin', 'scripts', 'done-gate-devin.mjs');
const ADAPTER = join(HERE, '..', 'veto-hooks', 'devin', 'hook.mjs');

let failures = 0;
function check(name, cond, detail = '') {
  if (cond) console.log(`ok - ${name}`);
  else { failures += 1; console.log(`FAIL - ${name} :: ${detail}`); }
}

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'tna-dg-'));
  mkdirSync(join(dir, '.trust'), { recursive: true });
  return dir;
}

function fire(dir, payload, env = {}) {
  const r = spawnSync(process.execPath, [GATE], {
    input: JSON.stringify(payload), cwd: dir, encoding: 'utf8', timeout: 15000,
    env: { ...process.env, DEVIN_PROJECT_DIR: dir, ...env },
  });
  return r;
}

const write = (file) => ({ hook_event_name: 'PostToolUse', tool_name: 'write', tool_input: { file_path: file }, tool_response: { success: true } });
const edit = (file) => ({ hook_event_name: 'PostToolUse', tool_name: 'edit', tool_input: { file_path: file }, tool_response: { success: true } });
const execOk = (command) => ({ hook_event_name: 'PostToolUse', tool_name: 'exec', tool_input: { command }, tool_response: { success: true } });
const sessionStart = { hook_event_name: 'SessionStart' };
const stop = { hook_event_name: 'Stop' };
const stopActive = { hook_event_name: 'Stop', stop_hook_active: true };

const out = (r) => String(r.stdout ?? '');
const blocked = (r) => { try { return JSON.parse(out(r)).decision === 'block'; } catch { return false; } };

// ---- D4 first (the core ordering semantics), since everything keys off it
{
  const dir = fixture();
  fire(dir, sessionStart);
  fire(dir, write('src/foo.ts'));
  const r = fire(dir, stop);
  check('D4a write with no verify run is BLOCKED at Stop', blocked(r), `out=${out(r).slice(0, 200)}`);
  rmSync(dir, { recursive: true, force: true });
}
{
  const dir = fixture();
  fire(dir, sessionStart);
  fire(dir, write('src/foo.ts'));
  fire(dir, execOk('node scripts/foo.test.mjs'));
  const r = fire(dir, stop);
  check('D4b write followed by a verify run is silent at Stop', !blocked(r) && out(r).trim() === '', `out=${out(r).slice(0, 200)}`);
  rmSync(dir, { recursive: true, force: true });
}
{
  const dir = fixture();
  fire(dir, sessionStart);
  fire(dir, execOk('node scripts/foo.test.mjs'));
  fire(dir, write('src/foo.ts'));
  const r = fire(dir, stop);
  check('D4c a verify run BEFORE the write does not cover it', blocked(r), `out=${out(r).slice(0, 200)}`);
  rmSync(dir, { recursive: true, force: true });
}

// ---- D1 state reset
{
  const dir = fixture();
  fire(dir, sessionStart);
  fire(dir, write('src/foo.ts'));
  fire(dir, sessionStart); // a new session must not inherit the debt
  const r = fire(dir, stop);
  check('D1 SessionStart resets write debt', !blocked(r), `out=${out(r).slice(0, 200)}`);
  rmSync(dir, { recursive: true, force: true });
}

// ---- D2 write classification
{
  const dir = fixture();
  fire(dir, sessionStart);
  fire(dir, write('docs/guide.md'));
  const r = fire(dir, stop);
  check('D2a a docs-only write never triggers the verify gate', !blocked(r), `out=${out(r).slice(0, 200)}`);
  rmSync(dir, { recursive: true, force: true });
}
{
  const dir = fixture();
  fire(dir, sessionStart);
  fire(dir, edit('.devin/state/runtime.json'));
  fire(dir, write('.claude/task-state.json'));
  const r = fire(dir, stop);
  check('D2b bookkeeping writes (task-state, .devin/state) never trigger the gate', !blocked(r), `out=${out(r).slice(0, 200)}`);
  rmSync(dir, { recursive: true, force: true });
}
{
  const dir = fixture();
  fire(dir, sessionStart);
  const failed = { ...write('src/foo.ts'), tool_response: { success: false } };
  fire(dir, failed);
  const r = fire(dir, stop);
  check('D2c a FAILED write invocation records no debt', !blocked(r), `out=${out(r).slice(0, 200)}`);
  rmSync(dir, { recursive: true, force: true });
}

// ---- D3 verify classification
{
  const dir = fixture();
  fire(dir, sessionStart);
  fire(dir, write('src/foo.ts'));
  fire(dir, execOk('ls -la'));
  const r = fire(dir, stop);
  check('D3a a non-verify exec does not clear the debt', blocked(r), `out=${out(r).slice(0, 200)}`);
  rmSync(dir, { recursive: true, force: true });
}
{
  const dir = fixture();
  for (const cmd of ['npm test', 'npx vitest run', 'pytest -q', 'cargo test', 'go test ./...', 'node scripts/x.test.mjs', 'npm run typecheck', 'npm run build']) {
    fire(dir, sessionStart);
    fire(dir, write('src/foo.ts'));
    fire(dir, execOk(cmd));
    const r = fire(dir, stop);
    check(`D3 verify matcher accepts: ${cmd}`, !blocked(r), `out=${out(r).slice(0, 160)}`);
  }
  rmSync(dir, { recursive: true, force: true });
}

// ---- D5/D6 anti-loop
{
  const dir = fixture();
  fire(dir, sessionStart);
  fire(dir, write('src/foo.ts'));
  const r = fire(dir, stopActive);
  check('D5 stop_hook_active never blocks (anti-loop)', !blocked(r), `out=${out(r).slice(0, 200)}`);
  rmSync(dir, { recursive: true, force: true });
}
{
  const dir = fixture();
  fire(dir, sessionStart);
  fire(dir, write('src/foo.ts'));
  const r1 = fire(dir, stop);
  const first = blocked(r1);
  // same fingerprint, no new writes: the continuation turn must not re-block forever
  const r2 = fire(dir, stop);
  check('D6a the same debt fingerprint never blocks twice', first && !blocked(r2), `first=${first} second=${out(r2).slice(0, 160)}`);
  // fresh writes are a fresh fingerprint: blocking resumes, capped
  let blocks = 0;
  for (let i = 0; i < 8; i++) {
    fire(dir, write(`src/f${i}.ts`));
    if (blocked(fire(dir, stop))) blocks += 1;
  }
  check('D6b fresh debt re-blocks but the session cap holds', blocks > 0 && blocks <= 4, `blocks=${blocks}`);
  rmSync(dir, { recursive: true, force: true });
}

// ---- D7-D9 ledger + receipt gates
{
  const dir = fixture();
  // no .trust/progress.txt at all -> the ledger gate cannot apply
  fire(dir, sessionStart);
  fire(dir, write('src/foo.ts'));
  fire(dir, execOk('npm test'));
  const r = fire(dir, stop);
  check('D7a no ledger file means no ledger gate', !blocked(r), `out=${out(r).slice(0, 200)}`);
  rmSync(dir, { recursive: true, force: true });
}
{
  const dir = fixture();
  writeFileSync(join(dir, '.trust', 'progress.txt'), '# ledger\n');
  fire(dir, sessionStart);
  fire(dir, write('src/foo.ts'));
  fire(dir, execOk('npm test'));
  const r = fire(dir, stop);
  check('D7b a ledger untouched since the last write is a ledger block', blocked(r) && /ledger|progress/i.test(out(r)), `out=${out(r).slice(0, 250)}`);
  rmSync(dir, { recursive: true, force: true });
}
{
  const dir = fixture();
  writeFileSync(join(dir, '.trust', 'progress.txt'), '# ledger\n');
  fire(dir, sessionStart);
  fire(dir, write('src/foo.ts'));
  fire(dir, execOk('npm test'));
  // ledger appended through the SHELL, not a write tool — mtime is the ground truth
  appendFileSync(join(dir, '.trust', 'progress.txt'), '\n### entry\n\n#### Receipt\n\n**Verdict** ok\n');
  const r = fire(dir, stop);
  check('D9 shell-appended ledger entries count (mtime ground truth)', !blocked(r), `out=${out(r).slice(0, 200)}`);
  rmSync(dir, { recursive: true, force: true });
}
{
  const dir = fixture();
  writeFileSync(join(dir, '.trust', 'progress.txt'), '# ledger\n');
  fire(dir, sessionStart);
  fire(dir, write('src/foo.ts'));
  fire(dir, execOk('npm test'));
  appendFileSync(join(dir, '.trust', 'progress.txt'), '\n### entry with no receipt block\n');
  const r = fire(dir, stop);
  check('D8a a receipt-less appended entry is a receipt block', blocked(r) && /receipt/i.test(out(r)), `out=${out(r).slice(0, 250)}`);
  rmSync(dir, { recursive: true, force: true });
}
{
  const dir = fixture();
  // a receipt-less entry written BEFORE the session must never block it
  writeFileSync(join(dir, '.trust', 'progress.txt'), '# ledger\n\n### old entry, no receipt\n');
  fire(dir, sessionStart);
  fire(dir, write('src/foo.ts'));
  fire(dir, execOk('npm test'));
  appendFileSync(join(dir, '.trust', 'progress.txt'), '\n### this session\n\n#### Receipt\n\n**Verdict** ok\n');
  const r = fire(dir, stop);
  check('D8b receipt grading covers only the region appended this session', !blocked(r), `out=${out(r).slice(0, 200)}`);
  rmSync(dir, { recursive: true, force: true });
}

// ---- D10 fail-open
{
  const dir = fixture();
  const r1 = spawnSync(process.execPath, [GATE], { input: 'not json{', cwd: dir, encoding: 'utf8', timeout: 15000, env: { ...process.env, DEVIN_PROJECT_DIR: dir } });
  check('D10a malformed stdin exits 0 silent', r1.status === 0 && out(r1).trim() === '', `status=${r1.status} out=${out(r1).slice(0, 120)}`);
  const r2 = fire(dir, { hook_event_name: 'Stop' }, { TNA_DONE_GATE_STATE: join(dir, 'nowrite', 'x', 'state.json').replace(/\\/g, '/') });
  check('D10b an unwritable state path never blocks or crashes', r2.status === 0, `status=${r2.status}`);
  rmSync(dir, { recursive: true, force: true });
}

// ---- D11 e2e through the devin adapter target
{
  const dir = fixture();
  const run = (payload) => spawnSync(process.execPath, [ADAPTER, 'done-gate'], {
    input: JSON.stringify(payload), cwd: dir, encoding: 'utf8', timeout: 20000,
    env: { ...process.env, DEVIN_PROJECT_DIR: dir },
  });
  run(sessionStart);
  run(write('src/foo.ts'));
  const r = run(stop);
  check('D11 the adapter routes the done-gate target and blocks unverified work',
    blocked(r), `status=${r.status} out=${out(r).slice(0, 200)} err=${String(r.stderr ?? '').slice(0, 160)}`);
  rmSync(dir, { recursive: true, force: true });
}


// ---- D12 opening-time obligation (F1/F24): operational units — shell-only
// install/config/audit work — leave no write-tool trace, so write-detection
// never engages and the session closes with no receipt obligation at all
// (measured on devin 2026-12-15; master's memory was the only backstop). The
// mandatory-gate classification already runs at UserPromptSubmit — the unit
// OPENS there — so gate-hook stamps the obligation into this state file and
// Stop demands the close regardless of write-detection.
function stampObligation(dir, extra = {}) {
  const statePath = join(dir, '.trust', 'done-gate-devin.json');
  let s = {};
  try { s = JSON.parse(readFileSync(statePath, 'utf8')); } catch { /* blank */ }
  writeFileSync(statePath, JSON.stringify({ ...s, obligationTs: Date.now(), obligationDomains: ['root-cause'], ...extra }));
}
{
  const dir = fixture();
  writeFileSync(join(dir, '.trust', 'progress.txt'), '# ledger\n');
  fire(dir, sessionStart);
  stampObligation(dir);
  const r = fire(dir, stop);
  check('D12a a stamped obligation with zero writes still blocks at Stop (the F1 hole closed)',
    blocked(r) && /receipt/i.test(out(r)), `out=${out(r).slice(0, 250)}`);
  rmSync(dir, { recursive: true, force: true });
}
{
  const dir = fixture();
  writeFileSync(join(dir, '.trust', 'progress.txt'), '# ledger\n');
  fire(dir, sessionStart);
  stampObligation(dir);
  appendFileSync(join(dir, '.trust', 'progress.txt'), '\n### audit entry\n\n#### Receipt\n\n**Verdict** ok\n');
  const r = fire(dir, stop);
  check('D12b the obligation is satisfied by a session receipt — no writes needed', !blocked(r), `out=${out(r).slice(0, 200)}`);
  rmSync(dir, { recursive: true, force: true });
}
{
  const dir = fixture();
  writeFileSync(join(dir, '.trust', 'progress.txt'), '# ledger\n');
  fire(dir, sessionStart);
  const r = fire(dir, stop);
  check('D12c no obligation and no writes stays open (status quo preserved)', !blocked(r), `out=${out(r).slice(0, 200)}`);
  rmSync(dir, { recursive: true, force: true });
}
{
  const dir = fixture();
  // no ledger file at all — a project without one is never told to keep one
  fire(dir, sessionStart);
  stampObligation(dir);
  const r = fire(dir, stop);
  check('D12d obligation never demands a ledger in a project that has none', !blocked(r), `out=${out(r).slice(0, 200)}`);
  rmSync(dir, { recursive: true, force: true });
}
{
  const dir = fixture();
  writeFileSync(join(dir, '.trust', 'progress.txt'), '# ledger\n');
  fire(dir, sessionStart);
  stampObligation(dir, { obligationTs: 1000 });
  fire(dir, stop); // correction fires once
  const r2 = fire(dir, stop);
  check('D12e the same obligation never blocks twice (anti-loop)', !blocked(r2), `out=${out(r2).slice(0, 200)}`);
  stampObligation(dir, { obligationTs: 2000 });
  const r3 = fire(dir, stop);
  check('D12f a NEW obligation re-arms the demand', blocked(r3), `out=${out(r3).slice(0, 200)}`);
  rmSync(dir, { recursive: true, force: true });
}

console.log(failures === 0 ? '\nALL EXPECTATIONS HOLD' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
