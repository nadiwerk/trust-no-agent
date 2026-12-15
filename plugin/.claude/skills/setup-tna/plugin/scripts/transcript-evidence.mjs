/**
 * transcript-evidence.mjs — codex rollout-journal evidence extraction (F2).
 *
 * Measured live 2026-12-15 on codex-cli 0.177.4: the PostToolUse payload's
 * tool_response carries stdout only — no exit signal at all (a green run is
 * bare output, a nonzero run can be empty). The same payload names
 * transcript_path + tool_use_id, and the rollout jsonl records
 * function_call_output entries keyed by call_id whose output text embeds
 * "Process exited with code N" (no brackets — unlike droid's). Two consumers:
 *
 *   codexTranscriptExit       — the direct PostToolUse fallback: exit code for
 *                               one tool_use_id, or null when the entry is not
 *                               (yet) in the journal. Measured timing: the
 *                               journal write lands only AFTER the hook
 *                               returns, so this fallback is the rare path.
 *   reconcileTranscriptEvidence — the reliable path: by the time the NEXT
 *                               gated action reaches PreToolUse the journal
 *                               pair exists. Pairs function_call/outputs and
 *                               replays completed runs through the caller's
 *                               observeAfter, so purity, anti-laundering and
 *                               freshness doctrine stay in exactly one place.
 *
 * Unknown or unpaired entries record nothing — F8 doctrine unchanged.
 */

import { readFileSync } from 'node:fs';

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

/** The exit code recorded for one tool_use_id, or null when unknown. */
export function codexTranscriptExit(transcriptPath, toolUseId) {
  if (typeof transcriptPath !== 'string' || typeof toolUseId !== 'string') return null;
  const scanned = scanJournal(transcriptPath);
  if (!scanned) return null;
  return scanned.outputs.get(toolUseId)?.exitCode ?? null;
}

/**
 * Replay every completed journal run through observeAfter (the same doctrine
 * the PostToolUse recorder uses). Never throws — reconciliation must not
 * break the gate path it serves.
 */
export function reconcileTranscriptEvidence(cwd, transcriptPath, observeAfter) {
  if (typeof observeAfter !== 'function' || typeof transcriptPath !== 'string') return;
  const scanned = scanJournal(transcriptPath);
  if (!scanned) return;
  for (const [callId, cmd] of scanned.calls) {
    const out = scanned.outputs.get(callId);
    if (!out) continue;
    try {
      observeAfter(cwd, { tool: 'Bash', args: { command: cmd } }, {
        metadata: { error: null, exitCode: out.exitCode },
        stdout: out.output,
        exitCode: out.exitCode,
      });
    } catch { /* one bad entry never stops the rest */ }
  }
}
