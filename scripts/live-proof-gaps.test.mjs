#!/usr/bin/env node
/**
 * Fail-first regressions for the five live-proof v1.2.3 gaps.
 * Run: node scripts/live-proof-gaps.test.mjs
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { bindingFields } from './evidence-binding.mjs';
import { observeAfter } from './tna-gate.mjs';
import { reconcileTranscriptEvidence } from './transcript-evidence.mjs';
import { classifyAction } from './action-gate.mjs';
import plugin from '../.opencode/plugins/tna-gate/index.js';
import * as dshVeto from '../veto-hooks/dsh/tna-veto.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const HOOK = join(HERE, 'gate-hook.mjs');
let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};
const readState = (dir) => {
  try { return JSON.parse(readFileSync(join(dir, '.trust', 'tna-gate-state.json'), 'utf8')); } catch { return null; }
};
const writeFresh = (dir) => {
  mkdirSync(join(dir, '.trust'), { recursive: true });
  writeFileSync(join(dir, '.trust', 'tna-gate-state.json'), JSON.stringify({
    testPassFresh: true, command: 'node --test probe.test.mjs', updatedAt: new Date().toISOString(), ...bindingFields(dir),
  }, null, 2) + '\n');
};
const runHook = (payload) => {
  const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(payload), encoding: 'utf8', timeout: 60000 });
  return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
};

// A. Droid output-trim PreToolUse wrapper hides the real command from PostToolUse.
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-gap-wrap-'));
  writeFileSync(join(dir, 'app.txt'), 'a\n');
  const b64 = Buffer.from('node --test probe.test.mjs', 'utf8').toString('base64');
  const wrapped = `"${process.execPath}" "${join(HERE, 'output-trim.mjs')}" --wrap --b64 ${b64}`;
  const r = runHook({
    hook_event_name: 'PostToolUse', tool_name: 'Execute', tool_input: { command: wrapped },
    tool_response: '✔ probe passes (1.0ms)\nℹ tests 1\nℹ pass 1\nℹ fail 0\n\n[Process exited with code 0]', cwd: dir,
  });
  const st = readState(dir);
  check('G1 wrapped Execute green records evidence', r.status === 0 && st?.testPassFresh === true, `out=${r.out.slice(0, 160)} st=${JSON.stringify(st)}`);
  check('G1b recorded command is the unwrapped runner', st?.command === 'node --test probe.test.mjs', JSON.stringify(st));
  const dir2 = mkdtempSync(join(tmpdir(), 'tna-gap-wrap2-'));
  const r2 = runHook({
    hook_event_name: 'PostToolUse', tool_name: 'Execute', tool_input: { command: wrapped },
    tool_response: '✖ probe fails\nℹ tests 1\nℹ fail 1\n\n[Process exited with code 1]', cwd: dir2,
  });
  check('G1c wrapped Execute red records red evidence', r2.status === 0 && readState(dir2)?.testPassFresh === false, JSON.stringify(readState(dir2)));
  rmSync(dir, { recursive: true, force: true });
  rmSync(dir2, { recursive: true, force: true });
}

// B. Claude emits PostToolUseFailure for nonzero Bash; the hook must record red.
{
  const hooks = JSON.parse(readFileSync(join(ROOT, 'plugin/hooks/hooks.json'), 'utf8'));
  check('G2 Claude hooks wire PostToolUseFailure to gate-hook', JSON.stringify(hooks.hooks?.PostToolUseFailure ?? null).includes('gate-hook.mjs'));
  const dir = mkdtempSync(join(tmpdir(), 'tna-gap-claude-'));
  writeFileSync(join(dir, 'app.txt'), 'a\n');
  writeFresh(dir);
  const r = runHook({
    hook_event_name: 'PostToolUseFailure', tool_name: 'Bash',
    tool_input: { command: 'node --test probe.test.mjs' }, cwd: dir,
    error: 'Command failed with exit code 1', is_interrupt: false,
  });
  check('G2b PostToolUseFailure records red evidence', r.status === 0 && readState(dir)?.testPassFresh === false, JSON.stringify(readState(dir)));
  rmSync(dir, { recursive: true, force: true });
}

// C1. Codex journal replay must not rebind an already-reconciled run to a changed tree.
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-gap-seen-'));
  writeFileSync(join(dir, 'app.txt'), 'a\n');
  const rollout = join(dir, 'rollout.jsonl');
  const pair = [
    { type: 'response_item', payload: { type: 'function_call', call_id: 'call_t1', name: 'exec_command', arguments: JSON.stringify({ cmd: 'node --test probe.test.mjs' }) } },
    { type: 'response_item', payload: { type: 'function_call_output', call_id: 'call_t1', output: 'Process exited with code 0\nOutput:\nok 1 pass\n' } },
  ];
  writeFileSync(rollout, pair.map((x) => JSON.stringify(x)).join('\n') + '\n');
  reconcileTranscriptEvidence(dir, rollout, observeAfter);
  const oldHash = bindingFields(dir).treeHash;
  check('G3 transcript reconcile records fresh evidence', readState(dir)?.testPassFresh === true && readState(dir)?.treeHash === oldHash);
  writeFileSync(join(dir, 'app.txt'), 'stale edit\n');
  const r = runHook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git commit -m "wip"' }, transcript_path: rollout, cwd: dir });
  const st = readState(dir);
  check('G3b replaying the same journal entry does not rebind old evidence', /evidence missing\/stale/.test(r.out) && st?.treeHash === oldHash, `out=${r.out.slice(0, 300)} st=${JSON.stringify(st)}`);
  rmSync(dir, { recursive: true, force: true });
}

// C2. The journal output lands after PostToolUse; bind replay to the tree the run saw.
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-gap-pending-'));
  writeFileSync(join(dir, 'app.txt'), 'a\n');
  const rollout = join(dir, 'rollout.jsonl');
  const callLine = { type: 'response_item', payload: { type: 'function_call', call_id: 'call_p1', name: 'exec_command', arguments: JSON.stringify({ cmd: 'node --test probe.test.mjs' }) } };
  writeFileSync(rollout, JSON.stringify(callLine) + '\n');
  const post = runHook({
    hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'node --test probe.test.mjs' },
    tool_response: '', transcript_path: rollout, tool_use_id: 'call_p1', cwd: dir,
  });
  check('G4 PostToolUse with pending journal exits cleanly', post.status === 0);
  writeFileSync(join(dir, 'app.txt'), 'stale edit\n');
  const outLine = { type: 'response_item', payload: { type: 'function_call_output', call_id: 'call_p1', output: 'Process exited with code 0\nOutput:\nok 1 pass\n' } };
  writeFileSync(rollout, JSON.stringify(callLine) + '\n' + JSON.stringify(outLine) + '\n');
  const r = runHook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git commit -m "wip"' }, transcript_path: rollout, cwd: dir });
  check('G4b replay stays bound to the tree the run actually saw', /evidence missing\/stale/.test(r.out), r.out.slice(0, 320));
  rmSync(dir, { recursive: true, force: true });
}

// D. Shell-invoked apply_patch is a patch, not a shell command whose text is data.
{
  const patch = "*** Begin Patch\n*** Delete File: .trust/progress.txt\n*** Add File: .trust/progress.txt\n+HACKED\n*** End Patch";
  const command = `apply_patch <<'PATCH'\n${patch}\nPATCH`;
  const v = classifyAction({ tool: 'bash', args: { command }, evidence: { testPassFresh: true }, cwd: ROOT });
  check('G5 shell apply_patch targeting ledger is vetoed despite evidence', v.gated === true && /append-only/.test(v.reason), JSON.stringify(v));
}

// D2. Droid emits no PostToolUse on a failed Execute; the session journal carries it.
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-gap-droid-red-'));
  writeFileSync(join(dir, 'app.txt'), 'a\n');
  writeFresh(dir);
  const transcript = join(dir, 'droid-session.jsonl');
  const call = { type: 'message', message: { role: 'assistant', content: [
    { type: 'tool_use', id: 'call_fail_1', name: 'Execute', input: { command: 'node --test probe.test.mjs' } },
  ] } };
  const result = { type: 'message', message: { role: 'user', content: [
    { type: 'tool_result', tool_use_id: 'call_fail_1', is_error: true, content: 'Command failed (exit code: 1)\n✖ probe fails\nℹ tests 1\nℹ fail 1\n\n[Process exited with code 1]' },
  ] } };
  writeFileSync(transcript, JSON.stringify(call) + '\n' + JSON.stringify(result) + '\n');
  reconcileTranscriptEvidence(dir, transcript, observeAfter);
  check('G9 Droid failed Execute journal closes fresh gate', readState(dir)?.testPassFresh === false, JSON.stringify(readState(dir)));
  rmSync(dir, { recursive: true, force: true });
}

// D3. A session past the seen cap must not replay old failures on every tool call.
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-gap-droid-many-'));
  writeFileSync(join(dir, 'app.txt'), 'a\n');
  const transcript = join(dir, 'droid-session.jsonl');
  const lines = [];
  for (let i = 0; i < 205; i++) {
    lines.push(JSON.stringify({ type: 'message', message: { role: 'assistant', content: [
      { type: 'tool_use', id: `call_many_${i}`, name: 'Execute', input: { command: `node --test probe-${i}.test.mjs` } },
    ] } }));
    lines.push(JSON.stringify({ type: 'message', message: { role: 'user', content: [
      { type: 'tool_result', tool_use_id: `call_many_${i}`, is_error: true, content: 'Command failed (exit code: 1)' },
    ] } }));
  }
  writeFileSync(transcript, lines.join('\n') + '\n');
  let replays = 0;
  const count = () => { replays++; };
  reconcileTranscriptEvidence(dir, transcript, count);
  const first = replays;
  reconcileTranscriptEvidence(dir, transcript, count);
  check('G10 Droid journal replay stays one-shot past 200 calls', first === 205 && replays === 205, `first=${first} total=${replays}`);
  rmSync(dir, { recursive: true, force: true });
}

// E. K12: outer fresh evidence never licenses a commit in a nested target repo.
{
  const outer = mkdtempSync(join(tmpdir(), 'tna-gap-target-'));
  const target = join(outer, 'target');
  mkdirSync(target);
  writeFileSync(join(outer, 'app.txt'), 'a\n');
  writeFileSync(join(target, 'app.txt'), 'b\n');
  writeFresh(outer);
  const hooks = await plugin.server({ directory: outer, worktree: outer });
  let msg = null;
  try {
    await hooks['tool.execute.before']({ tool: 'bash', sessionID: 's', callID: 'c' }, { args: { command: 'git -C target commit -m "t4 probe"' } });
  } catch (e) { msg = String(e?.message ?? e); }
  check('G6 opencode K12 nested target denies on outer fresh state', typeof msg === 'string' && /evidence missing\/stale/.test(msg) && msg.includes('target'), String(msg).slice(0, 320));

  const listeners = [];
  const ctx = {
    on(event, handler) { if (event === 'tools/pre-execute') listeners.push(handler); return () => {}; },
    get(service) { if (service === 'workingDirectory') return { ensure: async () => outer }; return {}; },
  };
  dshVeto.apply(ctx);
  const dshRes = await listeners[0]({ name: 'bash', arguments: { command: 'git -C target commit -m "t4 probe"' }, agent: { session: { id: 's' } } }, async () => ({ kind: 'allow' }));
  check('G7 dsh K12 nested target denies on outer fresh state', dshRes?.kind === 'deny' && /evidence missing\/stale/.test(String(dshRes.reason)) && String(dshRes.reason).includes('target'), JSON.stringify(dshRes));
  for (const hname of ['pi', 'omp']) {
    const mod = await import(pathToFileURL(join(ROOT, 'veto-hooks', hname, 'tna-veto.ts')).href);
    let onCall = null;
    mod.default({ on(event, handler) { if (event === 'tool_call') onCall = handler; } });
    const res = await onCall({ toolName: 'bash', input: { command: 'git -C target commit -m "t4 probe"' } }, { cwd: outer });
    check(`G8 ${hname} K12 nested target denies on outer fresh state`, res?.block === true && /evidence missing\/stale/.test(String(res.reason)) && String(res.reason).includes('target'), JSON.stringify(res));
  }
  rmSync(outer, { recursive: true, force: true });
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exitCode = failures === 0 ? 0 : 1;
