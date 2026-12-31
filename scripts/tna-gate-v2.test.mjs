#!/usr/bin/env node
/**
 * Fail-first pins for the opencode stable-line veto adapter (F9 port, 2026-12-15).
 *
 * Zero dependencies (node builtins only). Run: node scripts/tna-gate-v2.test.mjs
 * Exit 0 = all expectations hold. Exit 1 = adapter or contract drift.
 *
 * Seam: .opencode/plugins/tna-gate/index.js — the REAL stable API of opencode
 * 1.19.6 (the only npm line): `export default { id, server }` where
 * server(input: PluginInput) returns a Hooks object. Pins drive the hooks with
 * the source-verified shapes (sst/opencode v1.19.6):
 *   - "tool.execute.before"(input{tool,sessionID,callID}, output{args}) — deny by throw
 *   - "tool.execute.after"(input{tool,sessionID,callID,args}, output{title,output,metadata})
 *   - "chat.message"(input, output{message,parts}) — text parts mutable
 *   - "experimental.chat.system.transform"(input, output{system[]})
 *   - "experimental.session.compacting"(input, output{context[]})
 * Fixtures use real temp dirs for state — never the repo's own .trust/.
 * Expected verdicts are hand-written literals from the intent, never from
 * running the code.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import plugin from '../.opencode/plugins/tna-gate/index.js';
import { observeAfter } from './tna-gate.mjs';
import { gitSpawn } from './test-fixtures/hermetic-git.mjs';

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};
const freshDir = () => mkdtempSync(join(tmpdir(), 'tna-gate-stable-'));

const serverHooks = async (directory) => {
  const hooks = await plugin.server({ directory, worktree: directory });
  return hooks;
};

const throwsWith = async (fn) => {
  try { await fn(); } catch (e) { return String(e?.message ?? e); }
  return null;
};

// ---- A. stable plugin shape (F9: the real 1.19.6 contract) ----
{
  check('A1 plugin has a stable id', plugin?.id === 'tna-gate', String(plugin?.id));
  check('A2 plugin exposes an async server function (NOT beta setup)',
    typeof plugin?.server === 'function' && typeof plugin?.setup !== 'function',
    `server=${typeof plugin?.server} setup=${typeof plugin?.setup}`);
}

// ---- B. veto over the stable two-argument hook ----
{
  const dir = freshDir();
  const hooks = await serverHooks(dir);
  check('B0 server returns tool.execute.before', typeof hooks['tool.execute.before'] === 'function');
  const deny = await throwsWith(() => hooks['tool.execute.before'](
    { tool: 'bash', sessionID: 's', callID: 'c1' },
    { args: { command: 'git commit -m "feat: x"' } },
  ));
  check('B1 commit with no state file THROWS', typeof deny === 'string' && deny.length > 0, String(deny));
  check('B2 the denial names the missing evidence only (not a silent block)',
    typeof deny === 'string' && /evidence/i.test(deny) && !/sign-off|approval/i.test(deny), String(deny));
}

// ---- B3. The denial carries no ownership-consent or approval cue ----
{
  const dir = freshDir();
  gitSpawn(['init'], { cwd: dir });
  gitSpawn(['config', 'user.email', 'test@example.com'], { cwd: dir });
  gitSpawn(['config', 'user.name', 'Test'], { cwd: dir });
  writeFileSync(join(dir, 'f.txt'), 'one\n');
  gitSpawn(['add', 'f.txt'], { cwd: dir });
  const hooks = await serverHooks(dir);
  const deny = await throwsWith(() => hooks['tool.execute.before'](
    { tool: 'bash', sessionID: 's', callID: 'c1b' },
    { args: { command: 'git commit -m "feat: x"' } },
  ));
  check('B3 the denial names evidence and carries no approval cue',
    typeof deny === 'string'
      && /evidence/i.test(deny)
      && !/owner consent|sign-off|approval|Setujui/i.test(deny), String(deny));
  rmSync(dir, { recursive: true, force: true });
}

// ---- C. fresh pass opens the gate ----
{
  const dir = freshDir();
  await observeAfter(dir, { tool: 'bash', sessionID: 's', args: { command: 'node scripts/x.test.mjs' } }, { title: '', output: 'ALL PASS', metadata: { error: false } });
  const hooks = await serverHooks(dir);
  let threw = null;
  try {
    await hooks['tool.execute.before']({ tool: 'bash', sessionID: 's', callID: 'c2' }, { args: { command: 'git commit -m "feat: x"' } });
  } catch (e) { threw = e; }
  check('C1 commit after a passing test run does NOT throw (no approval artifact)', threw === null, String(threw?.message ?? threw));
}

// ---- D. fail-open preserved — non-irreversible tools never deny ----
{
  const dir = freshDir();
  const hooks = await serverHooks(dir);
  let threw = null;
  try {
    await hooks['tool.execute.before']({ tool: 'read', sessionID: 's', callID: 'c3' }, { args: { filePath: 'docs/x.md' } });
  } catch (e) { threw = e; }
  check('D1 read with empty state does NOT throw', threw === null, String(threw?.message ?? threw));
}

// ---- E. denial persists to the FS log (in-process writes persist on stable) ----
{
  const dir = freshDir();
  const hooks = await serverHooks(dir);
  await throwsWith(() => hooks['tool.execute.before'](
    { tool: 'bash', sessionID: 's', callID: 'c4' },
    { args: { command: 'git commit -m "feat: x"' } },
  ));
  const { existsSync, readFileSync } = await import('node:fs');
  const logPath = join(dir, '.trust', 'tna-gate-log.jsonl');
  const lines = existsSync(logPath) ? readFileSync(logPath, 'utf8').trim().split('\n').filter(Boolean) : [];
  check('E1 the denial is logged to the FS veto log',
    lines.length === 1 && /git commit/.test(lines[0]), `${lines.length} lines`);
}

// ---- F. execute.after records test evidence from metadata.exit (stable shape) ----
{
  const dir = freshDir();
  const hooks = await serverHooks(dir);
  check('F0 server returns tool.execute.after', typeof hooks['tool.execute.after'] === 'function');
  await hooks['tool.execute.after'](
    { tool: 'bash', sessionID: 's', callID: 'c5', args: { command: 'node scripts/x.test.mjs' } },
    { title: 'node scripts/x.test.mjs', output: 'ALL PASS', metadata: { exit: 0 } },
  );
  let threw = null;
  try {
    await hooks['tool.execute.before']({ tool: 'bash', sessionID: 's', callID: 'c6' }, { args: { command: 'git commit -m "feat: x"' } });
  } catch (e) { threw = e; }
  check('F1 commit after a recorded passing test run does NOT throw (no approval artifact)', threw === null, String(threw?.message ?? threw));
}
{
  const dir = freshDir();
  const hooks = await serverHooks(dir);
  await hooks['tool.execute.after'](
    { tool: 'bash', sessionID: 's', callID: 'c7', args: { command: 'node scripts/x.test.mjs' } },
    { title: 'x', output: 'FAIL', metadata: { exit: 1 } },
  );
  const deny = await throwsWith(() => hooks['tool.execute.before'](
    { tool: 'bash', sessionID: 's', callID: 'c8' },
    { args: { command: 'git commit -m "feat: x"' } },
  ));
  check('F2 commit after a recorded FAILING test run THROWS', typeof deny === 'string', String(deny));
}
{
  // K9: a recorded pass older than the freshness window is not evidence;
  // re-running the test restores the allow.
  const dir = freshDir();
  mkdirSync(join(dir, '.trust'), { recursive: true });
  writeFileSync(join(dir, '.trust', 'tna-gate-state.json'), JSON.stringify({
    testPassFresh: true,
    command: 'node scripts/x.test.mjs',
    updatedAt: new Date(Date.now() - 40 * 60 * 1000).toISOString(),
  }));
  const hooks = await serverHooks(dir);
  const staleDeny = await throwsWith(() => hooks['tool.execute.before'](
    { tool: 'bash', sessionID: 's', callID: 'c8b' },
    { args: { command: 'git commit -m "feat: x"' } },
  ));
  check('F2b commit with stale test evidence THROWS',
    typeof staleDeny === 'string' && /evidence/i.test(staleDeny), String(staleDeny));
  await hooks['tool.execute.after'](
    { tool: 'bash', sessionID: 's', callID: 'c8c', args: { command: 'node scripts/x.test.mjs' } },
    { title: 'node scripts/x.test.mjs', output: 'ALL PASS', metadata: { exit: 0 } },
  );
  const reRun = await throwsWith(() => hooks['tool.execute.before'](
    { tool: 'bash', sessionID: 's', callID: 'c8d' },
    { args: { command: 'git commit -m "feat: x"' } },
  ));
  check('F2c re-running the test opens the commit again', reRun === null, String(reRun));
}
{
  const dir = freshDir();
  const hooks = await serverHooks(dir);
  await hooks['tool.execute.after'](
    { tool: 'bash', sessionID: 's', callID: 'c9', args: { command: 'git status --short' } },
    { title: 'x', output: '', metadata: { exit: 0 } },
  );
  const deny = await throwsWith(() => hooks['tool.execute.before'](
    { tool: 'bash', sessionID: 's', callID: 'c10' },
    { args: { command: 'git commit -m "feat: x"' } },
  ));
  check('F3 non-test commands record nothing (gate stays closed)', typeof deny === 'string', String(deny));
}

// ---- G. prompt seam: chat.message mutates the first text part ----
{
  const dir = freshDir();
  const hooks = await serverHooks(dir);
  check('G0 server returns chat.message', typeof hooks['chat.message'] === 'function');
  const parts = [{ type: 'text', text: 'fix the broken test' }];
  await hooks['chat.message']({ sessionID: 's' }, { message: {}, parts });
  check('G1 mandatory-domain prompt carries the decoration',
    parts[0].text.length > 'fix the broken test'.length, `${parts[0].text.length} chars`);
}
{
  const dir = freshDir();
  const hooks = await serverHooks(dir);
  const parts = [{ type: 'text', text: 'what time is it in Tokyo' }];
  await hooks['chat.message']({ sessionID: 's' }, { message: {}, parts });
  check('G2 fast-class question is not decorated',
    parts[0].text === 'what time is it in Tokyo', `${parts[0].text.length} chars`);
}

// ---- R. roast-first churn-source gate before the evidence veto ----
{
  const dir = freshDir();
  const { mkdirSync, writeFileSync, existsSync, readFileSync } = await import('node:fs');
  const { gitSpawn } = await import('./test-fixtures/hermetic-git.mjs');
  for (const args of [['init', '-q'], ['config', 'user.email', 't@t'], ['config', 'user.name', 't']]) gitSpawn(args, { cwd: dir });
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'src', 'churny.js'), 'export const x = 1;\n');
  gitSpawn(['add', 'src/churny.js'], { cwd: dir });
  mkdirSync(join(dir, '.trust'), { recursive: true });
  writeFileSync(join(dir, '.trust', 'roast-first.json'), JSON.stringify({ churnSources: ['src/**'] }));

  const hooks = await serverHooks(dir);
  const first = await throwsWith(() => hooks['tool.execute.before'](
    { tool: 'bash', sessionID: 's-roast', callID: 'r1' },
    { args: { command: 'git commit -m "feat: churn"' } },
  ));
  check('R1 first commit touching a churn source throws roast-first',
    typeof first === 'string' && first.includes('[tna-gate] roast-first:'), String(first));

  const logPath = join(dir, '.trust', 'tna-gate-log.jsonl');
  const entries = existsSync(logPath)
    ? readFileSync(logPath, 'utf8').trim().split('\n').filter(Boolean).map((line) => { try { return JSON.parse(line); } catch { return {}; } })
    : [];
  check('R2 roast-first denial is logged with its own harness name',
    entries.some((entry) => entry.harness === 'opencode-stable-roast-first'), JSON.stringify(entries).slice(0, 300));

  const retry = await throwsWith(() => hooks['tool.execute.before'](
    { tool: 'bash', sessionID: 's-roast', callID: 'r2' },
    { args: { command: 'git commit -m "feat: churn"' } },
  ));
  check('R3 identical retry passes roast-first and reaches the evidence gate',
    typeof retry === 'string' && !retry.includes('roast-first') && /evidence/i.test(retry), String(retry));

  const st = join(dir, '.trust', 'roast-first-state.json');
  rmSync(st, { force: true }); mkdirSync(st);
  const u = await throwsWith(() => hooks['tool.execute.before']({ tool: 'bash', callID: 'r4' }, { args: { command: 'git commit -m x' } }));
  check('R4 state denied', typeof u === 'string' && /roast-first:.*state/i.test(u));
}

// ---- I. session-start resume brief injection ----
{
  const dir = freshDir();
  const { mkdirSync, writeFileSync } = await import('node:fs');
  mkdirSync(join(dir, '.trust'), { recursive: true });
  writeFileSync(join(dir, 'AGENTS.md'), 'Iron Laws test fixture\n');
  writeFileSync(join(dir, 'WORKFLOW.md'), 'workflow fixture\n');
  writeFileSync(join(dir, '.trust', 'progress.txt'), [
    '## 2026-12-15 — older entry',
    '',
    '**Next**',
    'old next step',
    '',
    '## 2026-12-16 — opencode parity ticket',
    '',
    '#### Receipt',
    '',
    '**Open**',
    'docs contract still unchecked',
    '',
    '**Next**',
    'wire roast-first and the resume brief',
    '',
  ].join('\n'));
  const hooks = await serverHooks(dir);
  const sys = { system: ['base system prompt'] };
  await hooks['experimental.chat.system.transform']({ sessionID: 's-resume' }, sys);
  const brief = sys.system.find((entry) => typeof entry === 'string' && entry.includes('RESUME BRIEF')) ?? '';
  check('I1 session start injects a resume brief when the ledger exists', brief.length > 0, JSON.stringify(sys.system).slice(0, 300));
  check('I2 resume brief carries the newest ledger title',
    brief.includes('## 2026-12-16 — opencode parity ticket'), brief.slice(0, 240));
  check('I3 resume brief carries the newest Next pointer',
    /Next:/.test(brief) && brief.includes('wire roast-first and the resume brief'), brief.slice(0, 320));
}
{
  const dir = freshDir();
  const { writeFileSync } = await import('node:fs');
  writeFileSync(join(dir, 'AGENTS.md'), 'Iron Laws test fixture\n');
  writeFileSync(join(dir, 'WORKFLOW.md'), 'workflow fixture\n');
  const hooks = await serverHooks(dir);
  const sys = { system: ['base system prompt'] };
  let threw = null;
  try {
    await hooks['experimental.chat.system.transform']({ sessionID: 's-no-ledger' }, sys);
  } catch (e) { threw = e; }
  check('I4 missing ledger does not break system transform', threw === null, String(threw?.message ?? threw));
  check('I5 missing ledger adds no resume brief',
    !sys.system.some((entry) => typeof entry === 'string' && entry.includes('RESUME BRIEF')), JSON.stringify(sys.system).slice(0, 300));
}

// ---- H. floor injection + compaction reinjection ----
{
  const dir = freshDir();
  const { writeFileSync } = await import('node:fs');
  writeFileSync(join(dir, 'AGENTS.md'), 'Iron Laws test fixture\n');
  writeFileSync(join(dir, 'WORKFLOW.md'), 'workflow fixture\n');
  const hooks = await serverHooks(dir);
  check('H0 server returns the system transform', typeof hooks['experimental.chat.system.transform'] === 'function');
  const sys = { system: ['base system prompt'] };
  await hooks['experimental.chat.system.transform']({ sessionID: 's-floor' }, sys);
  check('H1 floor is appended to system output', sys.system.length === 2, `${sys.system.length} entries`);
  check('H2 floor is not duplicated for the same session', await (async () => {
    await hooks['experimental.chat.system.transform']({ sessionID: 's-floor' }, sys);
    return sys.system.length === 2;
  })(), `${sys.system.length} entries`);
  const ctx = { context: ['summary so far'] };
  await hooks['experimental.session.compacting']({ sessionID: 's-floor' }, ctx);
  check('H3 compaction context gains the floor', ctx.context.length === 2, `${ctx.context.length} entries`);
}

// ---- H4. A router that MENTIONS the Iron Laws does not suppress the floor ----
// Measured 2026-12-25 on opencode 1.19.6: the floor guard tested the phrase
// "Iron Laws" against every system entry, and opencode injects the project's own
// AGENTS.md — a file that names the Iron Laws — as one of those entries. The
// guard therefore declared the floor present and never appended it, so the law
// text stayed on disk. The guard must recognise the floor itself, not the word.
{
  const dir = freshDir();
  const { writeFileSync } = await import('node:fs');
  writeFileSync(join(dir, 'AGENTS.md'), 'Iron Laws are quoted in WORKFLOW.md\n');
  writeFileSync(join(dir, 'WORKFLOW.md'), [
    '3. **The four Iron Laws**:',
    '   - No acting until the user confirms shared understanding.',
    '   - No production code without a failing test first.',
    '   - No completion claims without fresh verification evidence.',
    '   - No expensive, irreversible, or shared-system action without the user\'s explicit sign-off.',
    '',
  ].join('\n'));
  const hooks = await serverHooks(dir);
  const sys = { system: ['# AGENTS.md\nIron Laws are quoted in WORKFLOW.md'] };
  await hooks['experimental.chat.system.transform']({ sessionID: 's-agents-md' }, sys);
  check('H4 a system entry that only mentions Iron Laws does not suppress the floor',
    sys.system.length === 2, `${sys.system.length} entries`);
  check('H5 the appended entry really carries the law text',
    sys.system.some((entry) => typeof entry === 'string' && entry.includes('No acting until the user confirms shared understanding')),
    JSON.stringify(sys.system).slice(0, 200));
}

// ---- H6. Every prompt of the session gets the floor, not just the first ----
// Measured 2026-12-25 on opencode 1.19.6: the session issues the system
// transform twice — first for the title generator, then for the agent's own
// prompt. The floor landed in the throwaway title context, and the per-session
// "already floored" memo then suppressed it on the real one, so the agent ran
// with no law text at all. The guard is the floor's own content, not a session
// flag: a second prompt that does not carry the floor still receives it.
{
  const dir = freshDir();
  const { writeFileSync } = await import('node:fs');
  writeFileSync(join(dir, 'WORKFLOW.md'), [
    '3. **The four Iron Laws**:',
    '   - No acting until the user confirms shared understanding.',
    '   - No production code without a failing test first.',
    '   - No completion claims without fresh verification evidence.',
    '   - No expensive, irreversible, or shared-system action without the user\'s explicit sign-off.',
    '',
  ].join('\n'));
  const hooks = await serverHooks(dir);
  const title = { system: ['You are a title generator.'] };
  await hooks['experimental.chat.system.transform']({ sessionID: 's-twice' }, title);
  const agent = { system: ['You are opencode, an interactive CLI tool.'] };
  await hooks['experimental.chat.system.transform']({ sessionID: 's-twice' }, agent);
  check('H6 the agent prompt also receives the floor',
    agent.system.some((entry) => typeof entry === 'string' && entry.includes('No acting until the user confirms shared understanding')),
    JSON.stringify(agent.system).slice(0, 200));
}

// ---- Q. Enforcement-liveness beacon on session.created (2026-12-22) ----
// OpenCode exposes no SessionStart hook to the plugin; the lifecycle event
// session.created is the session admission point. Write the F26 beacon there.
{
  const { readFileSync: readF } = await import('node:fs');
  const dir = freshDir();
  const hooks = await serverHooks(dir);
  await hooks.event({ event: { type: 'session.created', properties: {} } });
  const beaconPath = join(dir, '.trust', 'tna-enforcement-alive.json');
  let beacon = null;
  try { beacon = JSON.parse(readF(beaconPath, 'utf8')); } catch { /* reported */ }
  check('Q1 session.created writes the enforcement-liveness beacon',
    beacon?.event === 'SessionStart' && typeof beacon?.ts === 'string' && Number.isFinite(Date.parse(beacon.ts)),
    JSON.stringify(beacon));
  const blocked = freshDir();
  const { writeFileSync: writeF } = await import('node:fs');
  writeF(join(blocked, '.trust'), 'not a directory');
  const hb = await serverHooks(blocked);
  let threw = false;
  try { await hb.event({ event: { type: 'session.created', properties: {} } }); } catch { threw = true; }
  check('Q2 an unwritable beacon path never breaks session.created', threw === false);
  rmSync(dir, { recursive: true, force: true });
  rmSync(blocked, { recursive: true, force: true });
}

if (failures) { console.log(`FAIL ${failures} pin(s)`); process.exit(1); }
console.log('ALL PASS');
