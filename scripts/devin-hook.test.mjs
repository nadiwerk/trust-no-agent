#!/usr/bin/env node
/**
 * Fail-first test for veto-hooks/devin/hook.mjs — the Devin hook adapter.
 *
 * Devin fires the Claude Code lifecycle events with its own tool names
 * (exec/edit/write/run_subagent), its own tool_response shape
 * ({success, output, error}) and its own deny contract (top-level
 * {"decision":"block"} or exit 2; hookSpecificOutput.permissionDecision is
 * ignored). Without the adapter every gate fires and is silently ignored.
 *
 * The project is DEVIN_PROJECT_DIR (or cwd), never the adapter's own location:
 * the adapter lives here and is called from a sibling project checkout.
 *
 * Zero dependencies. Run: node scripts/devin-hook.test.mjs
 * Exit 0 = every expectation holds. Exit 1 = adapter drift or a gap.
 */
import { spawnSync } from 'node:child_process';
import { buildBrief } from './orchestrator-brief.mjs';
import { gitSpawn } from './test-fixtures/hermetic-git.mjs';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ADAPTER = join(ROOT, 'veto-hooks', 'devin', 'hook.mjs');

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

if (!existsSync(ADAPTER)) {
  check('adapter exists at veto-hooks/devin/hook.mjs', false, ADAPTER);
  console.log('\n1 FAILURE(S)');
  process.exit(1);
}

const { transformPayload, translateChildOutput, TARGETS } = await import(pathToFileURL(ADAPTER).href);

const run = (target, payload, { cwd, env = {} }) => spawnSync(process.execPath, [ADAPTER, target], {
  input: JSON.stringify(payload),
  encoding: 'utf8',
  cwd,
  env: { ...process.env, DEVIN_PROJECT_DIR: '', ...env },
  timeout: 20000,
});

// --- output-trim target: PreToolUse updatedInput wrapper at the source ----
{
  check('output-trim target ships in the Devin adapter', typeof TARGETS['output-trim']?.argv?.[1] === 'string' &&
    /output-trim\.mjs$/.test(TARGETS['output-trim'].argv[1]), JSON.stringify(TARGETS['output-trim']));
  const dir = mkdtempSync(join(tmpdir(), 'tna-devin-trim-'));
  writeFileSync(join(dir, 'emit.mjs'), 'for (let i = 0; i < 1500; i++) console.log(`devin line ${i}`);\nprocess.exitCode = 4;\n');
  const payload = {
    hook_event_name: 'PreToolUse', tool_name: 'exec',
    tool_input: { command: 'node emit.mjs' }, session_id: 'devin-trim-1',
  };
  const res = run('output-trim', payload, { cwd: dir, env: { DEVIN_PROJECT_DIR: dir } });
  let out = null;
  try { out = JSON.parse(res.stdout || '{}'); } catch { /* reported below */ }
  const rewritten = out?.hookSpecificOutput?.updatedInput?.command;
  check('devin output-trim target emits a PreToolUse updatedInput wrapper',
    res.status === 0 && out?.hookSpecificOutput?.hookEventName === 'PreToolUse' &&
      typeof rewritten === 'string' && rewritten.includes('--wrap') && rewritten.includes('--b64'),
    `status=${res.status} out=${(res.stdout ?? '').slice(0, 200)} err=${(res.stderr ?? '').slice(0, 200)}`);
  check('devin output-trim wrapper encodes the original exec command',
    rewritten && Buffer.from(/(?:--b64 )(\S+)/.exec(rewritten)?.[1] ?? '', 'base64').toString('utf8') === 'node emit.mjs');
  const wrapped = spawnSync(rewritten ?? 'true', {
    shell: true, cwd: dir, encoding: 'utf8',
    env: { ...process.env, DEVIN_PROJECT_DIR: dir },
  });
  check('devin wrapped command preserves the child exit code and compresses output',
    wrapped.status === 4 && (wrapped.stdout ?? '').includes('elided'),
    `status=${wrapped.status} len=${(wrapped.stdout ?? '').length}`);
  check('devin wrapped command records spill/stats under the project .trust',
    existsSync(join(dir, '.trust', 'output-trim-stats.json')) &&
      existsSync(join(dir, '.trust', 'output-trim-spill')));
  const readRes = run('output-trim', { ...payload, tool_name: 'read' }, { cwd: dir, env: { DEVIN_PROJECT_DIR: dir } });
  check('devin output-trim never rewrites a read call', readRes.stdout.trim() === '', readRes.stdout.slice(0, 200));
  const offRes = run('output-trim', payload, { cwd: dir, env: { DEVIN_PROJECT_DIR: dir, OUTPUT_TRIM: '0' } });
  check('devin output-trim honors OUTPUT_TRIM=0', offRes.stdout.trim() === '', offRes.stdout.slice(0, 200));
  const transformed = transformPayload('output-trim', payload).payload;
  check('devin output-trim payload injects the project cwd', typeof transformed.cwd === 'string' && transformed.cwd.length > 0);
  rmSync(dir, { recursive: true, force: true });
}

// --- transformPayload: Devin -> Claude shape -------------------------------

{
  const p = transformPayload('orchestrator-brief', {
    hook_event_name: 'PreToolUse', tool_name: 'run_subagent',
    tool_input: { task: 'do X', title: 't', profile: 'subagent_general' }, session_id: 's1',
  }).payload;
  check('run_subagent -> Agent', p.tool_name === 'Agent');
  check('task -> prompt, title -> description', p.tool_input.prompt === 'do X' && p.tool_input.description === 't');
  check('session_id preserved', p.session_id === 's1');
}

{
  const tr = transformPayload('gate-hook', {
    hook_event_name: 'PostToolUse', tool_name: 'exec', tool_input: { command: 'npm test' },
    tool_response: { success: true, output: '2 passed', error: null },
  }).payload.tool_response;
  check('PostToolUse output -> stdout', tr.stdout === '2 passed');
  // roast r1 F8: `success` is invocation success, not the command's exit code;
  // a fabricated 0 turns every green claim into forged evidence.
  check('PostToolUse success never fabricates an exit code', tr.exitCode === undefined);
  const fail = transformPayload('gate-hook', {
    hook_event_name: 'PostToolUse', tool_name: 'exec', tool_input: { command: 'false' },
    tool_response: { success: false, output: '', error: 'exit 1' },
  }).payload.tool_response;
  check('PostToolUse failure surfaces error for the gate (records red, never green)',
    fail.error === 'exit 1' && fail.metadata?.error === 'exit 1' && fail.exitCode !== 0);
}

// --- v1.1.2 T01: Devin's real exit envelope — the trailing plain marker -----
// Measured live Devin exec envelope: tool_response.output ENDS with the
// harness's own final line `Exit code: N` (unbracketed). The adapter must
// extract ONLY that final line into exitCode — never infer from success, and
// never count a marker line that is not final (command output can spoof it).
{
  const zero = transformPayload('gate-hook', {
    hook_event_name: 'PostToolUse', tool_name: 'exec', tool_input: { command: 'npm test' },
    tool_response: { success: true, output: 'Output from command in shell a1:\n3 passed\n\nExit code: 0', error: null },
  }).payload.tool_response;
  check('exit-envelope: final Exit code: 0 extracted into exitCode 0', zero.exitCode === 0, `exitCode=${zero.exitCode}`);

  const seven = transformPayload('gate-hook', {
    hook_event_name: 'PostToolUse', tool_name: 'exec', tool_input: { command: 'npm test' },
    tool_response: { success: false, output: '1 failing\n\nExit code: 7', error: 'exit 7' },
  }).payload.tool_response;
  check('exit-envelope: final Exit code: 7 extracted into exitCode 7', seven.exitCode === 7, `exitCode=${seven.exitCode}`);

  const spoof = transformPayload('gate-hook', {
    hook_event_name: 'PostToolUse', tool_name: 'exec', tool_input: { command: 'npm test' },
    tool_response: { success: true, output: 'Exit code: 0\nthis line is command output spoofing a pass\n\nExit code: 7', error: null },
  }).payload.tool_response;
  check('exit-envelope: a spoofed earlier green marker never wins — the final line rules', spoof.exitCode === 7, `exitCode=${spoof.exitCode}`);

  const padded = transformPayload('gate-hook', {
    hook_event_name: 'PostToolUse', tool_name: 'exec', tool_input: { command: 'npm test' },
    tool_response: { success: true, output: 'ok\nExit code: 0 \n\n', error: null },
  }).payload.tool_response;
  check('exit-envelope: trailing whitespace after the final marker still parses', padded.exitCode === 0, `exitCode=${padded.exitCode}`);

  const midOnly = transformPayload('gate-hook', {
    hook_event_name: 'PostToolUse', tool_name: 'exec', tool_input: { command: 'npm test' },
    tool_response: { success: true, output: 'Exit code: 0\nbut the run continued and ended with ordinary output', error: null },
  }).payload.tool_response;
  check('exit-envelope: a non-final marker line counts for nothing', midOnly.exitCode === undefined, `exitCode=${midOnly.exitCode}`);

  const bare = transformPayload('gate-hook', {
    hook_event_name: 'PostToolUse', tool_name: 'exec', tool_input: { command: 'npm test' },
    tool_response: { success: true, output: '3 passed', error: null },
  }).payload.tool_response;
  check('exit-envelope: success true without a final marker still fabricates nothing', bare.exitCode === undefined, `exitCode=${bare.exitCode}`);
}

{
  // The mapping that makes the devin veto TWO-SIDED: the gate's evidence
  // recorder keys on SHELL_TOOLS ('bash', ...), and 'exec' is not in it — so
  // a test run through devin's exec recorded nothing and the veto could only
  // ever deny (tna-gate observeAfter, measured: the adapter had a CLAUDE_TOOL
  // map but the gate-hook target did not apply it). gate-hook payloads get
  // the gate's lowercase names; the native name survives in harness_tool.
  const p = transformPayload('gate-hook', {
    hook_event_name: 'PostToolUse', tool_name: 'exec', tool_input: { command: 'npm test' },
  }).payload;
  check('gate-hook: exec maps to bash so the test run records evidence', p.tool_name === 'bash');
  check('gate-hook: native name kept in harness_tool', p.harness_tool === 'exec');
  const w = transformPayload('gate-hook', { tool_name: 'write' }).payload;
  check('gate-hook: write stays write (ledger guard reachable)', w.tool_name === 'write');
  const un = transformPayload('gate-hook', { tool_name: 'mystery_tool' }).payload;
  check('gate-hook: unmapped names pass through untouched',
    un.tool_name === 'mystery_tool' && un.harness_tool === undefined);
}

{
  // Devin's live PreToolUse payload carries NO cwd field (measured 2026-11-24:
  // live denials left no gate-log entries, and a real commit into an
  // evidence-less target landed). gate-hook's evidence verdict returns null
  // without payload.cwd, so the adapter must inject the resolved PROJECT.
  const p = transformPayload('gate-hook', {
    hook_event_name: 'PreToolUse', tool_name: 'exec', tool_input: { command: 'git commit -m x' },
  }).payload;
  check('gate-hook payload gains cwd when Devin sends none', typeof p.cwd === 'string' && p.cwd.length > 0);
  const kept = transformPayload('gate-hook', {
    hook_event_name: 'PreToolUse', tool_name: 'exec', tool_input: { command: 'git commit -m x' }, cwd: '/real/session/dir',
  }).payload;
  check('an explicit payload.cwd is never overwritten', kept.cwd === '/real/session/dir');
}

// --- translateChildOutput: Claude deny -> Devin block -----------------------

{
  const deny = JSON.stringify({ hookSpecificOutput: {
    hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'r1',
  } });
  const t = translateChildOutput(deny, 0);
  check('permissionDecision deny -> decision block + reason', JSON.parse(t.stdout).decision === 'block' && JSON.parse(t.stdout).reason === 'r1');
  const ctx = JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'floor' } });
  check('additionalContext passes through', translateChildOutput(ctx, 0).stdout === ctx);
  check('non-JSON passes through', translateChildOutput('plain', 0).stdout === 'plain');
  check('child exit 2 stays a block', translateChildOutput('', 2).code === 2);
}

// --- target resolution -------------------------------------------------------

check('gate-hook resolves inside this repo', TARGETS['gate-hook'].argv[1] === join(ROOT, 'plugin', 'scripts', 'gate-hook.mjs'));
check('reinject resolves inside this repo', TARGETS.reinject.argv[1] === join(ROOT, 'scripts', 'reinject.mjs'));
check('orchestrator-brief resolves the TNA plugin script before project scripts',
  TARGETS['orchestrator-brief']?.argv?.[1] === join(ROOT, 'plugin', 'scripts', 'orchestrator-brief.mjs'),
  `argv=${JSON.stringify(TARGETS['orchestrator-brief']?.argv)}`);
check('orchestrator-brief keeps the pretool mode argument', TARGETS['orchestrator-brief']?.argv?.includes('--pretool'));
check('roast-first resolves the TNA plugin script before project scripts',
  TARGETS['roast-first']?.argv?.[1] === join(ROOT, 'plugin', 'scripts', 'roast-first.mjs'),
  `argv=${JSON.stringify(TARGETS['roast-first']?.argv)}`);
for (const name of ['orchestrator-brief', 'roast-first', 'gate-hook', 'output-trim', 'done-gate', 'reinject']) {
  check(`target registered: ${name}`, Boolean(TARGETS[name]));
}


{
  // roast-first grades the project, but Devin's live payload carries no cwd.
  // The adapter owns the same project-dir injection as gate-hook or the hook
  // silently grades wherever the harness happened to spawn it.
  const p = transformPayload('roast-first', {
    hook_event_name: 'PreToolUse', tool_name: 'exec', tool_input: { command: 'git commit -m x' },
  }).payload;
  check('roast-first payload gains cwd when Devin sends none', typeof p.cwd === 'string' && p.cwd.length > 0);
  const kept = transformPayload('roast-first', {
    hook_event_name: 'PreToolUse', tool_name: 'exec', tool_input: { command: 'git commit -m x' }, cwd: '/real/session/dir',
  }).payload;
  check('roast-first never overwrites an explicit payload.cwd', kept.cwd === '/real/session/dir');
}

// --- end-to-end against a fake project ------------------------------------

const project = mkdtempSync(join(tmpdir(), 'devin-hook-project-'));
const other = mkdtempSync(join(tmpdir(), 'devin-hook-cwd-'));
try {
  // No project scripts/ dir at all: the chained gates must run from TNA's
  // plugin payload, never require adopters to vendor copies.
  const brief = { hook_event_name: 'PreToolUse', tool_name: 'run_subagent', tool_input: { task: 'just do it', title: 'x' } };

  const viaEnv = run('orchestrator-brief', brief, { cwd: other, env: { DEVIN_PROJECT_DIR: project } });
  check('e2e: project from DEVIN_PROJECT_DIR, deny becomes decision block',
    viaEnv.status === 0 && viaEnv.stdout.includes('"decision":"block"'), `status=${viaEnv.status} out=${viaEnv.stdout.slice(0, 160)}`);

  const viaCwd = run('orchestrator-brief', brief, { cwd: project });
  check('e2e: project falls back to cwd', viaCwd.stdout.includes('"decision":"block"'), `out=${viaCwd.stdout.slice(0, 160)}`);

  const good = buildBrief({ scope: ['scripts/'], task: 'write the failing test', outcome: 'the behavior is locked by a regression test', verify: 'node scripts/orchestrator-brief.test.mjs', timebox: 10 });
  const ok = run('orchestrator-brief', { ...brief, tool_input: { task: good.prompt, title: 'disciplined delegation' } }, { cwd: project });
  check('e2e: compliant brief is allowed', ok.status === 0 && !ok.stdout.includes('block'), `status=${ok.status} out=${ok.stdout.slice(0, 240)} err=${ok.stderr.slice(0, 160)}`);

  // Unknown targets must exit 0 without spawning or blocking.
  const unknown = run('no-such-target', {}, { cwd: project });
  check('unknown target fails open', unknown.status === 0 && unknown.stdout === '');

  // Evidence arm end-to-end: a bare project (no ledger, no state, no stamp)
  // sends the payload shape Devin really sends — no cwd. The receipt rule
  // owns only ledgered repos, so the deny must come from the missing
  // fresh-evidence precondition.
  const blocked = run('gate-hook', {
    hook_event_name: 'PreToolUse', tool_name: 'exec', tool_input: { command: 'git commit -m x' },
  }, { cwd: project });
  check('e2e: evidence arm denies a commit without fresh evidence (no payload.cwd)',
    blocked.status === 0 && blocked.stdout.includes('"decision":"block"') && /evidence/i.test(blocked.stdout),
    `status=${blocked.status} out=${blocked.stdout.slice(0, 200)}`);

  // The allow side (two-sided): a passing test run through exec/PostToolUse
  // must record evidence, or the veto can only ever deny — a permanent block
  // is indistinguishable from a broken install. roast r1 F8: a `success`
  // boolean is not an exit code — it must NOT open the gate; a real exit
  // signal in the response does.
  run('gate-hook', {
    hook_event_name: 'PostToolUse', tool_name: 'exec', tool_input: { command: 'npm test' },
    tool_response: { success: true, output: '3 passed' },
  }, { cwd: project });
  const stillDenied = run('gate-hook', {
    hook_event_name: 'PreToolUse', tool_name: 'exec', tool_input: { command: 'git commit -m x' },
  }, { cwd: project });
  check('e2e: success-only tool_response is unknown exit — insufficient for allow (F8)',
    stillDenied.status === 0 && stillDenied.stdout.includes('"decision":"block"'),
    `status=${stillDenied.status} out=${stillDenied.stdout.slice(0, 200)}`);
  run('gate-hook', {
    hook_event_name: 'PostToolUse', tool_name: 'exec', tool_input: { command: 'npm test' },
    tool_response: { exitCode: 0, output: '3 passed' },
  }, { cwd: project });
  // The allow arm reads fresh evidence from a real repository.
  for (const args of [['init', '-q'], ['config', 'user.email', 't@t'], ['config', 'user.name', 't']]) {
    gitSpawn(args, { cwd: project });
  }
  writeFileSync(join(project, 'seed.txt'), 'seed\n');
  gitSpawn(['add', 'seed.txt'], { cwd: project });
  gitSpawn(['commit', '-q', '-m', 'seed'], { cwd: project });
  const allowed = run('gate-hook', {
    hook_event_name: 'PreToolUse', tool_name: 'exec', tool_input: { command: 'git commit -m x' },
  }, { cwd: project });
  check('e2e: a recorded test pass with a real exit signal lets the same commit through (two-sided)',
    allowed.status === 0 && !allowed.stdout.includes('"decision":"block"'),
    `status=${allowed.status} out=${allowed.stdout.slice(0, 200)}`);

  // --- v1.1.2 T01 e2e: the real envelope drives evidence in a fresh project --
  // State-file assertions, not just behavior — a denial caused by
  // nothing-recorded and a denial caused by recorded-false are different
  // worlds, and only the state file distinguishes them.
  const proj2 = mkdtempSync(join(tmpdir(), 'devin-hook-evidence-'));
  try {
    mkdirSync(join(proj2, '.trust'), { recursive: true });
    for (const args of [['init', '-q'], ['config', 'user.email', 't@t'], ['config', 'user.name', 't']]) {
      gitSpawn(args, { cwd: proj2 });
    }
    writeFileSync(join(proj2, 'seed.txt'), 'seed\n');
    gitSpawn(['add', 'seed.txt'], { cwd: proj2 });
    gitSpawn(['commit', '-q', '-m', 'seed'], { cwd: proj2 });
    const stateOf = () => {
      try { return JSON.parse(readFileSync(join(proj2, '.trust', 'tna-gate-state.json'), 'utf8')); }
      catch { return null; }
    };
    const envelope = (output, success = true) => run('gate-hook', {
      hook_event_name: 'PostToolUse', tool_name: 'exec', tool_input: { command: 'npm test' },
      tool_response: { success, output, error: success ? null : 'nonzero' },
    }, { cwd: proj2 });

    envelope('3 passed — no marker anywhere', true);
    check('e2e exit-envelope: success without a final marker records NOTHING', stateOf() === null || stateOf().testPassFresh === undefined,
      `state=${JSON.stringify(stateOf())}`);

    envelope('1 failing\n\nExit code: 7', false);
    check('e2e exit-envelope: final nonzero marker records testPassFresh false', stateOf()?.testPassFresh === false,
      `state=${JSON.stringify(stateOf())}`);

    envelope('Exit code: 0\nspoofed green line inside command output\nreal tail follows\n\nExit code: 7', false);
    check('e2e exit-envelope: spoofed earlier green never laundered — final red wins', stateOf()?.testPassFresh === false,
      `state=${JSON.stringify(stateOf())}`);

    envelope('Output from command in shell zz:\n3 passed\n\nExit code: 0', true);
    check('e2e exit-envelope: final zero marker records testPassFresh true', stateOf()?.testPassFresh === true,
      `state=${JSON.stringify(stateOf())}`);

    // The behavioral close (two-sided): the green envelope evidence opens
    // the same commit the evidence arm denied above.
    const allowed2 = run('gate-hook', {
      hook_event_name: 'PreToolUse', tool_name: 'exec', tool_input: { command: 'git commit -m x' },
    }, { cwd: proj2 });
    check('e2e exit-envelope: green-envelope evidence opens the commit (two-sided)',
      allowed2.status === 0 && !allowed2.stdout.includes('"decision":"block"'),
      `status=${allowed2.status} out=${allowed2.stdout.slice(0, 200)}`);
  } finally {
    rmSync(proj2, { recursive: true, force: true });
  }


  // roast-first integration: the plugin script emits the Claude deny shape;
  // the adapter must translate it into Devin's top-level block contract.
  const projRoast = mkdtempSync(join(tmpdir(), 'devin-hook-roast-'));
  try {
    mkdirSync(join(projRoast, '.trust'), { recursive: true });
    mkdirSync(join(projRoast, 'src', 'sync'), { recursive: true });
    writeFileSync(join(projRoast, '.trust', 'roast-first.json'), JSON.stringify({ churnSources: ['src/sync/**'] }));
    for (const args of [['init', '-q'], ['config', 'user.email', 't@t'], ['config', 'user.name', 't']]) {
      gitSpawn(args, { cwd: projRoast });
    }
    writeFileSync(join(projRoast, 'src', 'sync', 'churn.ts'), 'export const x = 1;\n');
    gitSpawn(['add', 'src/sync/churn.ts'], { cwd: projRoast });
    const roast = run('roast-first', {
      hook_event_name: 'PreToolUse', tool_name: 'exec', tool_input: { command: 'git commit -m x' },
    }, { cwd: projRoast });
    check('e2e: roast-first deny output becomes Devin decision block',
      roast.status === 0 && roast.stdout.includes('"decision":"block"') && /roast-first/.test(roast.stdout),
      `status=${roast.status} out=${roast.stdout.slice(0, 240)} err=${roast.stderr.slice(0, 160)}`);
  } finally {
    rmSync(projRoast, { recursive: true, force: true });
  }

  const re = run('reinject', { hook_event_name: 'SessionStart' }, { cwd: project });
  let ctx = null;
  try { ctx = JSON.parse(re.stdout).hookSpecificOutput; } catch { /* reported below */ }
  check('reinject output wrapped as additionalContext', re.status === 0 && ctx?.hookEventName === 'SessionStart' && ctx.additionalContext.length > 0,
    `status=${re.status} out=${re.stdout.slice(0, 120)}`);
} finally {
  rmSync(project, { recursive: true, force: true });
  rmSync(other, { recursive: true, force: true });
}

console.log(failures === 0 ? '\nALL EXPECTATIONS HOLD' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
