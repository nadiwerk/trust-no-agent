#!/usr/bin/env node
/**
 * Fail-first test for scripts/settlement.mjs — R1, one completion verdict.
 * Run: node scripts/settlement.test.mjs
 * Exit 0 = all expectations hold.
 *
 * Fixtures are hand-written chat receipts and command runs. The gate allowlist
 * is this checkout's CI allowlist, so `node scripts/validate.mjs` is a real
 * gate, not a test-only string.
 */
import { commandRunsFromMessages, commandRunsFromTranscript, evaluateSettlement, parseSettlementReceipt } from './settlement.mjs';

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

const ROOT = process.cwd();
const green = [{ command: 'node scripts/validate.mjs', ok: true }];
const red = [{ command: 'node scripts/validate.mjs', ok: false }];
const receipt = (extra = '', command = 'node scripts/validate.mjs') => [
  '**✅ DONE R1 — settlement receipt**',
  `**Evidence:** \`${command}\` → 0, this turn`,
  '**Open:** none',
  '**Next:** none',
  extra,
].filter(Boolean).join('\n');

const verdict = (text, runs, mode = 'block') => evaluateSettlement({ text, commandRuns: runs, cwd: ROOT, mode });

check('S1 no completion claim is allowed', verdict('Still investigating the failure.', []).allow === true);
check('S2 a claim with no receipt is blocked', /missing receipt block/.test(verdict('Done, all tests pass.', []).reason));
check('S3 a receipt missing Open is blocked', /missing receipt block\(s\): open/.test(verdict(receipt().replace('**Open:** none\n', ''), green).reason));
check('S4 a receipt citing a gate with no green run is blocked', verdict(receipt(), []).allow === false && /did not run green/.test(verdict(receipt(), []).reason));
check('S5 a receipt plus a fresh green gate is allowed', verdict(receipt(), green).allow === true, JSON.stringify(verdict(receipt(), green)));
check('S6 a red gate run does not settle the claim', verdict(receipt(), red).allow === false);
check('S7 the fast one-line receipt is allowed with a fresh green gate',
  verdict('**✅ DONE R1 — `node scripts/validate.mjs` → 0, this turn**', green).allow === true);
check('S8 warn mode names the same gap without blocking the turn', verdict(receipt(), [], 'warn').action === 'warn');
check('S9 an uncited green run is not a receipt',
  verdict('Done, all tests pass.', green).allow === false && /no allowlisted gate is cited/.test(verdict('Done, all tests pass.', green).reason));

const infraMessages = [{ type: 'assistant', content: [{ type: 'tool', name: 'write', input: { file_path: 'veto-hooks/pi/tna-veto.ts' } }] }];
const infraNoDoctor = evaluateSettlement({
  text: receipt(), messages: infraMessages, commandRuns: green, cwd: ROOT, mode: 'block',
});
check('S13 an infra unit without a doctor run is blocked', infraNoDoctor.allow === false && /doctor\.mjs/.test(infraNoDoctor.reason), JSON.stringify(infraNoDoctor).slice(0, 400));
const doctorReceipt = receipt('', 'node scripts/doctor.mjs');
const infraDoctor = evaluateSettlement({
  text: doctorReceipt,
  messages: infraMessages,
  commandRuns: [{ command: 'node scripts/doctor.mjs', ok: true }],
  cwd: ROOT,
  mode: 'block',
});
check('S14 an infra unit with a fresh doctor gate is allowed', infraDoctor.allow === true, JSON.stringify(infraDoctor).slice(0, 400));

const priorInfraThenNewTurn = [
  { type: 'assistant', content: [{ type: 'tool', name: 'write', input: { file_path: 'veto-hooks/pi/tna-veto.ts' } }] },
  { type: 'user', text: 'new task after the infra work' },
];
check('S16 infra from an earlier turn does not force doctor on a later claim',
  evaluateSettlement({ text: receipt(), messages: priorInfraThenNewTurn, commandRuns: green, cwd: ROOT, mode: 'block' }).allow === true);

const compound = [{ command: `cd ${ROOT} && node scripts/validate.mjs`, ok: true }];
check('S17 a safe cd-project prefix still matches the cited gate',
  evaluateSettlement({ text: receipt(), commandRuns: compound, cwd: ROOT, mode: 'block' }).allow === true);

const wrongDir = [{ command: 'cd /tmp/other && node scripts/validate.mjs', ok: true }];
check('S18 a cd to another directory is not accepted as the cited gate',
  evaluateSettlement({ text: receipt(), commandRuns: wrongDir, cwd: ROOT, mode: 'block' }).allow === false);

const semicolon = [{ command: `cd ${ROOT} && node scripts/validate.mjs; true`, ok: true }];
check('S19 a trailing ; true does not launder the gate result',
  evaluateSettlement({ text: receipt(), commandRuns: semicolon, cwd: ROOT, mode: 'block' }).allow === false);

const injectedNotice = [
  { type: 'assistant', content: [{ type: 'tool', name: 'write', input: { file_path: 'veto-hooks/pi/tna-veto.ts' } }] },
  { type: 'user', text: 'TNA gate notice: completion claim is not settled' },
];
check('S20 an injected notice does not reset the turn boundary',
  evaluateSettlement({ text: receipt(), messages: injectedNotice, commandRuns: green, cwd: ROOT, mode: 'block' }).allow === false
  && /doctor\.mjs/.test(evaluateSettlement({ text: receipt(), messages: injectedNotice, commandRuns: green, cwd: ROOT, mode: 'block' }).reason));

const openCodeGreen = commandRunsFromMessages([{
  type: 'assistant',
  content: [{ type: 'tool', name: 'shell', state: { status: 'completed', input: { command: 'node scripts/validate.mjs' }, metadata: { exit: 0 } } }],
}]);
check('S25a an OpenCode tool part with state exit 0 is a green run',
  openCodeGreen.length === 1 && openCodeGreen[0].ok === true && openCodeGreen[0].command === 'node scripts/validate.mjs', JSON.stringify(openCodeGreen));
const openCodeRed = commandRunsFromMessages([{
  type: 'assistant',
  content: [{ type: 'tool', name: 'shell', state: { status: 'completed', input: { command: 'node scripts/validate.mjs' }, metadata: { exit: 1 } } }],
}]);
check('S25b an OpenCode tool part with state exit 1 is not a green run',
  openCodeRed.length === 1 && openCodeRed[0].ok === false, JSON.stringify(openCodeRed));
const metadataRed = commandRunsFromMessages([
  { type: 'assistant', content: [{ type: 'tool_use', id: 'm1', name: 'bash', input: { command: 'node scripts/validate.mjs' } }] },
  { type: 'user', content: [{ type: 'tool_result', tool_use_id: 'm1', is_error: false, metadata: { exit: 1 } }] },
]);
check('S25c a tool_result carrying metadata.exit 1 is not a green run',
  metadataRed.length === 1 && metadataRed[0].ok === false, JSON.stringify(metadataRed));

const parsed = parseSettlementReceipt(receipt(), new Set(['node scripts/validate.mjs']));
check('S10 the parser sees all four blocks and the cited gate',
  parsed.missing.length === 0 && parsed.commands.includes('node scripts/validate.mjs'), JSON.stringify(parsed));

const shortForm = parseSettlementReceipt(
  '**<✅ DONE> token removal — node scripts/validate.mjs: PASS (0)** — archive: .trust/progress.txt',
  new Set(['node scripts/validate.mjs']),
);
check('S15 the documented short form cites its allowlisted command without backticks',
  shortForm.commands.includes('node scripts/validate.mjs'), JSON.stringify(shortForm));

const transcript = [
  JSON.stringify({ type: 'user', message: { role: 'user', content: 'run it' } }),
  JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'a', name: 'Bash', input: { command: 'node scripts/validate.mjs' } }] } }),
  JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', is_error: false }] } }),
].join('\n');
const runs = commandRunsFromTranscript(transcript);
check('S11 the transcript pairs a tool call with its green result',
  runs.length === 1 && runs[0].ok === true && runs[0].command === 'node scripts/validate.mjs', JSON.stringify(runs));

const stale = [
  JSON.stringify({ type: 'user', message: { role: 'user', content: 'first' } }),
  JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'a', name: 'Bash', input: { command: 'node scripts/validate.mjs' } }] } }),
  JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', is_error: false }] } }),
  JSON.stringify({ type: 'user', message: { role: 'user', content: 'now the next task' } }),
].join('\n');
check('S12 a run from an earlier turn is discarded', commandRunsFromTranscript(stale).length === 0);

// S21 — prose mentioning an infra path is not an infra write. A read-only
// audit that names veto-hooks/ or plugin/scripts/ in its text must not force
// a doctor run.
{
  const proseMessages = [
    { type: 'user', text: 'audit read-only permukaan guard' },
    { type: 'assistant', content: [{ type: 'text', text: 'Audit read-only: baca veto-hooks/pi/tna-veto.ts dan plugin/scripts/gate-veto.mjs; tidak ada perubahan file.' }] },
  ];
  const v = evaluateSettlement({ text: receipt(), messages: proseMessages, commandRuns: green, cwd: ROOT, mode: 'block' });
  check('S21 infra path in read-only prose does not force doctor', v.allow === true, JSON.stringify(v).slice(0, 400));
  const readTool = [
    { type: 'assistant', content: [{ type: 'tool', name: 'read', input: { file_path: 'veto-hooks/pi/tna-veto.ts' } }] },
  ];
  const r = evaluateSettlement({ text: receipt(), messages: readTool, commandRuns: green, cwd: ROOT, mode: 'block' });
  check('S21b a read tool targeting an infra path does not force doctor', r.allow === true, JSON.stringify(r).slice(0, 400));
}

// S22 — a receipt already present is amended, not rewritten. Missing evidence
// names the gap and asks for an amended Evidence line (no new 4-block receipt).
{
  const v = verdict(receipt(), []);
  check('S22 a receipt whose cited gate did not run asks to amend Evidence, not write a new receipt',
    v.allow === false && /amend/i.test(v.reason) && /Evidence/i.test(v.reason)
    && !/Close with the 4-block receipt/.test(v.reason),
    v.reason);
}

// S23 — one valid receipt closes a follow-up claim for the same unit in the
// same turn; a short trailing claim does not demand a second receipt.
{
  const followUp = [
    { type: 'user', text: 'finish the unit' },
    { type: 'assistant', content: [{ type: 'text', text: receipt() }] },
    { type: 'assistant', content: [{ type: 'text', text: 'Selesai.' }] },
  ];
  const v = evaluateSettlement({ messages: followUp, commandRuns: green, cwd: ROOT, mode: 'block' });
  check('S23 a follow-up claim is closed by the receipt already present this turn',
    v.allow === true, JSON.stringify(v).slice(0, 400));
}

// S24 — unfinished work is not a completion claim: rule it continue without
// demanding a receipt.
{
  for (const text of [
    'Belum selesai — item 4 masih dikerjakan; lanjut ke item 5.',
    'Not done yet; continuing with the next item.',
  ]) {
    const v = verdict(text, []);
    check(`S24 unfinished work continues without a receipt (${text.slice(0, 24)})`,
      v.allow === true && /continue|progress|unfinished|belum/i.test(v.reason),
      JSON.stringify(v));
  }
}

process.exit(failures ? 1 : 0);
