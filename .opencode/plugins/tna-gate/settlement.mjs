/**
 * settlement.mjs — R1: one completion verdict for every harness.
 *
 * A closing completion claim is only believable when the SAME turn shows the
 * 4-block receipt and a green allowlisted gate run. The old seams stopped at
 * "any evidence tool ran", which a `Read` call satisfies; the weak-model
 * failure this closes is a summary that names tests it never ran.
 *
 * Pure by construction: the text, this turn's command runs, and the gate
 * allowlist are inputs. Adapters normalize their own message/transcript shape
 * and call `evaluateSettlement`; no adapter carries its own claim table.
 */
import { findClaimMatches, lastAssistantText } from './done-gate.mjs';
import { repoGateCommands } from './receipt-enforcement.mjs';
import { parseReceipt } from './receipt-contract.mjs';
import { resolve } from 'node:path';
import { withEscape } from './denial-template.mjs';
import { EXEC_WRAPPERS, splitSegments, splitWords, stripHeredocBodies } from './action-gate-shell.mjs';
import { copyMoveDest, shellWriteTargets } from './action-gate-write.mjs';

/** R8: the infra unit's closing gate. Doctor is not a CI `run:` step (it
 *  inspects installed state), so it rides the settlement allowlist directly. */
export const DOCTOR_GATE = 'node scripts/doctor.mjs';
const INFRA_TOUCH = /(?:veto-hooks[\\/]|plugin[\\/]scripts[\\/]|skills[\\/]meta[\\/]|scripts[\\/]onboarding|onboarding\.mjs|sync-payloads\.mjs)/;

function messageText(message) {
  if (typeof message?.text === 'string') return message.text;
  const content = message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .filter((block) => block?.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text)
      .join('\n');
  }
  return '';
}

/**
 * A correction injected by the gate is not a new human task. Resetting the
 * turn on it would hide the infra work it is asking about (measured: the
 * second receipt was triggered by this exact boundary bug).
 */
const NEGATED_CLAIM = /(?:^|[^\w])(?:belum|tidak|bukan|gak|nggak|ga|not|never|no|isn't|is not|aren't|are not|wasn't|was not)\s+(?:(?:yet|lagi|masih|really|fully|completely)\s+)?$/i;

/** The completion claim in a message, ignoring negated progress statements. */
function completionClaim(text) {
  const src = String(text ?? '');
  for (const m of findClaimMatches(src)) {
    if (NEGATED_CLAIM.test(src.slice(0, m.index))) continue;
    return m.claim;
  }
  return null;
}

function isInjectedNotice(text) {
  return /^\s*(?:TNA|trust-no-agent|system-reminder|completion claim)\b/i.test(String(text ?? ''));
}

/**
 * The current turn starts at the last human-origin user text. Tool-result
 * carriers have no text; injected gate notices are not human.
 */
export function currentTurnMessages(messages) {
  const list = Array.isArray(messages) ? messages : [];
  let start = 0;
  for (let i = 0; i < list.length; i++) {
    const message = list[i];
    const role = message?.role ?? (message?.type === 'user' ? 'user' : '');
    if (role !== 'user') continue;
    const text = messageText(message);
    if (text.trim() && !isInjectedNotice(text)) start = i;
  }
  return list.slice(start);
}

const INFRA_WRITE_TOOLS = new Set([
  'write', 'write_file', 'writefile', 'write_to_file', 'edit', 'multiedit', 'multi_edit',
  'notebookedit', 'notebook_edit', 'create', 'create_file', 'str_replace_editor',
  'apply_patch', 'applypatch', 'replace', 'str_replace_based_edit_tool',
]);
const INFRA_SHELL_TOOLS = new Set(['bash', 'shell', 'exec', 'execute', 'exec_command', 'run_command', 'terminal']);
const PATH_KEYS = ['file_path', 'filePath', 'path', 'Path', 'TargetFile', 'notebook_path', 'target_file', 'targetFile', 'filename', 'file'];

function isToolCallPart(part) {
  const type = String(part?.type ?? '').toLowerCase();
  return type === 'tool' || type === 'tool_use' || type === 'toolcall' || type.includes('tool_call') || type.includes('tool-call');
}

function toolInputOfPart(part) {
  const input = part?.input ?? part?.arguments ?? part?.args ?? part?.state?.input;
  return input && typeof input === 'object' ? input : null;
}

function pathsOfInput(input) {
  const paths = [];
  for (const key of PATH_KEYS) {
    if (typeof input?.[key] === 'string' && input[key]) paths.push(input[key]);
  }
  const patch = input?.command ?? input?.patch ?? input?.input;
  if (typeof patch === 'string') {
    for (const line of patch.split(/\r?\n/)) {
      const m = /^\*\*\* (?:Add|Update|Delete) File:\s*(.+)$/.exec(line)
        ?? /^\+\+\+ b\/(.+)$/.exec(line)
        ?? /^--- a\/(.+)$/.exec(line);
      if (m) paths.push(m[1].trim());
    }
  }
  return paths;
}

function shellTouchesInfra(command) {
  for (const raw of splitSegments(stripHeredocBodies(String(command ?? '')))) {
    const segment = raw.trim().replace(/[)`]+$/, '');
    if (!segment) continue;
    const words = splitWords(segment);
    let i = 0;
    while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i])) i++;
    while (i < words.length && EXEC_WRAPPERS.has(words[i].toLowerCase())) {
      i++;
      while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i])) i++;
      while (i < words.length && words[i].startsWith('-')) i++;
    }
    const prog = i < words.length ? words[i].toLowerCase().replace(/^.*[\\/]/, '').replace(/\.exe$/, '') : '';
    const targets = shellWriteTargets(prog, words, i, segment);
    const copyDest = prog ? copyMoveDest(prog, words, i) : null;
    if (copyDest) targets.push(copyDest);
    if (targets.some((t) => INFRA_TOUCH.test(String(t).replace(/\\/g, '/')))) return true;
  }
  return false;
}

/**
 * Did this turn actually WRITE into the infra surface (adapters/payloads/
 * installer)? Only tool inputs of write/edit/patch calls (and real shell write
 * targets) count — a read-only audit that merely names the same paths in prose
 * or in a Read call is not a change.
 */
function touchedInfra(messages) {
  try {
    for (const msg of currentTurnMessages(messages)) {
      const content = Array.isArray(msg?.content) ? msg.content : [];
      for (const part of content) {
        if (!isToolCallPart(part)) continue;
        const name = String(part?.name ?? '').toLowerCase();
        const input = toolInputOfPart(part);
        if (!input) continue;
        if (INFRA_WRITE_TOOLS.has(name)) {
          if (pathsOfInput(input).some((p) => INFRA_TOUCH.test(String(p).replace(/\\/g, '/')))) return true;
        } else if (INFRA_SHELL_TOOLS.has(name) && typeof input.command === 'string') {
          if (shellTouchesInfra(input.command)) return true;
        }
      }
    }
    return false;
  } catch {
    return false;
  }
}

const SAFE_CD = /^\s*cd\s+(?:"([^"]+)"|'([^']+)'|(\S+))\s*&&\s*/i;

/**
 * Strip only a `cd <this project> &&` prefix. A `;`, `|`, `&`, `||`, or a
 * `cd` to another directory stays in the remainder and cannot match a gate.
 */
export function normalizeGateCommand(command, cwd = process.cwd()) {
  let rest = String(command ?? '').trim();
  const root = resolve(cwd);
  for (;;) {
    const match = SAFE_CD.exec(rest);
    if (!match) return rest;
    const target = match[1] ?? match[2] ?? match[3];
    let absolute;
    try { absolute = resolve(root, target); } catch { return rest; }
    if (absolute !== root) return rest;
    rest = rest.slice(match[0].length).trim();
  }
}

/** The 4-block chat receipt, or the one-line fast form (docs/chat-receipt.md).
 *  Delegates to the single receipt contract shared with ledger/validator. */
export function parseSettlementReceipt(text, gates) {
  const allow = gates instanceof Set ? gates : new Set(gates ?? []);
  const parsed = parseReceipt(text, { gates: allow });
  return { blocks: parsed.blocks, missing: parsed.missing, commands: parsed.commands };
}

const commandOf = (part) => {
  const input = part?.input ?? part?.arguments ?? part?.args ?? part?.state?.input ?? {};
  return typeof input?.command === 'string' ? input.command.trim() : '';
};

function runFrom(part, ok = false) {
  const command = commandOf(part);
  if (!command) return null;
  return { command, ok, id: part?.id ?? part?.toolCallId ?? part?.tool_use_id ?? part?.callId ?? '' };
}

function stateRunOk(state) {
  if (!state || typeof state !== 'object') return null;
  if (state.error || state.isError === true || state.is_error === true || state.status === 'error') return false;
  const exit = state.metadata?.exit ?? state.exit_code ?? state.exitCode;
  if (exit !== undefined && exit !== null) return exit === 0;
  return state.status === 'completed' ? true : null;
}

function resultOk(part) {
  if (part?.is_error === true || part?.isError === true || part?.error) return false;
  const exit = part?.metadata?.exit ?? part?.exit_code ?? part?.exitCode;
  if (exit !== undefined && exit !== null) return exit === 0;
  const state = stateRunOk(part?.state);
  return state !== false;
}

/**
 * Command runs from a normalized message list. Tool calls and their results
 * are paired by id; a call with no result stays `ok:false` — an issued command
 * is not a green run.
 */
export function commandRunsFromMessages(messages) {
  const runs = [];
  const byId = new Map();
  for (const msg of Array.isArray(messages) ? messages : []) {
    const parts = Array.isArray(msg?.content) ? msg.content : (Array.isArray(msg?.parts) ? msg.parts : []);
    for (const part of parts) {
      const type = String(part?.type ?? '').toLowerCase();
      const name = String(part?.name ?? '').toLowerCase();
      const isCall = type === 'tool' || type === 'tool_use' || type.includes('toolcall') || type.includes('tool_call') || type.includes('tool-call');
      if (isCall && name !== 'read' && name !== 'write' && name !== 'edit') {
        const run = runFrom(part);
        if (run) {
          const stateOk = stateRunOk(part?.state);
          if (stateOk !== null) run.ok = stateOk;
          runs.push(run);
          if (run.id) byId.set(run.id, run);
        }
      }
      if (type.includes('toolresult') || type.includes('tool_result') || type.includes('tool-result')) {
        const id = part?.tool_use_id ?? part?.toolCallId ?? part?.callId ?? part?.id ?? '';
        const run = byId.get(id);
        if (run) run.ok = resultOk(part);
      }
    }
  }
  return runs;
}

/**
 * Command runs from a Claude/Droid JSONL transcript. Only the LAST turn
 * counts: a real user text entry resets the collected runs, while tool-result
 * carriers (user entries with no text) do not.
 */
export function commandRunsFromTranscript(text) {
  const runs = [];
  const byId = new Map();
  for (const line of String(text ?? '').split('\n')) {
    if (!line.trim()) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    const role = entry?.type === 'user' || entry?.type === 'assistant'
      ? entry.type
      : entry?.type === 'message' ? entry?.message?.role : null;
    const content = entry?.message?.content ?? entry?.content;
    if (role === 'user') {
      const blocks = Array.isArray(content) ? content : [];
      const hasText = typeof content === 'string' && content.trim()
        || blocks.some((b) => b?.type === 'text' && typeof b?.text === 'string' && b.text.trim());
      if (hasText) { runs.length = 0; byId.clear(); }
      for (const b of blocks) {
        if (b?.type !== 'tool_result') continue;
        const id = b?.tool_use_id ?? b?.toolCallId ?? b?.id ?? '';
        const run = byId.get(id);
        if (run) run.ok = resultOk(b);
      }
      continue;
    }
    if (role !== 'assistant') continue;
    for (const b of Array.isArray(content) ? content : []) {
      if (b?.type !== 'tool_use' && b?.type !== 'toolCall') continue;
      const run = runFrom(b);
      if (run) { runs.push(run); if (run.id) byId.set(run.id, run); }
    }
  }
  return runs;
}

/**
 * @returns {{allow:boolean, action:'allow'|'block'|'warn', claim:string|null,
 *   receipt?:object, green?:string[], reason:string}}
 */
export function evaluateSettlement({
  text, messages, commandRuns, cwd = process.cwd(), mode = 'block', gates,
} = {}) {
  if (String(mode).toLowerCase() === 'off') return { allow: true, action: 'allow', claim: null, reason: 'settlement gate off' };
  const closing = typeof text === 'string' ? text : lastAssistantText(Array.isArray(messages) ? messages : []);
  const claim = completionClaim(closing);
  if (!claim) return { allow: true, action: 'allow', claim: null, reason: 'no completion claim — work may continue without a receipt' };

  const allow = new Set([...(gates || repoGateCommands({ root: cwd })), DOCTOR_GATE]);
  const turn = Array.isArray(messages) ? currentTurnMessages(messages) : [];
  const assistantTexts = [];
  for (const msg of turn) {
    const role = msg?.role ?? (msg?.type === 'assistant' ? 'assistant' : '');
    if (role !== 'assistant') continue;
    const t = messageText(msg);
    if (t.trim()) assistantTexts.push(t);
  }
  if (!assistantTexts.length || assistantTexts[assistantTexts.length - 1] !== closing) assistantTexts.push(closing);
  let receipt = parseSettlementReceipt(closing, allow);
  // One valid receipt closes a follow-up claim for the same unit: when the
  // closing text carries no receipt at all, the latest full receipt written
  // earlier in this turn is the unit's receipt.
  if (!Object.values(receipt.blocks).some(Boolean)) {
    for (let i = assistantTexts.length - 2; i >= 0; i--) {
      const cand = parseSettlementReceipt(assistantTexts[i], allow);
      if (cand.blocks.verdict && cand.blocks.evidence && cand.blocks.open && cand.blocks.next) {
        receipt = cand;
        break;
      }
    }
  }
  const runs = Array.isArray(commandRuns) ? commandRuns : commandRunsFromMessages(messages);
  const green = runs
    .filter((r) => r?.ok)
    .map((r) => normalizeGateCommand(r.command, cwd))
    .filter((command) => allow.has(command));
  const cited = receipt.commands.filter((cmd) => green.includes(cmd));
  const fast = !receipt.blocks.evidence && !receipt.blocks.open && !receipt.blocks.next
    && /^\s*\*\*(?:✅|❌)/m.test(closing);

  const errors = [];
  if (!fast && receipt.missing.length) errors.push(`missing receipt block(s): ${receipt.missing.join(', ')}`);
  if (!receipt.commands.length) errors.push('no allowlisted gate is cited in Evidence');
  if (receipt.commands.length && !cited.length) errors.push(`the cited gate(s) did not run green this turn: ${receipt.commands.join(', ')}`);
  if (!green.length) errors.push('no allowlisted gate ran green this turn');
  if (touchedInfra(messages) && !green.includes(DOCTOR_GATE)) {
    errors.push(`infra unit touched adapters/payload/onboarding — run ${DOCTOR_GATE} green in THIS turn and cite it`);
  }
  if (!errors.length) {
    return { allow: true, action: 'allow', claim, receipt, green, reason: `claim "${claim}" backed by a receipt and a fresh allowlisted gate` };
  }
  const hasAnyReceipt = fast || Object.values(receipt.blocks).some(Boolean);
  const guidance = !hasAnyReceipt
    ? 'Close with the 4-block receipt (Verdict / Evidence / Open / Next) and cite a gate that ran green in THIS turn.'
    : receipt.missing.length
      ? `Complete the existing receipt: add the missing block(s): ${receipt.missing.join(', ')}.`
      : 'The receipt is already present — do NOT write a new receipt; run the missing gate green in THIS turn and amend its Evidence line to cite it.';
  const action = String(mode).toLowerCase() === 'warn' ? 'warn' : 'block';
  return {
    allow: false,
    action,
    claim,
    receipt,
    green,
    reason: withEscape(
      `completion claim "${claim}" is not settled — ${errors.join('; ')}. ` +
      `${guidance} ` +
      `Run one now: ${[...allow][0] ?? 'declare proof-commands in AGENTS.md (none are declared)'}.`,
    ),
  };
}
