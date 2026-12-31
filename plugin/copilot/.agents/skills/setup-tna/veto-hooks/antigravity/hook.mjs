#!/usr/bin/env node
/**
 * Antigravity CLI (agy) hook adapter — runs the repo's gate-hook under agy
 * hooks.
 *
 * agy fires camelCase events (hookEventName) with the tool call nested as
 * toolCall.{name,args} and the shell command under args.CommandLine. Its deny
 * contract is {"decision":"deny","reason":...} — and unlike Devin, agy fails
 * CLOSED: an empty, malformed, or crashed hook output is read as a deny
 * (measured live 2026-11-24 on agy 1.5.14: a probe printing {} blocked echo;
 * a broken exit-1 global hook blocked every tool call). This adapter
 * therefore ALWAYS prints an explicit decision on PreToolUse — allow
 * included — and {} on other events (the shape proven live).
 *
 * Contract: FAIL-OPEN. Unparsable stdin, missing target script, child crash
 * or timeout all print an explicit allow and exit 0. Only a real gate verdict
 * denies.
 *
 * Wiring (project's .agents/hooks.json or global ~/.gemini/config/hooks.json):
 *   "tna-veto": {
 *     "PreToolUse":  [{ "matcher": "*", "hooks": [{ "type": "command", "command": "node <abs>/veto-hooks/antigravity/hook.mjs", "timeout": 20 }] }],
 *     "PostToolUse": [{ "matcher": "*", "hooks": [{ "type": "command", "command": "node <abs>/veto-hooks/antigravity/hook.mjs", "timeout": 20 }] }],
 *     "PreInvocation": [{ "type": "command", "command": "node <abs>/veto-hooks/antigravity/hook.mjs", "timeout": 20 }],
 *     "Stop":          [{ "type": "command", "command": "node <abs>/veto-hooks/antigravity/hook.mjs", "timeout": 20 }]
 *   }
 * Lifecycle events (PreInvocation/Stop/SessionStart) use the FLAT handler
 * shape — a nested matcher/hooks entry fails parse (measured live on 1.5.16).
 * Stop is the done-gate seam: agy accepts {"decision":"continue","reason":...}
 * to re-enter the loop, which is what makes K4/K6 enforceable here.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const TNA = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const GATE = join(TNA, 'plugin', 'scripts', 'gate-hook.mjs');
const STOP_GATE = join(TNA, 'plugin', 'scripts', 'done-gate-antigravity.mjs');
const CHILD_TIMEOUT_MS = 20000;

function clonePayload(payload) {
  try { return JSON.parse(JSON.stringify(payload ?? {})); } catch { return {}; }
}

// Gate-recognized names (action-gate SHELL_TOOLS / LEDGER_WRITE_TOOLS). The
// native name survives in payload.harness_tool for the veto log — mapped
// names are what classifyAction and observeAfter key on, so a test run
// through run_command records evidence instead of vanishing (the same
// fail-open hole Devin's unmapped `exec` has).
const TOOL_MAP = {
  run_command: 'bash',
  write_to_file: 'write',
  write_file: 'write',
  create_file: 'write',
  replace_file_content: 'edit',
  multi_replace_file_content: 'multiedit',
};

function isLedgerPath(p) {
  const n = String(p ?? '').replace(/\\/g, '/').toLowerCase();
  return n === '.trust/progress.txt' || n.endsWith('/.trust/progress.txt');
}

function numericExit(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) return Number(value.trim());
  return undefined;
}

function exitCodeFromResult(result) {
  if (result && typeof result === 'object') {
    for (const key of ['exitCode', 'exit_code', 'exit', 'code']) {
      const n = numericExit(result[key]);
      if (n !== undefined) return n;
    }
  }
  if (typeof result === 'string') {
    // agy 1.6.4 PostToolUse envelope: "Command exited with code N.\n...".
    // Anchor at the start so spoofed wording in command output never outranks it.
    const m = /^Command exited with code (-?\d+)\b/.exec(result.trimStart());
    if (m) return Number(m[1]);
  }
  return undefined;
}

/** Pure: the payload the gate should see on stdin. */
export function transformPayload(payload) {
  const a = clonePayload(payload);
  const p = { ...a };
  if (typeof a.hookEventName === 'string') p.hook_event_name = a.hookEventName;
  // PreInvocation is agy's prompt seam (fires before every model call carrying
  // lastUserInput; live-proven 2026-12-10 on agy 1.5.16). The gate speaks
  // UserPromptSubmit and reads `prompt`.
  if (a.hookEventName === 'PreInvocation') {
    p.hook_event_name = 'UserPromptSubmit';
    if (typeof a.lastUserInput === 'string') p.prompt = a.lastUserInput;
  }
  const call = a.toolCall && typeof a.toolCall === 'object' ? a.toolCall : null;
  if (call) {
    const name = String(call.name ?? '');
    p.tool_name = TOOL_MAP[name] ?? name;
    if (TOOL_MAP[name]) p.harness_tool = name;
    const args = call.args && typeof call.args === 'object' ? { ...call.args } : {};
    if (args.command === undefined && typeof args.CommandLine === 'string') args.command = args.CommandLine;
    if (args.file_path === undefined && typeof args.TargetFile === 'string') args.file_path = args.TargetFile;
    if (args.file_path === undefined && typeof args.Path === 'string') args.file_path = args.Path;
    if (args.file_path === undefined && Array.isArray(args.TargetFiles)) {
      // Multi-target writes surface ONE file_path to the ledger guard — pick
      // the dangerous target if the ledger is among them, else the first.
      const targets = args.TargetFiles.map((t) => t?.TargetFile).filter(Boolean);
      args.file_path = targets.find(isLedgerPath) ?? targets[0];
    }
    p.tool_input = args;
    delete p.toolCall;
  }
  if (typeof a.conversationId === 'string') p.session_id = a.conversationId;
  if (typeof a.transcriptPath === 'string') p.transcript_path = a.transcriptPath;
  if (typeof p.cwd !== 'string' || !p.cwd) p.cwd = process.cwd();
  if (p.hook_event_name === 'PostToolUse' && !p.tool_response) {
    const error = typeof a.error === 'string' && a.error ? a.error : null;
    const callName = call ? String(call.name ?? '') : '';
    const shell = TOOL_MAP[callName] === 'bash' || callName === 'run_command';
    let exitCode;
    for (const key of ['exitCode', 'exit_code', 'exit']) {
      const n = numericExit(a[key]);
      if (n !== undefined) { exitCode = n; break; }
    }
    if (exitCode === undefined) exitCode = exitCodeFromResult(a.result);
    if (error && (exitCode === undefined || exitCode === 0)) exitCode = 1;
    if (exitCode === undefined && !(shell && typeof a.result === 'string' && a.result.trim())) exitCode = 0;
    p.tool_response = { error, ...(exitCode !== undefined ? { exitCode } : {}) };
  }
  return { payload: p };
}

/**
 * Pure: rewrites the gate's Claude deny shape into agy's decision contract.
 * agy treats a missing decision as a deny, so a child with nothing to say on
 * PreToolUse still produces {"decision":"allow"}; other events emit {} (the
 * shape proven live on agy 1.5.14).
 */
export function translateChildOutput(stdout, code, hookEventName) {
  const text = String(stdout ?? '').trim();
  if (code === 0 && text.startsWith('{')) {
    try {
      const obj = JSON.parse(text);
      if (obj?.hookSpecificOutput?.permissionDecision === 'deny') {
        const reason = String(obj.hookSpecificOutput.permissionDecisionReason ?? 'denied by policy');
        return { stdout: JSON.stringify({ decision: 'deny', reason }) + '\n', code: 0 };
      }
      // Prompt-event context becomes an injectSteps systemMessage — the strict
      // PreInvocationHookResult schema rejects unknown keys outright.
      const context = obj?.hookSpecificOutput?.additionalContext;
      if (hookEventName === 'PreInvocation' && typeof context === 'string' && context) {
        return {
          stdout: JSON.stringify({
            injectSteps: [{ systemMessage: { systemMessage: context } }],
            terminationBehavior: '',
          }) + '\n',
          code: 0,
        };
      }
    } catch { /* fall through to the event default */ }
  }
  // No verdict: explicit allow on PreToolUse, {} elsewhere.
  return { stdout: (hookEventName === 'PreToolUse' ? JSON.stringify({ decision: 'allow' }) : '{}') + '\n', code: 0 };
}

function runStop(rawStdin) {
  // agy's Stop contract: {"decision":"continue","reason":...} prevents the
  // agent from stopping and re-enters the loop; anything else allows the stop.
  // The gate itself is fail-open, so a missing/crashed child allows too.
  if (!existsSync(STOP_GATE)) return { stdout: '{}\n', code: 0 };
  const r = spawnSync(process.execPath, [STOP_GATE], {
    input: rawStdin, cwd: resolve(process.cwd()), env: process.env, encoding: 'utf8',
    timeout: CHILD_TIMEOUT_MS, shell: false, windowsHide: true,
  });
  if (r.error) return { stdout: '{}\n', code: 0 };
  try {
    const obj = JSON.parse(String(r.stdout ?? '').trim() || '{}');
    if (obj?.decision === 'continue') {
      return { stdout: JSON.stringify({ decision: 'continue', reason: String(obj.reason ?? 'unsettled claim') }) + '\n', code: 0 };
    }
  } catch { /* unparsable child output allows the stop */ }
  return { stdout: '{}\n', code: 0 };
}

const spawnGate = (input) => spawnSync(process.execPath, [GATE], {
  input, cwd: resolve(process.cwd()), env: process.env, encoding: 'utf8',
  timeout: CHILD_TIMEOUT_MS, shell: false, windowsHide: true,
});

function contextFrom(result) {
  if (!result || result.error || (result.status ?? 1) !== 0) return '';
  const text = String(result.stdout ?? '').trim();
  if (!text.startsWith('{')) return '';
  try {
    const ctx = JSON.parse(text)?.hookSpecificOutput?.additionalContext;
    return typeof ctx === 'string' ? ctx : '';
  } catch { return ''; }
}

function run(rawStdin, hookEventName) {
  if (hookEventName === 'Stop') return runStop(rawStdin);
  if (!existsSync(GATE)) {
    return translateChildOutput('', 0, hookEventName); // missing target: allow
  }
  let payload = {};
  try { payload = rawStdin.trim() ? JSON.parse(rawStdin) : {}; } catch { payload = {}; }
  // PreInvocation fires before EVERY model call in a turn (0,1,2,...). The
  // contract's own guidance gates turn-level notices on invocationNum === 0;
  // re-injecting the same advisory after every tool call would tax every step.
  // A missing invocationNum fails safe to turn-start injection instead of
  // silently disabling the floor and prompt advisory.
  const invocationNum = Number(payload.invocationNum);
  if (hookEventName === 'PreInvocation' && Number.isFinite(invocationNum) && invocationNum !== 0) {
    return { stdout: '{}' + '\n', code: 0 };
  }
  const gatePayload = transformPayload(payload).payload;
  const promptResult = spawnGate(JSON.stringify(gatePayload));
  // agy has no SessionStart event, so PreInvocation turn start is the floor
  // delivery seam. Ask the same canonical SessionStart path for the floor on
  // invocationNum 0; consent.declined floor and hooksOff still silence it.
  if (hookEventName === 'PreInvocation') {
    const floorPayload = { ...gatePayload, hook_event_name: 'SessionStart' };
    delete floorPayload.prompt;
    const floorResult = spawnGate(JSON.stringify(floorPayload));
    const combined = [contextFrom(floorResult), contextFrom(promptResult)].filter(Boolean).join('\n\n');
    const wrapped = combined
      ? JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreInvocation', additionalContext: combined } })
      : '';
    return translateChildOutput(wrapped, 0, 'PreInvocation');
  }
  if (promptResult.error) return translateChildOutput('', 0, hookEventName);
  return translateChildOutput(promptResult.stdout ?? '', promptResult.status ?? 0, hookEventName);
}

function main() {
  let raw = '';
  try { raw = readFileSync(0, 'utf8'); } catch { raw = ''; }
  let event = 'PreToolUse';
  try { event = String(JSON.parse(raw).hookEventName || 'PreToolUse'); } catch { /* default */ }
  const r = run(raw, event);
  if (r.stdout) process.stdout.write(r.stdout);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exit(main()); } catch {
    // Last resort: never fail closed — an uncaught adapter error must not
    // freeze the harness's tool calls.
    try { process.stdout.write(JSON.stringify({ decision: 'allow' }) + '\n'); } catch { /* nothing */ }
    process.exit(0);
  }
}
