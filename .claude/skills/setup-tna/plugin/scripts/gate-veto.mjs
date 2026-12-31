/**
 * gate-veto.mjs — the VETO lane (F29, 2026-12-16).
 * Keep heavy imports here, behind gate-hook's dynamic import failure boundary.
 */
import { existsSync, readFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { decideBefore } from './tna-gate.mjs';
import { matchesAnyCommand, matchesCommitCommand, gitTargetDir } from './action-gate.mjs';
import { splitWords } from './action-gate-shell.mjs';
import { vetoVerdict, validateReceipt } from './receipt-enforcement.mjs';
import { isRepairEntry } from './receipt-contract.mjs';
import { findClaim } from './done-gate.mjs';
import { parseStamp } from './onboarding-stamp.mjs';
import { withEscape } from './denial-template.mjs';

/** The body of the first heredoc in a shell command, or null. */
function heredocBody(command) {
  let terminator = null;
  const body = [];
  for (const line of String(command).split(/\r?\n/)) {
    if (terminator !== null) {
      if (line.trim() === terminator) break;
      body.push(line);
      continue;
    }
    const m = /<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/.exec(line);
    if (m) terminator = m[2];
  }
  return terminator === null ? null : body.join('\n');
}

/** The text a shell command appends to the private ledger, or null when the form is not recognized. */
function ledgerAppendPayload(command) {
  const target = /(?:>>|\btee\s+-a\b)[\s\S]*?\.trust[\\/]progress\.txt/i.exec(command);
  if (!target) return null;
  const heredoc = heredocBody(command);
  if (heredoc !== null) return heredoc;
  const before = command.slice(0, target.index);
  if (/\becho\b/.test(before)) {
    const words = splitWords(before);
    const at = words.lastIndexOf('echo');
    return words.slice(at + 1).filter((w) => !w.startsWith('-')).join(' ');
  }
  if (/\bprintf\b/.test(before)) {
    const words = splitWords(before);
    const at = words.lastIndexOf('printf');
    const rest = words.slice(at + 1).filter((w) => !w.startsWith('-'));
    return rest[0] && /%[sd]/.test(rest[0]) ? (rest[1] ?? '') : rest.join(' ');
  }
  if (/\btee\b/.test(before)) {
    const words = splitWords(before);
    const at = words.lastIndexOf('tee');
    return words.slice(at + 1).filter((w) => w !== '-a').join(' ');
  }
  return null;
}

/**
 * R2: the ledger is append-only, so a malformed partition is permanent. Gate
 * the append itself: a completion claim or receipt block must carry a valid
 * receipt, an allowlisted-gate verification, `- Loaded:` and `- Next:` before
 * it can enter the record. A plain observation (no claim, no receipt) is
 * allowed — the ledger also holds notes that are not completions.
 */
export function validateLedgerAppend(rawText, { cwd = process.cwd() } = {}) {
  const text = String(rawText ?? '').trim();
  if (!text) return { ok: true, reason: 'empty append is a no-op' };
  const hasReceipt = /####\s+Receipt/.test(text);
  // A verdict line reads as a claim even when it uses none of the claim
  // vocabulary ("PASS", "landed", "no FAIL"), so it must not pass as a note.
  const hasVerdictLine = /\*\*Verdict\*\*\s*[—:-]/.test(text);
  if (!hasReceipt && !hasVerdictLine && !findClaim(text)) return { ok: true, reason: 'plain observation — no claim or receipt to validate' };
  const errors = [];
  if (hasReceipt) {
    const receipt = validateReceipt(text, { root: cwd });
    errors.push(...receipt.errors);
  } else {
    errors.push('a claim needs a "#### Receipt" block');
  }
  if (!/^\s*-\s+Loaded:/m.test(text)) errors.push('missing "- Loaded: <skill>" for a MANDATORY-domain entry');
  if (!/^\s*-\s+Next:/m.test(text)) errors.push('missing "- Next: <next step>"');
  if (isRepairEntry(text)) {
    if (!/^\s*-\s+Lesson:\s*\S/m.test(text)) {
      errors.push('missing inline "- Lesson: <root_cause = … | correction = …>" for a repair/root-cause entry');
    } else {
      const entryDate = /^##\s+(\d{4}-\d{2}-\d{2})/m.exec(text)?.[1];
      if (!entryDate) {
        errors.push('a repair entry needs a "## YYYY-MM-DD" date header so its Lesson can match .trust/lessons.md');
      } else {
        const lessonsPath = join(cwd, '.trust', 'lessons.md');
        const lessonsText = existsSync(lessonsPath) ? readFileSync(lessonsPath, 'utf8') : '';
        const datedLesson = lessonsText.split('\n').some((line) => /^Lesson:/.test(line) && line.includes(`[${entryDate}]`));
        if (!datedLesson) errors.push(`.trust/lessons.md carries no Lesson dated [${entryDate}] for this repair — record the lesson before closing`);
      }
    }
  }
  if (!errors.length) return { ok: true, reason: 'receipt append is valid' };
  return {
    ok: false,
    reason: withEscape(
      `ledger append rejected — ${errors.join('; ')}. Write the entry with node scripts/ledger-append.mjs (it validates before the append); the ledger is append-only, a bad partition is permanent.`,
    ),
  };
}

export function ledgerAppendVerdict(payload) {
  const command = typeof payload?.tool_input?.command === 'string' ? payload.tool_input.command
    : typeof payload?.args?.command === 'string' ? payload.args.command : '';
  const cwd = typeof payload?.cwd === 'string' && payload.cwd ? payload.cwd : '';
  if (!command || !cwd) return null;
  if (!/\.trust[\\/]progress\.txt/i.test(command)) return null;
  if (!/(?:>>|\btee\s+-a\b)/i.test(command)) return null;
  const payloadText = ledgerAppendPayload(command);
  if (payloadText === null) {
    return {
      allow: false,
      reason: 'ledger append rejected — unrecognized append form; use node scripts/ledger-append.mjs (stdin), which validates before writing.',
    };
  }
  const check = validateLedgerAppend(payloadText, { cwd });
  if (check.ok) return null;
  return { allow: false, reason: check.reason };
}

export function buildPreToolVerdict(payload) {
  const toolName =
    typeof payload.tool_name === 'string' && payload.tool_name
      ? payload.tool_name
      : typeof payload.tool === 'string'
        ? payload.tool
        : '';
  const input =
    payload.tool_input && typeof payload.tool_input === 'object'
      ? payload.tool_input
      : payload.args && typeof payload.args === 'object'
        ? payload.args
        : null;
  const cwd = typeof payload.cwd === 'string' && payload.cwd ? payload.cwd : '';
  if (!toolName || !input || !cwd) return null;
  const ledger = ledgerAppendVerdict(payload);
  if (ledger) return ledger;
  // Evidence belongs to the repo the action targets (2026-11-01, same class as
  // receiptVerdict below): a cwd holding a green state file cannot lend it to a
  // commit in a different repo. A target that does not exist is not evidence
  // either — the cwd state is the only state on record.
  const dir = targetDirFor(input, cwd);
  return decideBefore({ dir, tool: toolName, args: input, consumeOnAllow: false });
}

// Fall back to cwd for nonexistent Git targets, never an empty repository.
export function targetDirFor(input, cwd) {
  const command = typeof input?.command === 'string' ? input.command : '';
  const target = command && matchesAnyCommand(command) ? gitTargetDir(command, cwd) : null;
  return target && existsSync(target) ? target : cwd;
}

export function denyPreTool(reason) {
  writeSync(1, JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: `[trust-no-agent] ${reason}`,
    },
  }) + '\n');
  process.exit(0);
}

export function readConsent(cwd) {
  try { return parseStamp(readFileSync(join(cwd, '.trust', 'onboarding.json'), 'utf8')); } catch { return null; }
}


// The evidence precondition owns missing ledgers; only commits need receipts.
export function receiptVerdict(payload) {
  const cmd = String(payload.tool_input?.command ?? payload.args?.command ?? '');
  // Execution-position doctrine (F4, observed live 2026-10-21): the phrase
  // must be EXECUTED, not mentioned — the whole-string regex denied a pure
  // ledger append whose heredoc body quoted "git commit" in its receipt text
  // (veto log 2026-10-22T01:21:48Z). Same matcher the irreversible patterns
  // use: heredoc bodies are data, segments split at separators, quotes held.
  // The receipt layer binds commits only (receipt-enforcement spec §4); a
  // chain is inspected for any executed commit, not only its first hit.
  if (!matchesCommitCommand(cmd)) return null;
  const cwd = typeof payload.cwd === 'string' && payload.cwd ? payload.cwd : process.cwd();
  // The ledger and the allowlist belong to the repo the COMMIT targets, not to
  // wherever the shell stood (2026-11-01, measured live on this framework's own
  // release commit). From a workspace ledger with no AGENTS.md/CI, `git -C
  // <repo> commit` was denied with "no proof commands declared in
  // <workspace>/AGENTS.md" while the same action from the repo root was
  // allowed — the veto graded the wrong tree in both directions. A named target
  // that does not exist is graded at the cwd, never silently allowed.
  const root = targetDirFor(payload.tool_input ?? payload.args ?? {}, cwd);
  // Two ledger locations are documented shapes (docs/installation.md "The
  // ledger contract"): doctor resolves them .trust-preferred (doctor-checks.mjs),
  // so the veto must too — root-ledger adopters were denied with valid receipts
  // in hand (adopter). The fallback widens location, never validation.
  let ledgerText = '';
  try { ledgerText = readFileSync(join(root, '.trust', 'progress.txt'), 'utf8'); } catch {
    try { ledgerText = readFileSync(join(root, 'progress.txt'), 'utf8'); } catch { /* no ledger at either location */ }
  }
  // The allowlist is the PROJECT's, resolved from the same root the ledger came
  // from (F1, 2026-10-21): the framework's own gates graded an adopter's claim.
  return vetoVerdict({ ledgerText, today: new Date(), root });
}
