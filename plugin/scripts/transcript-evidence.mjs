/**
 * transcript-evidence.mjs — Codex rollout-journal evidence extraction (F2).
 * Codex's PostToolUse carries stdout without an exit signal; the rollout
 * jsonl pairs function_call/function_call_output with "Process exited with
 * code N". Completed runs replay once through observeAfter; unpaired or
 * unknown entries record nothing.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { bindingFields } from './evidence-binding.mjs';

const PENDING_FILE = 'tna-transcript-pending.json';
const SEEN_FILE = 'tna-transcript-seen.json';

function readMap(cwd, name) {
  try {
    const p = JSON.parse(readFileSync(join(cwd, '.trust', name), 'utf8'));
    return p && typeof p === 'object' && !Array.isArray(p) ? p : {};
  } catch { return {}; }
}

function writeMap(cwd, name, value) {
  try {
    mkdirSync(join(cwd, '.trust'), { recursive: true });
    writeFileSync(join(cwd, '.trust', name), JSON.stringify(value, null, 2) + '\n');
  } catch { /* observation metadata never breaks the gate */ }
}

function scanJournal(transcriptPath) {
  let lines;
  try { lines = readFileSync(transcriptPath, 'utf8').split('\n'); } catch { return null; }
  const calls = new Map();
  const outputs = new Map();
  for (const line of lines) {
    if (!line.includes('function_call')) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    const p = entry?.payload;
    if (!p || typeof p !== 'object') continue;
    if (p.type === 'function_call' && typeof p.call_id === 'string') {
      try {
        const args = typeof p.arguments === 'string' ? JSON.parse(p.arguments) : p.arguments;
        if (typeof args?.cmd === 'string') calls.set(p.call_id, args.cmd);
      } catch { /* unparseable arguments carry no command */ }
    } else if (p.type === 'function_call_output' && typeof p.call_id === 'string' && typeof p.output === 'string') {
      const m = /Process exited with code (\d+)/.exec(p.output);
      if (m) outputs.set(p.call_id, { exitCode: Number(m[1]), output: p.output });
    }
  }
  return { calls, outputs };
}

/** Failed Execute tool_results in a Droid session journal (Droid skips PostToolUse on failure). */
function scanDroidFailures(transcriptPath) {
  let lines;
  try { lines = readFileSync(transcriptPath, 'utf8').split('\n'); } catch { return []; }
  const calls = new Map();
  const failed = [];
  for (const line of lines) {
    if (!line.includes('"tool_use"') && !line.includes('"tool_result"')) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    const content = entry?.message?.content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (!block || typeof block !== 'object') continue;
      if (block.type === 'tool_use' && block.name === 'Execute' && typeof block.id === 'string' && typeof block.input?.command === 'string') {
        calls.set(block.id, block.input.command);
      } else if (block.type === 'tool_result' && block.is_error === true && typeof block.tool_use_id === 'string') {
        const cmd = calls.get(block.tool_use_id);
        if (!cmd) continue;
        const text = typeof block.content === 'string' ? block.content : JSON.stringify(block.content ?? '');
        const code = Number(/(?:exit code:?\s*|exited with code\s*)(\d+)/i.exec(text)?.[1] ?? 1);
        failed.push({ callId: block.tool_use_id, cmd, exitCode: code || 1, text });
      }
    }
  }
  return failed;
}

/** The exit code recorded for one tool_use_id, or null when unknown. */
export function codexTranscriptExit(transcriptPath, toolUseId) {
  if (typeof transcriptPath !== 'string' || typeof toolUseId !== 'string') return null;
  const scanned = scanJournal(transcriptPath);
  if (!scanned) return null;
  return scanned.outputs.get(toolUseId)?.exitCode ?? null;
}

/** Snapshot the tree a Codex shell call ran against before its journal output exists. */
export function recordPendingTranscriptRun(cwd, { transcriptPath, toolUseId, command } = {}) {
  if (!cwd || typeof cwd !== 'string') return;
  if (typeof transcriptPath !== 'string' || !transcriptPath) return;
  if (typeof toolUseId !== 'string' || !toolUseId || typeof command !== 'string' || !command) return;
  const fields = bindingFields(cwd);
  if (!/^[a-f0-9]{64}$/.test(String(fields.treeHash ?? ''))) return;
  const map = readMap(cwd, PENDING_FILE);
  map[toolUseId] = { transcriptPath, command, fields, ts: Date.now() };
  const kept = Object.entries(map).sort((a, b) => (b[1]?.ts ?? 0) - (a[1]?.ts ?? 0)).slice(0, 64);
  writeMap(cwd, PENDING_FILE, Object.fromEntries(kept));
}

/** Replay each completed journal run once through observeAfter, bound to its PostToolUse snapshot. */
export function reconcileTranscriptEvidence(cwd, transcriptPath, observeAfter) {
  if (typeof cwd !== 'string' || !cwd) return;
  if (typeof observeAfter !== 'function' || typeof transcriptPath !== 'string') return;
  const scanned = scanJournal(transcriptPath);
  if (!scanned) return;
  const seenMap = readMap(cwd, SEEN_FILE);
  const seen = new Set(Array.isArray(seenMap[transcriptPath]) ? seenMap[transcriptPath] : []);
  const pending = readMap(cwd, PENDING_FILE);
  let pendingChanged = false;
  for (const [callId, cmd] of scanned.calls) {
    const out = scanned.outputs.get(callId);
    if (!out || seen.has(callId)) continue;
    const snap = pending[callId];
    const binding = snap && snap.command === cmd ? snap.fields : null;
    try {
      observeAfter(cwd, { tool: 'Bash', args: { command: cmd } }, {
        metadata: { error: null, exitCode: out.exitCode },
        stdout: out.output,
        exitCode: out.exitCode,
      }, binding ? { binding } : undefined);
    } catch { /* one bad entry never stops the rest */ }
    seen.add(callId);
    if (snap) { delete pending[callId]; pendingChanged = true; }
  }
  for (const failure of scanDroidFailures(transcriptPath)) {
    if (seen.has(failure.callId)) continue;
    try {
      observeAfter(cwd, { tool: 'Bash', args: { command: failure.cmd } }, {
        metadata: { error: 'tool failed', exitCode: failure.exitCode },
        stdout: failure.text,
        exitCode: failure.exitCode,
      });
    } catch { /* one bad entry never stops the rest */ }
    seen.add(failure.callId);
  }
  seenMap[transcriptPath] = [...seen]; // no cap: dropping old ids replays old journal entries on later calls
  writeMap(cwd, SEEN_FILE, seenMap);
  if (pendingChanged) writeMap(cwd, PENDING_FILE, pending);
}
