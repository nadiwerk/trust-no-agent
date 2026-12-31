#!/usr/bin/env node
/**
 * Fail-first test for veto-hooks/antigravity/hook.mjs — the Antigravity CLI
 * (agy) hook adapter.
 *
 * agy fires camelCase lifecycle events (hookEventName) with tool calls nested
 * as toolCall.{name,args} and the shell command under args.CommandLine. Its
 * deny contract is {"decision":"deny","reason":...} — and unlike Devin, agy
 * fails CLOSED: an empty, malformed, or crashed hook output is read as a deny
 * (measured live 2026-11-24: a probe printing {} blocked echo, and ghostex's
 * broken exit-1 hook blocks every tool call on this machine). The adapter
 * must therefore ALWAYS print an explicit decision on PreToolUse, allow
 * included — silent exit 0 is a deny on this harness.
 *
 * Payload shapes here are captured live from agy 1.5.14
 * (.scratch/agy-dump.jsonl), not inferred from docs.
 *
 * Zero dependencies. Run: node scripts/antigravity-hook.test.mjs
 * Exit 0 = every expectation holds. Exit 1 = adapter drift or a gap.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ADAPTER = join(ROOT, 'veto-hooks', 'antigravity', 'hook.mjs');

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

if (!existsSync(ADAPTER)) {
  check('adapter exists at veto-hooks/antigravity/hook.mjs', false, ADAPTER);
  console.log('\n1 FAILURE(S)');
  process.exit(1);
}

const { transformPayload, translateChildOutput } = await import(pathToFileURL(ADAPTER).href);

const run = (payload, { cwd }) => spawnSync(process.execPath, [ADAPTER], {
  input: JSON.stringify(payload),
  encoding: 'utf8',
  cwd,
  timeout: 20000,
});

// --- transformPayload: agy camelCase -> gate shape --------------------------

{
  const p = transformPayload({
    hookEventName: 'PreToolUse',
    toolCall: { name: 'run_command', args: { CommandLine: 'git commit -m x', WaitMsBeforeAsync: 5000 }, id: 'call_1' },
    conversationId: 'conv-1', transcriptPath: '/t.jsonl', cwd: '/proj',
  }).payload;
  check('hookEventName -> hook_event_name', p.hook_event_name === 'PreToolUse');
  check('run_command -> bash (SHELL_TOOLS door for the evidence recorder)', p.tool_name === 'bash');
  check('native tool name kept for the log', p.harness_tool === 'run_command');
  check('args.CommandLine -> tool_input.command', p.tool_input.command === 'git commit -m x');
  check('conversationId -> session_id', p.session_id === 'conv-1');
  check('transcriptPath -> transcript_path', p.transcript_path === '/t.jsonl');
  check('cwd carried through', p.cwd === '/proj');
}

{
  // Write-tool mapping: agy's TargetFile must reach the ledger guard — a
  // write_to_file aimed at .trust/progress.txt is gated by the LEDGER_WRITE_TOOLS
  // set, which only fires on recognized names + a file_path arg.
  const w = transformPayload({
    hookEventName: 'PreToolUse',
    toolCall: { name: 'write_to_file', args: { TargetFile: '.trust/progress.txt', CodeContent: 'x' } },
    cwd: '/p',
  }).payload;
  check('write_to_file -> write', w.tool_name === 'write');
  check('TargetFile -> file_path', w.tool_input.file_path === '.trust/progress.txt');
  const m = transformPayload({
    hookEventName: 'PreToolUse',
    toolCall: { name: 'multi_replace_file_content', args: { TargetFiles: [{ TargetFile: 'a.md' }, { TargetFile: '.trust/progress.txt' }] } },
    cwd: '/p',
  }).payload;
  check('multi_replace -> multiedit, ledger target surfaces', m.tool_name === 'multiedit' && m.tool_input.file_path === '.trust/progress.txt');
}

{
  // A missing cwd means gate-hook's evidence verdict returns null — fail-open
  // — so the adapter injects the resolved project dir, never overwriting a
  // real one (same doctrine as veto-hooks/devin cwd fix).
  const p = transformPayload({ hookEventName: 'PreToolUse', toolCall: { name: 'run_command', args: { CommandLine: 'ls' } } }).payload;
  check('payload gains cwd when agy sends none', typeof p.cwd === 'string' && p.cwd.length > 0);
  const kept = transformPayload({ hookEventName: 'PreToolUse', toolCall: { name: 'x', args: {} }, cwd: '/real/dir' }).payload;
  check('an explicit payload.cwd is never overwritten', kept.cwd === '/real/dir');
}

{
  const ok = transformPayload({ hookEventName: 'PostToolUse', toolCall: { name: 'run_command', args: { CommandLine: 'npm test' } }, error: '', cwd: '/p' }).payload;
  check('PostToolUse empty error -> exitCode 0', ok.tool_response && ok.tool_response.exitCode === 0);
  const bad = transformPayload({ hookEventName: 'PostToolUse', toolCall: { name: 'run_command', args: { CommandLine: 'false' } }, error: 'exit 1', cwd: '/p' }).payload;
  check('PostToolUse error -> exitCode 1 + error kept', bad.tool_response.exitCode === 1 && bad.tool_response.error === 'exit 1');

  // Live-captured on agy 1.6.4 (2026-12-28 via BYOK): a NONZERO
  // run_command reports error:""; the exit code lives only in result's
  // leading envelope. Reading empty error as success records a red test run
  // as green evidence.
  const liveGreen = transformPayload({
    hookEventName: 'PostToolUse',
    toolCall: { name: 'run_command', args: { CommandLine: 'node -e "console.log(1)"' } },
    error: '',
    result: 'Command exited with code 0.\n\nCommand output:\n1\r\n',
    cwd: '/p',
  }).payload;
  check('A0 live green result envelope -> exitCode 0',
    liveGreen.tool_response && liveGreen.tool_response.exitCode === 0, JSON.stringify(liveGreen.tool_response));
  const liveRed = transformPayload({
    hookEventName: 'PostToolUse',
    toolCall: { name: 'run_command', args: { CommandLine: 'node -e "process.exit(3)"' } },
    error: '',
    result: 'Command exited with code 3.\n\nNo output from the command.',
    cwd: '/p',
  }).payload;
  check('A1 live red result envelope with empty error -> exitCode 3 (never green)',
    liveRed.tool_response && liveRed.tool_response.exitCode === 3, JSON.stringify(liveRed.tool_response));
  const spoof = transformPayload({
    hookEventName: 'PostToolUse',
    toolCall: { name: 'run_command', args: { CommandLine: 'node -e "console.log(...)"' } },
    error: '',
    result: 'Command exited with code 3.\n\nCommand output:\nCommand exited with code 0.\n',
    cwd: '/p',
  }).payload;
  check('A2 a spoofed green marker inside command output loses to the leading red envelope',
    spoof.tool_response && spoof.tool_response.exitCode === 3, JSON.stringify(spoof.tool_response));
}

// --- translateChildOutput: gate deny -> agy decision -------------------------

{
  const deny = JSON.stringify({ hookSpecificOutput: {
    hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'r1',
  } });
  const t = translateChildOutput(deny, 0, 'PreToolUse');
  const out = JSON.parse(t.stdout);
  check('permissionDecision deny -> decision deny + reason', out.decision === 'deny' && out.reason === 'r1');

  // agy reads an absent/garbled decision as a deny — measured live. A hook
  // with nothing to say must still print an explicit allow, or every tool
  // call freezes behind a silent veto.
  const quiet = translateChildOutput('', 0, 'PreToolUse');
  check('silent child on PreToolUse still emits decision allow', JSON.parse(quiet.stdout).decision === 'allow');
  const quietPost = translateChildOutput('', 0, 'PostToolUse');
  check('silent child on PostToolUse emits {} (proven shape)', quietPost.stdout.trim() === '{}');
  const crashed = translateChildOutput('', 1, 'PreToolUse');
  check('crashed child on PreToolUse fails OPEN via explicit allow', JSON.parse(crashed.stdout).decision === 'allow' && crashed.code === 0);
}

// --- end-to-end against a fake project --------------------------------------

const project = mkdtempSync(join(tmpdir(), 'agy-hook-project-'));
try {
  // A bare project (no .trust ledger/stamp): the evidence precondition owns
  // the deny — a commit must surface as decision deny, a benign echo as allow.
  const blocked = run({
    hookEventName: 'PreToolUse',
    toolCall: { name: 'run_command', args: { CommandLine: 'git commit -m x' } },
    cwd: project,
  }, { cwd: project });
  const bOut = JSON.parse(blocked.stdout || '{}');
  check('e2e: commit without evidence -> decision deny', blocked.status === 0 && bOut.decision === 'deny',
    `status=${blocked.status} out=${blocked.stdout.slice(0, 200)}`);

  const benign = run({
    hookEventName: 'PreToolUse',
    toolCall: { name: 'run_command', args: { CommandLine: 'echo hi' } },
    cwd: project,
  }, { cwd: project });
  const nOut = JSON.parse(benign.stdout || '{}');
  check('e2e: benign echo -> decision allow (never silent)', benign.status === 0 && nOut.decision === 'allow',
    `status=${benign.status} out=${benign.stdout.slice(0, 200)}`);

  const garbage = spawnSync(process.execPath, [ADAPTER], { input: 'not json', encoding: 'utf8', cwd: project, timeout: 20000 });
  check('unparsable stdin fails OPEN via explicit allow', garbage.status === 0 && JSON.parse(garbage.stdout || '{}').decision === 'allow',
    `status=${garbage.status} out=${String(garbage.stdout).slice(0, 120)}`);
} finally {
  rmSync(project, { recursive: true, force: true });
}


// --- G8. PreInvocation prompt wiring (v1.1.0 ticket 6) -----------------------
// Live-proven on agy 1.5.16 (2026-12-10): PreInvocation fires before every
// model call carrying lastUserInput; the strict output schema is
// {"injectSteps":[{"systemMessage":{"systemMessage":...}}]} — unknown keys
// invalidate everything; invocationNum 0 is the turn start.

{
  const p = transformPayload({
    hookEventName: 'PreInvocation', invocationNum: 0,
    lastUserInput: 'buat branch dan worktree untuk fitur ini', cwd: '/p',
  }).payload;
  check('G8a PreInvocation -> UserPromptSubmit', p.hook_event_name === 'UserPromptSubmit');
  check('G8b lastUserInput becomes the gate prompt', p.prompt === 'buat branch dan worktree untuk fitur ini');
}

{
  const ctx = JSON.stringify({ hookSpecificOutput: {
    hookEventName: 'UserPromptSubmit', additionalContext: 'skill recommendations: slice-it',
  } });
  const t = translateChildOutput(ctx, 0, 'PreInvocation');
  const out = JSON.parse(t.stdout || '{}');
  const step = out.injectSteps && out.injectSteps[0];
  check('G8c additionalContext becomes an injectSteps systemMessage',
    step && step.systemMessage && step.systemMessage.systemMessage === 'skill recommendations: slice-it',
    t.stdout.slice(0, 220));
  check('G8d output carries no unknown top-level keys (strict schema)',
    out && Object.keys(out).every((k) => ['injectSteps', 'terminationBehavior'].includes(k)),
    JSON.stringify(out).slice(0, 200));
  const quiet = translateChildOutput('', 0, 'PreInvocation');
  check('G8e a silent gate produces no injection', !JSON.parse(quiet.stdout || '{}').injectSteps, quiet.stdout.slice(0, 120));
}

// --- G8 e2e: installed-payload probe through the real gate -------------------

const projectG8 = mkdtempSync(join(tmpdir(), 'agy-hook-g8-'));
try {
  const payloadDir = join(projectG8, '.agents', 'skills', 'setup-tna', 'scripts');
  mkdirSync(payloadDir, { recursive: true });
  for (const f of ['skill-registry.mjs', 'skill-matcher.mjs', 'skill-recommendation.mjs']) {
    copyFileSync(join(ROOT, 'scripts', f), join(payloadDir, f));
  }
  const skillDir = join(projectG8, '.agents', 'skills', 'slice-it');
  mkdirSync(skillDir, { recursive: true });
  writeFileSync(join(skillDir, 'SKILL.md'), [
    '---',
    'name: slice-it',
    "description: Use when splitting work into tickets, creating branches, creating worktrees, starting full/loop work, 'slice this work', or planning cleanup.",
    '---',
    '',
    '# fixture body never injected',
    '',
  ].join(String.fromCharCode(10)));

  const turn = run({
    hookEventName: 'PreInvocation', invocationNum: 0,
    lastUserInput: 'buat branch dan worktree untuk fitur ini',
    cwd: projectG8, conversationId: 'c1',
  }, { cwd: projectG8 });
  const turnOut = JSON.parse(turn.stdout || '{}');
  const injected = turnOut?.injectSteps?.[0]?.systemMessage?.systemMessage ?? '';
  check('G8f e2e: turn-start prompt surfaces slice-it through the agy adapter',
    turn.status === 0 && /slice-it/.test(injected) && !/fixture body never injected/.test(injected),
    `status=${turn.status} out=${(turn.stdout || '').slice(0, 260)}`);
  check('G9a e2e: turn-start injection also carries the canonical discipline floor',
    /No acting until the user confirms shared understanding/.test(injected)
      && Array.isArray(turnOut.injectSteps) && turnOut.injectSteps.length === 1,
    `status=${turn.status} out=${(turn.stdout || '').slice(0, 300)}`);

  const mid = run({
    hookEventName: 'PreInvocation', invocationNum: 2,
    lastUserInput: 'buat branch dan worktree untuk fitur ini',
    cwd: projectG8, conversationId: 'c1',
  }, { cwd: projectG8 });
  check('G8g e2e: mid-turn invocations are NOT re-injected (debounce per the contract)',
    mid.status === 0 && !JSON.parse(mid.stdout || '{}').injectSteps,
    `out=${(mid.stdout || '').slice(0, 160)}`);

  const neutral = run({
    hookEventName: 'PreInvocation', invocationNum: 0,
    lastUserInput: 'what is the weather like today',
    cwd: projectG8, conversationId: 'c1',
  }, { cwd: projectG8 });
  check('G8h e2e: a neutral prompt stays silent', neutral.status === 0 && !(neutral.stdout || '').includes('slice-it'),
    `out=${(neutral.stdout || '').slice(0, 150)}`);
  const neutralInjected = JSON.parse(neutral.stdout || '{}')?.injectSteps?.[0]?.systemMessage?.systemMessage ?? '';
  check('G9b e2e: a neutral turn-start still receives the canonical floor',
    neutral.status === 0 && /No acting until the user confirms shared understanding/.test(neutralInjected),
    `status=${neutral.status} out=${(neutral.stdout || '').slice(0, 300)}`);

  const noNum = run({
    hookEventName: 'PreInvocation',
    lastUserInput: 'buat branch dan worktree untuk fitur ini',
    cwd: projectG8, conversationId: 'c1',
  }, { cwd: projectG8 });
  const noNumInjected = JSON.parse(noNum.stdout || '{}')?.injectSteps?.[0]?.systemMessage?.systemMessage ?? '';
  check('G9c e2e: PreInvocation without invocationNum fails safe to turn-start injection',
    noNum.status === 0 && /slice-it/.test(noNumInjected)
      && /No acting until the user confirms shared understanding/.test(noNumInjected),
    `status=${noNum.status} out=${(noNum.stdout || '').slice(0, 300)}`);
} finally {
  rmSync(projectG8, { recursive: true, force: true });
}

console.log(failures === 0 ? '\nALL EXPECTATIONS HOLD' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
