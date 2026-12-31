#!/usr/bin/env node
/**
 * done-gate-claude — the done-gate as a Claude Code Stop hook (xwf-06).
 *
 * Claude Code fires Stop with {session_id, transcript_path, stop_hook_active}
 * on stdin (measured live 2026-12-04 on claude 2.1.334 in print mode). The
 * transcript is JSONL: mixed entry types. Claude entries carry user/assistant
 * directly in `type`; Droid entries carry `type:'message'` with the role in
 * `message.role`. User content is a string or text/tool-result block array;
 * assistant blocks are {type:'text'} / {type:'tool_use', name}.
 *
 * The classification is the canonical done-gate logic (CLAIM_PATTERNS,
 * evidence-tools-this-turn) reused verbatim from scripts/done-gate.mjs —
 * one table, no drift. The adapter only normalizes the transcript shape.
 *
 * Contract:
 *   - completion claim in the last assistant text + no evidence-class tool
 *     call this turn → {"decision":"block","reason":<correction>} on stdout
 *   - stop_hook_active true → allow (the correction is already in flight —
 *     blocking again loops forever)
 *   - every error fail-open: a gate that wedges sessions is worse than one
 *     that misses a check
 *
 * Guard rail parity with done-enforce: one correction per distinct claim is
 * the model's accountability problem after the first block — the hook blocks
 * once per stop, the transcript records whether it complied.
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { findClaim, lastAssistantText, evidenceToolsThisTurn } from './done-gate.mjs';
import { commandRunsFromTranscript, evaluateSettlement } from './settlement.mjs';

export const MAX_SETTLEMENT_CORRECTIONS = 4;

function fingerprint(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36);
}

export const CLAUDE_CORRECTION =
  'TNA done-gate: this turn claimed completion WITHOUT a verifying tool call in the same turn. ' +
  'Run the appropriate verification command now (tests/typecheck/lint/build), read its output, ' +
  'then restate the completion claim based on that evidence. Do not repeat the claim without evidence.';

/** Normalize Claude transcript JSONL into the canonical message shape. */
export function normalizeTranscript(text) {
  const out = [];
  for (const line of String(text ?? '').split('\n')) {
    if (!line.trim()) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    const claudeType = entry?.type === 'user' || entry?.type === 'assistant' ? entry.type : null;
    const droidRole = entry?.type === 'message' && (entry.message?.role === 'user' || entry.message?.role === 'assistant') ? entry.message.role : null;
    const type = claudeType ?? droidRole;
    if (!type) continue;
    const content = entry.message?.content;
    if (type === 'user') {
      if (typeof content === 'string') {
        out.push({ type: 'user', text: content });
      } else if (Array.isArray(content)) {
        const text = content
          .filter((b) => b?.type === 'text' && typeof b.text === 'string')
          .map((b) => b.text)
          .join('\n');
        // Droid carries tool results and completion noise as role:user entries
        // with [] or tool_result blocks. Those are transport carriers, not a
        // new human turn — only real text blocks reset the evidence boundary.
        if (text.trim()) out.push({ type: 'user', text });
      }
      continue;
    }
    // assistant: map tool_use blocks onto the canonical 'tool' shape
    const blocks = Array.isArray(content) ? content : [];
    out.push({
      type: 'assistant',
      content: blocks.map((b) => {
        if (b?.type === 'text') return { type: 'text', text: b.text ?? '' };
        if (b?.type === 'tool_use') {
          return {
            type: 'tool',
            name: String(b.name ?? '').toLowerCase(),
            ...(b.input && typeof b.input === 'object' ? { input: b.input } : {}),
          };
        }
        return { type: b?.type ?? 'other' };
      }),
    });
  }
  return out;
}

/** Pure verdict over a normalized transcript + payload flags. */
export function stopVerdict(messages, { stopHookActive = false } = {}) {
  if (stopHookActive) return { allow: true, reason: 'correction already in flight (stop_hook_active)' };
  const text = lastAssistantText(messages);
  if (!text) return { allow: true, reason: 'no assistant text — nothing to grade' };
  const claim = findClaim(text);
  if (!claim) return { allow: true, reason: 'no completion claim — gate open' };
  const used = evidenceToolsThisTurn(messages);
  if (used.size > 0) return { allow: true, reason: `claim "${claim}" backed by evidence tools this turn (${[...used].join(',')})` };
  return { allow: false, reason: `${CLAUDE_CORRECTION} (claim seen: "${claim}")` };
}

/**
 * R1 Stop verdict: a completion claim needs the 4-block receipt AND a fresh
 * allowlisted gate run in the same turn. This is stricter than `stopVerdict`
 * (the legacy any-evidence check) and is what the Stop hook now uses.
 */
export function settleVerdict(messages, { stopHookActive = false, commandRuns, cwd = process.cwd(), state } = {}) {
  if (stopHookActive) return { allow: true, reason: 'correction already in flight (stop_hook_active)' };
  const text = lastAssistantText(messages);
  if (!text) return { allow: true, reason: 'no assistant text — nothing to grade' };
  const v = evaluateSettlement({ text, messages, commandRuns, cwd, mode: 'block' });
  if (v.allow) return { allow: true, reason: v.reason };
  // Anti-loop parity with the devin adapter: one correction per debt
  // fingerprint, cap 4 per session. A repeated block for the same unmet claim
  // would only teach the session that the gate cannot be satisfied.
  if (state && typeof state === 'object') {
    const corrected = Array.isArray(state.corrected) ? state.corrected : (state.corrected = []);
    const corrections = Number(state.corrections ?? 0);
    const fp = fingerprint(`${v.claim ?? ''}\n${v.reason}`);
    if (corrected.includes(fp)) return { allow: true, reason: 'anti-loop: the correction for this claim was already issued' };
    if (corrections >= MAX_SETTLEMENT_CORRECTIONS) return { allow: true, reason: 'anti-loop: correction cap reached for this session' };
    corrected.push(fp);
    state.corrections = corrections + 1;
  }
  return { allow: false, reason: v.reason };
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'))) {
  let input = '';
  process.stdin.on('data', (c) => { input += c; });
  process.stdin.on('end', async () => {
    try {
      const payload = JSON.parse(input || '{}');
      const tp = payload.transcript_path;
      if (!tp || !existsSync(tp)) process.exit(0); // fail-open
      const raw = readFileSync(tp, 'utf8');
      const messages = normalizeTranscript(raw);
      const statePath = process.env.TNA_DONE_GATE_STATE || `${tp}.tna-done-gate.json`;
      let state = { corrected: [], corrections: 0 };
      try { if (existsSync(statePath)) state = { ...state, ...JSON.parse(readFileSync(statePath, 'utf8')) }; } catch { /* fail-open */ }
      const v = settleVerdict(messages, {
        stopHookActive: payload.stop_hook_active === true,
        commandRuns: commandRunsFromTranscript(raw),
        cwd: typeof payload.cwd === 'string' && payload.cwd ? payload.cwd : process.cwd(),
        state,
      });
      if (!v.allow) {
        try { writeFileSync(statePath, JSON.stringify(state)); } catch { /* state persistence is best-effort */ }
        process.stdout.write(JSON.stringify({ decision: 'block', reason: v.reason }) + '\n');
      }
      process.exit(0);
    } catch {
      process.exit(0); // fail-open on every error
    }
  });
}
