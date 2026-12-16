#!/usr/bin/env node
/**
 * Devin hook adapter — runs the repo's Claude-format gates under Devin hooks.
 *
 * Devin fires the same lifecycle events as Claude Code but with its own tool
 * names (exec/edit/write/run_subagent), a {success, output, error}
 * tool_response, and a different deny contract: top-level
 * {"decision":"block"} or exit 2. It ignores
 * hookSpecificOutput.permissionDecision, so without this adapter a veto prints
 * JSON and the action goes through.
 *
 * Contract: FAIL-OPEN. Unknown target, missing target script, unparsable
 * stdin, child crash or timeout all exit 0. Only a real gate verdict blocks.
 *
 * Wiring (project's .devin/hooks.v1.json, trust-no-agent as a sibling checkout):
 *   node "${DEVIN_PROJECT_DIR:-.}/../trust-no-agent/veto-hooks/devin/hook.mjs" <target>
 *
 * The project is DEVIN_PROJECT_DIR, else cwd. gate-hook and reinject resolve
 * inside this repo; the other targets are project-owned scripts and are
 * skipped when the project does not ship them.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const TNA = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PROJECT = resolve(process.env.DEVIN_PROJECT_DIR || process.cwd());
const CHILD_TIMEOUT_MS = 20000;

// On Windows the hook runner's PATH often lacks sh/python; prefer explicit
// overrides and the standard install paths, else the bare name.
function firstExisting(candidates) {
  return candidates.find((c) => c && existsSync(c)) ?? candidates[candidates.length - 1];
}
const SH_EXE = firstExisting([
  process.env.DEVIN_SH_EXE,
  'C:/Program Files/Git/bin/sh.exe',
  'C:/Program Files/Git/usr/bin/sh.exe',
  'sh',
]);
const PYTHON_EXE = firstExisting([
  process.env.DEVIN_PYTHON_EXE,
  process.env.LOCALAPPDATA && `${process.env.LOCALAPPDATA}/Programs/Python/Python311/python.exe`,
  'python',
]);

const CLAUDE_TOOL = {
  exec: 'Bash', get_output: 'Bash', write_to_process: 'Bash', kill_shell: 'Bash',
  edit: 'Edit', write: 'Write', apply_patch: 'Edit', notebook_edit: 'NotebookEdit', notebook_read: 'Read',
  read: 'Read', grep: 'Grep', glob: 'Glob', webfetch: 'WebFetch', web_search: 'WebSearch',
  run_subagent: 'Agent', read_subagent: 'Task', skill: 'Skill', todo_write: 'TodoWrite',
  ask_user_question: 'AskUserQuestion', request_scope: 'RequestScope',
};

function clonePayload(payload) {
  try { return JSON.parse(JSON.stringify(payload ?? {})); } catch { return {}; }
}

/** Pure: the payload the child gate should see on stdin. */
export function transformPayload(target, payload) {
  const p = clonePayload(payload);
  if (target === 'orchestrator-brief' && p.tool_name === 'run_subagent') {
    const input = p.tool_input && typeof p.tool_input === 'object' ? p.tool_input : {};
    p.tool_name = 'Agent';
    p.tool_input = {
      ...input,
      prompt: typeof input.task === 'string' ? input.task : '',
      description: typeof input.title === 'string' ? input.title : '',
    };
  } else if (target === 'roast-first') {
    if (typeof p.cwd !== 'string' || !p.cwd) p.cwd = PROJECT;
  } else if (target === 'gate-hook') {
    // Devin's live payloads carry no cwd (measured 2026-11-24: live denials
    // left no gate-log entries and a commit into an evidence-less target
    // landed). gate-hook's evidence verdict returns null without payload.cwd
    // — fail-open — so inject the resolved project dir. A real payload.cwd
    // is never overwritten.
    if (typeof p.cwd !== 'string' || !p.cwd) p.cwd = PROJECT;
    // The gate's classifier keys on ITS names: SHELL_TOOLS ('bash', ...) owns
    // evidence recording and LEDGER_WRITE_TOOLS owns the append-only guard.
    // 'exec' is in neither set — a test run through exec recorded NOTHING and
    // the veto could only ever deny (the CLAUDE_TOOL map existed but only the
    // 'impeccable' target applied it). The gate gets lowercase names; the
    // native name survives in harness_tool for the veto log.
    if (typeof p.tool_name === 'string' && CLAUDE_TOOL[p.tool_name]) {
      p.harness_tool ??= p.tool_name;
      p.tool_name = CLAUDE_TOOL[p.tool_name].toLowerCase();
    }
    if (p.hook_event_name === 'PostToolUse' && p.tool_response && typeof p.tool_response === 'object') {
      const tr = { ...p.tool_response };
      if (typeof tr.output === 'string' && tr.stdout === undefined) tr.stdout = tr.output;
      // Devin's `success` boolean is tool-invocation success, not the command's
      // exit code — and the gate trusts an explicit exitCode FIRST (roast r1
      // F8), so `success ? 0 : 1` laundered every green claim into forged
      // evidence. Never fabricate a zero: unknown exit records NOTHING and is
      // insufficient for allow. A failure stays honest red — surface `error`
      // (or the bare `success:false`) as metadata.error so the recorded-false
      // path still kills stale evidence.
      if (tr.success === false && tr.metadata?.error === undefined) {
        tr.metadata = { ...(tr.metadata ?? {}), error: typeof tr.error === 'string' && tr.error ? tr.error : true };
      }
      // Devin's exec envelope ends with the harness's own marker line
      // `Exit code: N` — measured live 2026-12-13 (upstream adopter report):
      // tool_response.output is "Output from command in shell <id>:\n...\n\nExit code: 0".
      // Extract ONLY the final line (trailing whitespace tolerated): the
      // harness appends it AFTER the command's own output, so an earlier
      // matching line is command output — spoofable — while the final one is
      // the harness's numeric truth. This is extraction, never inference:
      // `success` alone still fabricates nothing, and a missing/truncated
      // marker simply records nothing (strict stays strict).
      if (tr.exitCode === undefined && typeof tr.stdout === 'string') {
        const tail = /(?:^|\n)Exit code: (-?\d+)$/.exec(tr.stdout.replace(/\s+$/, ''));
        if (tail) tr.exitCode = Number(tail[1]);
      }
      p.tool_response = tr;
    }
  } else if (target === 'impeccable' && typeof p.tool_name === 'string') {
    p.tool_name = CLAUDE_TOOL[p.tool_name] ?? p.tool_name;
  }
  return { payload: p };
}

/** Pure: rewrites the Claude/Codex deny shape into Devin's block contract. */
export function translateChildOutput(stdout, code) {
  if (code !== 0) return { stdout, code };
  const text = String(stdout ?? '').trim();
  if (!text.startsWith('{')) return { stdout, code };
  let obj;
  try { obj = JSON.parse(text); } catch { return { stdout, code }; }
  const hso = obj?.hookSpecificOutput;
  if (hso?.permissionDecision === 'deny') {
    const reason = String(hso.permissionDecisionReason ?? 'denied by policy');
    return { stdout: JSON.stringify({ decision: 'block', reason }) + '\n', code: 0 };
  }
  return { stdout, code };
}

export const TARGETS = Object.freeze({
  'gate-hook': { argv: [process.execPath, join(TNA, 'plugin', 'scripts', 'gate-hook.mjs')], stdin: 'payload' },
  // done-gate ships devin-native payloads (no claude-name translation: the
  // script reads exec/write/edit shapes directly) and its block decision is
  // already devin's own contract, so no output rewrite applies either.
  'done-gate': { argv: [process.execPath, join(TNA, 'plugin', 'scripts', 'done-gate-devin.mjs')], stdin: 'payload' },
  'reinject': { argv: [process.execPath, join(TNA, 'scripts', 'reinject.mjs')], stdin: 'none', wrapContext: true, routerArgs: true },
  'orchestrator-brief': {
    argv: [process.execPath, firstExisting([join(TNA, 'plugin', 'scripts', 'orchestrator-brief.mjs'), join(PROJECT, 'scripts', 'orchestrator-brief.mjs')]), '--pretool'], stdin: 'payload',
  },
  'roast-first': {
    argv: [process.execPath, firstExisting([join(TNA, 'plugin', 'scripts', 'roast-first.mjs'), join(PROJECT, 'scripts', 'roast-first.mjs')])], stdin: 'payload',
  },
  'sentinel': { argv: [process.execPath, join(PROJECT, 'scripts', 'sentinel-guard.mjs'), '--hook'], stdin: 'none' },
  'impeccable': {
    argv: [SH_EXE, join(PROJECT, '.claude', 'skills', 'impeccable', 'scripts', 'impeccable'), 'hook'], stdin: 'payload',
  },
  'task-state': { argv: [process.execPath, join(PROJECT, 'scripts', 'task-state-guard.mjs')], stdin: 'none' },
  'restore': { argv: [SH_EXE, join(PROJECT, 'scripts', 'restore-tooling.sh')], stdin: 'none' },
  'jev-guard': { argv: [PYTHON_EXE, join(PROJECT, '.devin', 'scripts', 'jev-guard.py')], stdin: 'payload' },
});

function runTarget(target, rawStdin) {
  const def = TARGETS[target];
  if (!def) return { code: 0, stdout: '', stderr: '' };
  // `sh`/`python` exit 2 on a missing script and Devin reads exit 2 as a veto.
  if (!existsSync(def.argv[1])) {
    return { code: 0, stdout: '', stderr: `[devin-hook] ${target}: target missing, skipped: ${def.argv[1]}\n` };
  }

  let payload = {};
  try { payload = rawStdin.trim() ? JSON.parse(rawStdin) : {}; } catch { payload = {}; }
  const input = def.stdin === 'payload' ? JSON.stringify(transformPayload(target, payload).payload) : '';

  // reinject resolves router files next to ITSELF by default (repo-root —
  // right for the framework's own use). Installed under ~/.tna that default
  // finds nothing, and even in-repo it would inject the FRAMEWORK's laws into
  // the adopter's session. Explicit path arguments win, so hand it the
  // PROJECT's router files — the floor must be the adopter's own rules.
  let argv = def.argv;
  if (def.routerArgs) {
    // Keep in sync with ROUTER_CANDIDATES in scripts/doctor-checks.mjs — this
    // adapter is copied standalone into ~/.tna and cannot import repo modules.
    const routers = ['AGENTS.md', 'WORKFLOW.md', 'CLAUDE.md', 'GEMINI.md']
      .map((f) => join(PROJECT, f)).filter((p) => existsSync(p));
    argv = routers.length ? [...def.argv, ...routers] : def.argv;
  }

  const r = spawnSync(argv[0], argv.slice(1), {
    input, cwd: PROJECT, env: process.env, encoding: 'utf8',
    timeout: CHILD_TIMEOUT_MS, shell: false, windowsHide: true,
  });
  if (r.error) return { code: 0, stdout: '', stderr: `[devin-hook] ${target}: ${r.error.message}\n` };

  const stdout = r.stdout ?? '';
  if (def.wrapContext) {
    const hookEventName = typeof payload.hook_event_name === 'string' ? payload.hook_event_name : 'SessionStart';
    const text = stdout.trim();
    return {
      code: 0,
      stdout: text ? JSON.stringify({ hookSpecificOutput: { hookEventName, additionalContext: text } }) + '\n' : '',
      stderr: r.stderr ?? '',
    };
  }
  const t = translateChildOutput(stdout, r.status ?? 0);
  return { code: t.code, stdout: t.stdout, stderr: r.stderr ?? '' };
}

function main() {
  const target = process.argv[2];
  if (!target) return 0;
  let raw = '';
  try { raw = readFileSync(0, 'utf8'); } catch { raw = ''; }
  const r = runTarget(target, raw);
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.stderr) process.stderr.write(r.stderr);
  return r.code === 2 ? 2 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exit(main()); } catch { process.exit(0); }
}
