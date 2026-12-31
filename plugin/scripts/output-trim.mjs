#!/usr/bin/env node
/**
 * output-trim — PostToolUse hook: deterministic tool-output compression
 * (the input axis of the context budget, AGENTS.md §8).
 *
 * Prompt-side rules shrink what the agent WRITES; this shrinks what it READS.
 * Oversized tool results get their repetitive middle elided — head kept
 * (command context), tail kept (results/errors), error-looking lines salvaged
 * from the cut — and the trimmed version replaces what the model sees.
 * Deterministic, zero LLM, zero network. Small outputs pass through.
 *
 * Provenance: ported from a production adopter implementation (MIT). The
 * salvage regex in output-trim-core carries that adopter's measured patches —
 * failure markers their toolchains actually print (`✗` vitest glyph, npm
 * `ERR!` / `ELIFECYCLE`) that upstream's alternation missed and that were
 * being silently elided from the middle of compressed dumps. Keep them.
 *
 * Correctness guardrails (why this never touches Read/Edit/Write):
 *   - Read output feeds later Edit exact-match edits — eliding it makes the
 *     model edit text it never saw. Allowlist, never a blocklist.
 *   - Error lines in the elided middle are salvaged, capped, kept verbatim.
 *   - If compression doesn't shrink the output, the original is kept.
 *   - Never throws: a broken hook must not break the tool pipeline.
 *   - Elided originals spill to .trust/output-trim-spill/ so the dropped
 *     middle is greppable instead of re-running the command.
 *
 * Two tiers, applied in order (engine: output-trim-core.mjs):
 *   scrub (>1k)  — strip ANSI, minify pretty-printed JSON, collapse blank
 *                  runs, collapse ≥4 identical consecutive lines, collapse
 *                  ≥6 consecutive passing-test/progress lines.
 *   elide (>8k)  — head + tail + error salvage.
 * Plus dedup: a tool output byte-identical to that tool's previous output in
 * the same session is replaced by a marker — the content is already in
 * context.
 *
 * Mode/state, all under the project's .trust/ (never hard-fails):
 *   .trust/output-trim.json {"enabled": false}   — opt-out flag
 *   .trust/output-trim-stats.json                — savings ledger
 *   .trust/output-trim-spill/                    — elided originals (newest 40)
 *   .trust/output-trim-dedup/                    — per-session dedup state
 *
 * Env (all optional):
 *   OUTPUT_TRIM=0            — kill switch
 *   OUTPUT_TRIM_SCRUB=0      — disable the lossless scrub tier
 *   OUTPUT_TRIM_DEDUP=0      — disable duplicate-output markers
 *   OUTPUT_TRIM_MAX_CHARS    — outputs at/under this size are not elided
 *   OUTPUT_TRIM_HEAD_LINES / OUTPUT_TRIM_TAIL_LINES
 *   OUTPUT_TRIM_TOOLS=a,b    — override the tool allowlist (never unlocks
 *                              the read/write family — that invariant is
 *                              enforced, not defaulted)
 *   OUTPUT_TRIM_SPILL=0      — elide without writing the recovery copy
 *   OUTPUT_TRIM_STATE_DIR    — override the .trust state root (tests)
 *
 * OpenCode keeps its legacy pre-shared-engine env names as aliases so existing
 * OpenCode configs keep working: OUTPUT_TRIM_COMPRESS=0 (kill switch),
 * OUTPUT_TRIM_COMPRESS_TOOLS (allowlist override), OUTPUT_TRIM_COMPRESS_MAX_CHARS,
 * OUTPUT_TRIM_COMPRESS_HEAD_LINES, OUTPUT_TRIM_COMPRESS_TAIL_LINES,
 * OUTPUT_TRIM_COMPRESS_SCRUB=0, OUTPUT_TRIM_COMPRESS_DEDUP=0,
 * OUTPUT_TRIM_COMPRESS_SPILL=0, OUTPUT_TRIM_DEFAULT_MODE=on|off, and
 * OUTPUT_TRIM_FLAG_PATH. New callers should use the OUTPUT_TRIM_* names.
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import {
  limitsFor, toolAllowed, extractText, rebuildResponse, recordSavings,
  trimEnabled, stateRoot, dedupCheck, transform, trimText,
} from './output-trim-runtime.mjs';

export {
  THRESHOLDS, SCRUB_MIN, MIN_WIN, toolAllowed, limitsFor, extractText,
  rebuildResponse, scrub, duplicateMarker, compress, transform, trimText,
  recordSavings, trimEnabled, stateRoot,
} from './output-trim-runtime.mjs';

function isCopilotPayload(payload) {
  return payload && typeof payload === 'object' &&
    payload.toolResult && typeof payload.toolResult.textResultForLlm === 'string';
}

/**
 * Full pipeline on one hook payload → updated output string, or null to keep
 * the original. Fail-open on every path.
 */
export function processPayload(payload, cwd) {
  if (!payload || typeof payload !== 'object') return null;
  if (!trimEnabled(cwd)) return null;
  const stateDir = stateRoot(cwd);

  if (isCopilotPayload(payload)) {
    const toolName = payload.toolName;
    if (!toolAllowed(toolName)) return null;
    const text = payload.toolResult.textResultForLlm;
    if (!text) return null;
    const dup = dedupCheck(toolName, text, payload.sessionId, stateDir);
    if (dup != null && dup.length < text.length) return dup;
    return transform(text, limitsFor(), toolName, stateDir);
  }

  if (!toolAllowed(payload.tool_name)) return null;
  const text = extractText(payload.tool_response != null ? payload.tool_response : payload.tool_output);
  if (!text) return null;
  const dup = dedupCheck(payload.tool_name, text, payload.session_id, stateDir);
  if (dup != null && dup.length < text.length) return dup;
  return transform(text, limitsFor(), payload.tool_name, stateDir);
}

// ---- Wrapper-at-source mode (PreToolUse updatedInput) ----
// Harnesses without a PostToolUse rewrite field (Devin, and any host proven to
// honour updatedInput) get compression by replacing the shell command with a
// wrapper that runs the original under this script, trims the captured output,
// and exits with the child's exact exit code.
const POSIX_SIGNAL = /\n|<<|\$\(/;

function isPreToolUsePayload(payload) {
  return (payload?.hook_event_name ?? payload?.hookEventName) === 'PreToolUse';
}

export function rewritePreToolUse(payload, opts = {}) {
  try {
    if (!isPreToolUsePayload(payload)) return null;
    const toolName = typeof payload.tool_name === 'string' ? payload.tool_name : '';
    if (!toolAllowed(toolName)) return null;
    const input = payload.tool_input;
    if (!input || typeof input !== 'object') return null;
    if (input.shell_id) return null;
    if (input.timeout === 0) return null;
    const cmd = typeof input.command === 'string' ? input.command.trim() : '';
    if (!cmd) return null;
    const cwd = opts.cwd || payload.cwd || process.cwd();
    if (!trimEnabled(cwd)) return null;
    const self = fileURLToPath(import.meta.url);
    const b64 = Buffer.from(cmd, 'utf8').toString('base64');
    const sh = POSIX_SIGNAL.test(cmd) ? ' --sh' : '';
    const rewritten = `"${process.execPath}" "${self}" --wrap${sh} --b64 ${b64}`;
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        // Codex 0.180.0 and Droid reject a rewrite that omits the decision
        // (live-probed 2026-12-28: "PreToolUse Failed", original ran); the
        // allow decision never overrides a sibling veto's deny.
        permissionDecision: 'allow',
        updatedInput: { command: rewritten },
      },
    };
  } catch { return null; }
}

function posixShell() {
  const candidates = [
    process.env.OUTPUT_TRIM_SHELL,
    process.env.DEVIN_BASH_EXE,
    '/bin/bash',
    '/usr/bin/bash',
    'C:/Program Files/Git/bin/bash.exe',
    'C:/Program Files/Git/usr/bin/bash.exe',
  ];
  for (const c of candidates) if (c && existsSync(c)) return c;
  return true;
}

function parseWrapArgs(argv) {
  let useSh = false;
  let cmd = '';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--sh') useSh = true;
    else if (argv[i] === '--b64' && typeof argv[i + 1] === 'string') {
      try { cmd = Buffer.from(argv[i + 1], 'base64').toString('utf8').trim(); } catch { cmd = ''; }
      i++;
    } else if (argv[i] === '--') {
      cmd = argv.slice(i + 1).join(' ').trim();
      break;
    }
  }
  return { useSh, cmd };
}

function runWrapped(argv) {
  const { useSh, cmd } = parseWrapArgs(argv);
  if (!cmd) {
    process.stderr.write('output-trim: no command given\n');
    process.exit(2);
  }
  const cwd = process.env.DEVIN_PROJECT_DIR || process.cwd();
  const child = spawn(cmd, {
    shell: useSh ? posixShell() : true,
    stdio: ['inherit', 'pipe', 'pipe'],
    env: process.env,
  });
  let outBuf = '';
  let errBuf = '';
  child.stdout.on('data', (d) => { outBuf += d; });
  child.stderr.on('data', (d) => { errBuf += d; });
  child.on('error', (e) => {
    process.stderr.write(`output-trim: spawn failed: ${e.message}\n`);
    process.exit(1);
  });
  child.on('close', (code) => {
    const exitCode = code == null ? 1 : code;
    try {
      const sessionId = process.env.OUTPUT_TRIM_SESSION_ID || '';
      const out = trimText('Bash', outBuf, { cwd, sessionId }) ?? outBuf;
      const err = trimText('Bash', errBuf, { cwd, sessionId }) ?? errBuf;
      if (out) process.stdout.write(out);
      if (err) process.stderr.write(err);
    } catch {
      if (outBuf) process.stdout.write(outBuf);
      if (errBuf) process.stderr.write(errBuf);
    }
    process.exit(exitCode);
  });
}

function main() {
  if (process.argv.slice(2).includes('--wrap')) {
    runWrapped(process.argv.slice(2));
    return;
  }
  let input = '';
  process.stdin.on('data', (chunk) => { input += chunk; });
  process.stdin.on('end', () => {
    try {
      const payload = JSON.parse(input.replace(/^﻿/, ''));
      const cwd = payload.cwd || process.cwd();
      if (isPreToolUsePayload(payload)) {
        const rewritten = rewritePreToolUse(payload, { cwd });
        if (rewritten) process.stdout.write(JSON.stringify(rewritten) + '\n');
        return;
      }
      const updated = processPayload(payload, cwd);
      if (updated == null) return;

      if (isCopilotPayload(payload)) {
        const original = payload.toolResult.textResultForLlm;
        recordSavings(original.length - updated.length, stateRoot(cwd));
        // Echo back the result type we were handed — the compressor rewrites
        // text, never status.
        const resultType = payload.toolResult.resultType || 'success';
        process.stdout.write(JSON.stringify({
          modifiedResult: { resultType, textResultForLlm: updated },
        }));
        return;
      }

      const response = payload.tool_response != null ? payload.tool_response : payload.tool_output;
      const rebuilt = rebuildResponse(response, updated);
      if (rebuilt == null) return;
      const original = extractText(response);
      recordSavings(original.length - updated.length, stateRoot(cwd));
      process.stdout.write(JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PostToolUse',
          updatedToolOutput: rebuilt,
        },
      }));
    } catch { /* silent — never break the tool pipeline */ }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
