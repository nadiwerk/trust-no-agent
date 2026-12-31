#!/usr/bin/env node
// done-gate-claude.test.mjs — xwf-06 seam tests for the Claude Stop adapter.
import { normalizeTranscript, settleVerdict, stopVerdict } from './done-gate-claude.mjs';
import { doneGateVerdict } from './done-gate.mjs';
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
    r.status === 0 && decision?.decision === 'block' && /verification|receipt/i.test(decision.reason ?? ''),
    `status=${r.status} stdout=${(r.stdout || '').slice(0, 120)}`);
  rmSync(d, { recursive: true, force: true });
}

// C8 broken input fails OPEN (nothing on stdout, exit 0)
{
  const r = spawnSync(process.execPath, ['scripts/done-gate-claude.mjs'], { input: 'not json at all', encoding: 'utf8' });
  check('C8 malformed payload fails open', r.status === 0 && !(r.stdout || '').trim(), `status=${r.status}`);
}


// ---- D-series: Droid session JSONL parity (ticket 02, measured Factory shape) ----
const droidUser = (content) => JSON.stringify({ type: 'message', message: { role: 'user', content } });
const droidAsst = (content) => JSON.stringify({ type: 'message', message: { role: 'assistant', content } });
const droidHeader = JSON.stringify({ type: 'session_start', id: 'droid-session' });
const droidText = (text) => [{ type: 'text', text }];

// D1: a Droid completion claim with no Execute call in the turn blocks.
{
  const msgs = normalizeTranscript([
    droidHeader,
    droidUser(droidText('fix the parser')),
    droidAsst(droidText('Done! All fixed.')),
  ].join('\n'));
  const v = stopVerdict(msgs);
  check('D1 droid completion claim without a tool call blocks',
    v.allow === false && /verification/i.test(v.reason), JSON.stringify({ v, msgs }).slice(0, 300));
}

// D2: Execute evidence survives tool_result and empty user carriers — those
// carrier entries are not fresh human turns and must not reset the boundary.
{
  const msgs = normalizeTranscript([
    droidHeader,
    droidUser(droidText('fix the parser')),
    droidAsst([{ type: 'tool_use', name: 'Execute' }]),
    droidUser([{ type: 'tool_result', content: '3 passed' }]),
    droidUser([]),
    droidAsst(droidText('Done! All fixed.')),
  ].join('\n'));
  const v = stopVerdict(msgs);
  check('D2a droid normalization preserves Execute as a tool and skips tool-result user carriers',
    msgs.some((m) => m.type === 'assistant' && m.content?.some((b) => b.type === 'tool' && b.name === 'execute'))
      && msgs.filter((m) => m.type === 'user').length === 1,
    JSON.stringify(msgs));
  check('D2b droid completion claim backed by Execute this turn allows',
    v.allow === true, JSON.stringify(v));
}

// D3: a real text user prompt is a new turn, so earlier Execute evidence no
// longer covers a later completion claim.
{
  const msgs = normalizeTranscript([
    droidHeader,
    droidUser(droidText('run the tests')),
    droidAsst([{ type: 'tool_use', name: 'Execute' }]),
    droidAsst(droidText('tests are green')),
    droidUser(droidText('now fix the failure')),
    droidAsst(droidText('Done! All fixed.')),
  ].join('\n'));
  const v = stopVerdict(msgs);
  check('D3 droid Execute evidence from an earlier human turn does not satisfy the next turn',
    v.allow === false, JSON.stringify({ v, msgs }).slice(0, 300));
}

// D4: the canonical done-gate table recognizes Droid's Execute tool as
// evidence when a consumer uses doneGateVerdict directly.
{
  const v = doneGateVerdict([
    { type: 'user', text: 'fix it' },
    { type: 'assistant', content: [{ type: 'tool', name: 'execute' }] },
    { type: 'assistant', content: [{ type: 'text', text: 'done' }] },
  ]);
  check('D4 canonical doneGateVerdict treats execute as evidence',
    v.claim !== null && v.evidence === true, JSON.stringify(v));
}

// R1: Stop now demands the receipt AND a fresh allowlisted gate, not just any
// evidence tool. These two cases pin the strictness at the real seam.
{
  const msgs = [
    { type: 'user', text: 'finish it' },
    { type: 'assistant', content: [{ type: 'text', text: 'Done — all tests pass.' }] },
  ];
  const v = settleVerdict(msgs, { commandRuns: [{ command: 'node scripts/validate.mjs', ok: true }], cwd: process.cwd() });
  check('S1 a claim with a green gate but no receipt is blocked', v.allow === false && /receipt/.test(v.reason), JSON.stringify(v));
  const receipt = [
    '**✅ DONE R1 — receipt**',
    '**Evidence:** `node scripts/validate.mjs` → 0, this turn',
    '**Open:** none',
    '**Next:** none',
  ].join('\n');
  const ok = settleVerdict([
    { type: 'user', text: 'finish it' },
    { type: 'assistant', content: [{ type: 'text', text: receipt }] },
  ], { commandRuns: [{ command: 'node scripts/validate.mjs', ok: true }], cwd: process.cwd() });
  check('S2 a claim with the receipt and a fresh allowlisted gate is allowed', ok.allow === true, JSON.stringify(ok));
}

// R2: correction state and cap (parity with the devin adapter). One
// correction per debt fingerprint, then allow (anti-loop); cap 4 per session.
{
  const state = { corrected: [], corrections: 0 };
  const noReceipt = [
    { type: 'user', text: 'finish it' },
    { type: 'assistant', content: [{ type: 'text', text: 'Done — all tests pass.' }] },
  ];
  const opts = { commandRuns: [{ command: 'node scripts/validate.mjs', ok: true }], cwd: process.cwd(), state };
  const first = settleVerdict(noReceipt, opts);
  check('R2a first unmet settlement blocks and records a correction fingerprint',
    first.allow === false && state.corrections === 1 && state.corrected.length === 1,
    JSON.stringify({ first, state }));
  const second = settleVerdict(noReceipt, opts);
  check('R2b the same unmet claim is not blocked twice (fingerprint anti-loop)',
    second.allow === true && /anti-loop|already/i.test(second.reason) && state.corrections === 1,
    JSON.stringify({ second, state }));
  const claims = ['fixed', 'shipped', 'complete', 'resolved', 'finished'];
  let last = null;
  for (const claim of claims) {
    last = settleVerdict([
      { type: 'user', text: 'finish it' },
      { type: 'assistant', content: [{ type: 'text', text: `${claim} — all good.` }] },
    ], opts);
  }
  check('R2c the correction cap stops further blocks at 4 per session',
    last.allow === true && state.corrections <= 4,
    JSON.stringify({ last, state }));
}

console.log(fail ? `${fail} FAILURE(S)` : 'ALL PASS');
process.exit(fail ? 1 : 0);
