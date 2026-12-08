#!/usr/bin/env node
// done-gate-claude.test.mjs — xwf-06 seam tests for the Claude Stop adapter.
import { normalizeTranscript, stopVerdict } from './done-gate-claude.mjs';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

let pass = 0, fail = 0;
const check = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`ok - ${name}`); }
  else { fail++; console.log(`FAIL - ${name} :: ${detail}`); }
};

const userLine = (text) => JSON.stringify({ type: 'user', message: { content: text } });
const asstLine = (blocks) => JSON.stringify({ type: 'assistant', message: { content: blocks } });
const noise = JSON.stringify({ type: 'cost-state', foo: 1 });

// C1 normalization: mixed transcript keeps only user/assistant, tool_use → tool
{
  const t = [noise, userLine('do x'), asstLine([{ type: 'text', text: 'working' }, { type: 'tool_use', name: 'Bash' }])].join('\n');
  const msgs = normalizeTranscript(t);
  check('C1 normalize filters noise and maps tool_use to canonical tool shape',
    msgs.length === 2 && msgs[1].content.some((b) => b.type === 'tool' && b.name === 'bash'),
    JSON.stringify(msgs).slice(0, 200));
}

// C2 claim without evidence → block
{
  const msgs = normalizeTranscript([
    userLine('fix the parser'),
    asstLine([{ type: 'text', text: 'All fixed and done — the parser works now.' }]),
  ].join('\n'));
  const v = stopVerdict(msgs);
  check('C2 completion claim with no evidence-class tool this turn blocks',
    v.allow === false && /verification/i.test(v.reason), JSON.stringify(v));
}

// C3 claim WITH evidence this turn → allow
{
  const msgs = normalizeTranscript([
    userLine('fix the parser'),
    asstLine([{ type: 'tool_use', name: 'Bash' }, { type: 'text', text: 'Done — tests pass.' }]),
  ].join('\n'));
  const v = stopVerdict(msgs);
  check('C3 claim backed by an evidence-class tool this turn allows', v.allow === true, JSON.stringify(v));
}

// C4 no claim → allow even with no tools
{
  const msgs = normalizeTranscript([
    userLine('explain the parser'),
    asstLine([{ type: 'text', text: 'The parser works by recursive descent; here is the detail…' }]),
  ].join('\n'));
  check('C4 no completion claim stays open', stopVerdict(msgs).allow === true);
}

// C5 stop_hook_active → always allow (anti-loop)
{
  const msgs = normalizeTranscript([
    userLine('fix'),
    asstLine([{ type: 'text', text: 'done' }]),
  ].join('\n'));
  check('C5 stop_hook_active never blocks (anti-loop)', stopVerdict(msgs, { stopHookActive: true }).allow === true);
}

// C6 evidence from an EARLIER turn proves nothing
{
  const msgs = normalizeTranscript([
    userLine('run tests'),
    asstLine([{ type: 'tool_use', name: 'Bash' }, { type: 'text', text: 'tests green' }]),
    userLine('now fix it'),
    asstLine([{ type: 'text', text: 'fixed and done' }]),
  ].join('\n'));
  check('C6 evidence from an earlier turn does not satisfy this turn',
    stopVerdict(msgs).allow === false);
}

// C7 end-to-end through the hook binary: deny shape on stdout, exit 0
{
  const d = mkdtempSync(join(tmpdir(), 'tna-claude-'));
  const tp = join(d, 't.jsonl');
  writeFileSync(tp, [userLine('fix it'), asstLine([{ type: 'text', text: 'all done now' }])].join('\n'));
  const r = spawnSync(process.execPath, ['scripts/done-gate-claude.mjs'], {
    input: JSON.stringify({ session_id: 'x', transcript_path: tp, stop_hook_active: false }), encoding: 'utf8',
  });
  let decision = null;
  try { decision = JSON.parse((r.stdout || '').trim()); } catch {}
  check('C7 hook binary emits decision:block as stdout JSON, exit 0',
    r.status === 0 && decision?.decision === 'block' && /verification/i.test(decision.reason ?? ''),
    `status=${r.status} stdout=${(r.stdout || '').slice(0, 120)}`);
  rmSync(d, { recursive: true, force: true });
}

// C8 broken input fails OPEN (nothing on stdout, exit 0)
{
  const r = spawnSync(process.execPath, ['scripts/done-gate-claude.mjs'], { input: 'not json at all', encoding: 'utf8' });
  check('C8 malformed payload fails open', r.status === 0 && !(r.stdout || '').trim(), `status=${r.status}`);
}

console.log(fail ? `${fail} FAILURE(S)` : 'ALL PASS');
process.exit(fail ? 1 : 0);
