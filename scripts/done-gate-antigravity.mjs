#!/usr/bin/env node
/**
 * done-gate-antigravity — the done-gate as an Antigravity (agy) Stop hook.
 *
 * Antigravity fires `Stop` when the execution loop is about to terminate and
 * accepts {"decision":"continue","reason":...} to re-enter the loop
 * (https://antigravity.google/docs/hooks/#stop, read 2026-12-24). That is the
 * same blocking seam Claude Code's Stop hook uses, which is why K4 (a closing
 * claim with no evidence) and K6 (receipt at end of turn) are enforceable on
 * agy at all — an earlier capability note claimed agy had no Stop event and
 * that claim is superseded here.
 *
 * The payload carries `transcriptPath` (app_data_dir/brain/<conversationId>/
 * .system_generated/logs/transcript.jsonl) with the flat measured row shape:
 *   {step_index, source, type, content, tool_calls, exit_code}
 * `source` is USER_EXPLICIT / MODEL / SYSTEM_SDK; tool calls ride on a MODEL
 * PLANNER_RESPONSE row as tool_calls[{name,args}], and the matching result is
 * the following GENERIC row carrying `exit_code`.
 *
 * Contract: FAIL-OPEN. Every error, a missing transcript, a non-idle loop and
 * an already-continuing turn all allow the stop. Only a real unsettled claim
 * blocks. A gate that wedges the session is worse than one that misses a
 * check, and agy logs-and-ignores hook failures, so an explicit `{}` is the
 * honest allow.
 */
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { lastAssistantText } from './done-gate.mjs';
import { evaluateSettlement } from './settlement.mjs';

const TOOL_MAP = {
  run_command: 'bash',
  write_to_file: 'write',
  write_file: 'write',
  create_file: 'write',
  replace_file_content: 'edit',
  multi_replace_file_content: 'multiedit',
};

const rows = (text) => String(text ?? '')
  .split('\n')
  .filter((line) => line.trim())
  .map((line) => { try { return JSON.parse(line); } catch { return null; } })
  .filter(Boolean);

/** Assistant/user/both text of one agy row, `<USER_REQUEST>` unwrapped. */
function rowText(value) {
  let text = typeof value === 'string' ? value : '';
  const wrapped = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i.exec(text);
  if (wrapped) text = wrapped[1];
  else if (/<ADDITIONAL_METADATA>/.test(text)) text = '';
  return text.trim();
}

const commandOfArgs = (args) => {
  const value = args?.CommandLine ?? args?.command;
  return typeof value === 'string' ? value.trim() : '';
};

/** Normalize an agy transcript into the canonical message shape. */
export function normalizeAgyTranscript(text) {
  const out = [];
  for (const entry of rows(text)) {
    const source = String(entry.source ?? '').toUpperCase();
    const type = String(entry.type ?? '').toUpperCase();
    const content = rowText(entry.content);
    if (/USER/.test(source) || type === 'USER_INPUT') {
      if (content) out.push({ type: 'user', text: content });
      continue;
    }
    if (!/MODEL/.test(source)) continue;
    const parts = [];
    if (content) parts.push({ type: 'text', text: content });
    for (const call of Array.isArray(entry.tool_calls) ? entry.tool_calls : []) {
      const name = String(call?.name ?? '');
      parts.push({ type: 'tool', name: TOOL_MAP[name] ?? name, input: call?.args ?? {} });
    }
    if (parts.length) out.push({ type: 'assistant', content: parts });
  }
  return out;
}

/**
 * Command runs of the LAST turn. A real user prompt resets the collected
 * runs; a MODEL row with tool_calls issues one; the following GENERIC row's
 * `exit_code` settles it. A call with no result stays ok:false — an issued
 * command is never a green run.
 */
export function commandRunsFromAgyTranscript(text) {
  const runs = [];
  // A PLANNER_RESPONSE can carry several tool calls; their results arrive as
  // the next GENERIC rows in the same order. Queue every call (command or not)
  // so a read_file result cannot shift a later exit code onto another command.
  const pending = [];
  let seq = 0;
  for (const entry of rows(text)) {
    const source = String(entry.source ?? '').toUpperCase();
    const type = String(entry.type ?? '').toUpperCase();
    if (/USER/.test(source) || type === 'USER_INPUT') {
      if (rowText(entry.content)) { runs.length = 0; pending.length = 0; }
      continue;
    }
    if (!/MODEL/.test(source)) continue;
    const calls = Array.isArray(entry.tool_calls) ? entry.tool_calls : [];
    if (calls.length) {
      for (const call of calls) {
        const command = commandOfArgs(call?.args);
        const run = command ? { command, ok: false, id: `agy-${entry.step_index ?? seq}-${seq}` } : null;
        if (run) runs.push(run);
        pending.push(run);
        seq += 1;
      }
      continue;
    }
    if (!pending.length || type === 'PLANNER_RESPONSE') continue;
    const run = pending.shift();
    if (!run) continue;
    if (entry.error || String(entry.status ?? '').toUpperCase() === 'ERROR') {
      run.ok = false;
    } else if (entry.exit_code !== undefined) {
      run.ok = Number(entry.exit_code) === 0 && !entry.error;
    }
  }
  return runs;
}

/**
 * @returns {{allow:boolean, reason:string, claim?:string|null}}
 */
export function stopVerdict(payload, { cwd = process.cwd() } = {}) {
  const p = payload && typeof payload === 'object' ? payload : {};
  // Loop guard: this turn is already a continuation triggered by an earlier
  // Stop hook, so blocking again would spin the execution loop forever.
  if (p.continuationActive === true) return { allow: true, reason: 'correction already in flight (continuationActive)' };
  // Background commands or async tasks are still running: the turn is not
  // over yet, so there is no closing claim to grade.
  if (p.fullyIdle === false) return { allow: true, reason: 'execution loop not idle (fullyIdle:false)' };
  const transcriptPath = typeof p.transcriptPath === 'string' ? p.transcriptPath : '';
  if (!transcriptPath || !existsSync(transcriptPath)) return { allow: true, reason: 'no transcript to grade' };
  const raw = readFileSync(transcriptPath, 'utf8');
  const messages = normalizeAgyTranscript(raw);
  const text = lastAssistantText(messages);
  if (!text) return { allow: true, reason: 'no assistant text — nothing to grade' };
  const verdict = evaluateSettlement({
    text,
    messages,
    commandRuns: commandRunsFromAgyTranscript(raw),
    cwd: typeof p.cwd === 'string' && p.cwd ? p.cwd : cwd,
    mode: 'block',
  });
  return { allow: verdict.allow, reason: verdict.reason, claim: verdict.claim };
}

function main() {
  let input = '';
  try { input = readFileSync(0, 'utf8'); } catch { input = ''; }
  try {
    const payload = input.trim() ? JSON.parse(input) : {};
    const verdict = stopVerdict(payload, { cwd: process.cwd() });
    const out = verdict.allow ? {} : { decision: 'continue', reason: verdict.reason };
    process.stdout.write(JSON.stringify(out) + '\n');
  } catch {
    process.stdout.write('{}\n');
  }
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main());
}
