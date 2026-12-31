#!/usr/bin/env node
/**
 * done-gate-devin — the receipts enforcer for the devin harness.
 *
 * WHY A STATE MACHINE: devin's Stop payload carries only `stop_hook_active`
 * — no transcript, no messages — so the claim-text classifier behind the
 * opencode/omp done-gates cannot port. What ports is the enforcement core,
 * proven live since 2026-11-19 by the machine-level devin implementation
 * this script generalizes: the hook itself observes the turn across events
 * and evaluates the debt when the turn settles.
 *
 *   SessionStart  -> state reset (+ ledger byte offset for parallel-safe receipt grading)
 *   PostToolUse   -> record writes (work files), verify runs (exec invocations), ledger writes
 *   Stop          -> evaluate; maybe block
 *
 * THE GATES (all unmet gates listed in ONE block — sequential one-kind-per-
 * Stop correction chains stacked receipts and none of them was the real turn
 * end, measured by the reference implementation):
 *   verify  — a non-docs work file changed with no verify-command invocation after it
 *   ledger  — writes happened but .trust/progress.txt is older than the newest write
 *             (only where the ledger exists — a project without one is never told to keep one)
 *   receipt — the ledger region appended THIS session carries no `#### Receipt` block
 *
 * Verify means the RITUAL here — a verify-ish command was invoked; the veto
 * layer owns the OUTCOME (green evidence). Invocation matchers are aligned
 * with the reference implementation, generalized across ecosystems.
 *
 * SEMANTICS: devin reads {"decision":"block","reason"} on Stop as a forced
 * continuation. Anti-loop, same guards as the reference: never block while
 * stop_hook_active, one correction per debt fingerprint, cap 4 per session.
 * FAIL-OPEN on every error: a guard that wedges the session is worse than
 * one that misses a check. Zero dependencies.
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const PROJECT = resolve(process.env.DEVIN_PROJECT_DIR || process.cwd());
const STATE = process.env.TNA_DONE_GATE_STATE || join(PROJECT, '.trust', 'done-gate-devin.json');
const LEDGER_PATH = join(PROJECT, '.trust', 'progress.txt');

const WRITE_TOOLS = new Set(['write', 'edit', 'notebook_edit', 'apply_patch']);
const DOCS_RE = /\.(md|txt|markdown)$/i;
const LEDGER_RE = /\.trust[/\\]progress\.txt$/i;
// Harness bookkeeping, not work: task-state and .devin/state are protocol /
// runtime files. Recording them as writes made closing housekeeping look
// like unverified work (measured 2026-11-22 on the reference implementation).
const BOOKKEEPING_RE = /(?:\.devin|\.claude)[/\\]task-state\.json$|\.devin[/\\]state[/\\]/i;
// The verify RITUAL across ecosystems: test runners, typechecks, lint, builds.
// Deliberately invocation-shaped — the output verdict belongs to the veto layer.
const VERIFY_RE = /\b(npm (?:run )?(?:test|lint|typecheck|build)\b|pnpm (?:run )?(?:test|lint|typecheck|build)\b|yarn (?:run )?(?:test|lint|typecheck|build)\b|vitest|jest|pytest|cargo test|go test|node --test|node\s+\S*\.test\.(?:mjs|js|cjs|ts)|tsc\b[^\n]*--noEmit|eslint|playwright test|make test)\b/i;

// One Stop block lists EVERY unmet gate at once. The cap is a backstop for
// debt that keeps changing shape, not a per-kind budget.
const MAX_CORRECTIONS = 4;
const CORRECTION_VERIFY = 'TNA done-gate: this turn changed code/config files WITHOUT running any verification. Run the project verify command (tests/typecheck/lint/build), read the output, then close the turn.';
const CORRECTION_LEDGER = 'TNA ledger gate: this turn changed files but .trust/progress.txt was not updated. Append the session entry carrying a "#### Receipt" block BEFORE closing the turn.';
const CORRECTION_RECEIPT = 'TNA receipt gate: the ledger entry written this session carries no "#### Receipt" block. Canonical shape (receipts skill): "#### Receipt" then **Verdict**/**Evidence**/**Open**/**Next** with the evidence lines. Add it to this session\'s entry, then close the turn.';
const CORRECTION_OBLIGATION = 'TNA obligation gate: this session\'s work was flagged into a MANDATORY discipline domain at admission (the opening classification), so it closes with a ledger receipt even when no file was edited — operational units count. Append the entry carrying a "#### Receipt" block, then close the turn.';

const RECEIPT_BLOCK_RE = /^####\s+Receipt\b/m;
// `### Self-Review` is a subsection inside an entry, not an entry boundary.
const ENTRY_HEADING_RE = /^### (?!Self-Review)/gm;

const blank = () => ({ writes: [], verifyTs: 0, ledgerTs: 0, ledgerBase: 0, corrections: 0, corrected: [] });
function load() {
  try { return { ...blank(), ...JSON.parse(readFileSync(STATE, 'utf8')) }; } catch { return blank(); }
}
function save(s) {
  try { mkdirSync(dirname(STATE), { recursive: true }); writeFileSync(STATE, JSON.stringify(s)); } catch { /* fail-open */ }
}
const fp = (text) => {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36);
};
const fileOf = (ti) => String(ti?.file_path ?? ti?.notebook_path ?? ti?.path ?? '').replace(/\\/g, '/');

function main() {
  let payload = {};
  try { payload = JSON.parse(readFileSync(0, 'utf8')); } catch { return; }
  const event = payload.hook_event_name;
  const tool = String(payload.tool_name ?? '');
  const ti = payload.tool_input && typeof payload.tool_input === 'object' ? payload.tool_input : {};
  const s = load();

  if (event === 'SessionStart') {
    const b = blank();
    // Byte offset of the ledger at session start: the receipt check grades
    // the region appended during THIS session, so a parallel session's
    // receipt-less entry can never block this one.
    try { b.ledgerBase = statSync(LEDGER_PATH).size; } catch { /* no ledger */ }
    save(b);
    return;
  }

  if (event === 'PostToolUse') {
    if (payload.tool_response && payload.tool_response.success === false) return;
    if (WRITE_TOOLS.has(tool)) {
      const f = fileOf(ti);
      if (!f || BOOKKEEPING_RE.test(f)) return;
      s.writes.push({ f, ts: Date.now() });
      if (LEDGER_RE.test(f)) s.ledgerTs = Date.now();
      if (s.writes.length > 200) s.writes = s.writes.slice(-200);
      save(s);
    } else if (tool === 'exec' || tool === 'exec_command') {
      const c = String(ti.command ?? '');
      if (VERIFY_RE.test(c)) { s.verifyTs = Date.now(); save(s); }
    }
    return;
  }

  if (event !== 'Stop' || payload.stop_hook_active) return;
  const nonLedger = s.writes.filter((w) => !LEDGER_RE.test(w.f));
  const lastWrite = nonLedger.length ? Math.max(...nonLedger.map((w) => w.ts)) : 0;
  const pending = nonLedger.filter((w) => w.ts > s.verifyTs && !DOCS_RE.test(w.f) && !w.f.includes('.scratch/'));
  const issues = [];
  if (pending.length) issues.push(['verify', pending.map((w) => w.f), CORRECTION_VERIFY]);
  if (existsSync(LEDGER_PATH)) {
    // The ledger file's own mtime is the ground truth for "the ledger
    // changed": tool-observed writes miss shell appends, which is the actual
    // ledger path in practice (measured 2026-12-07 on the reference: a
    // correct receipted entry was followed by a false correction loop
    // because only write/edit tools were tracked). The receipt content check
    // below still gates WHAT landed, so a read-only touch never opens the gate.
    let ledgerTs = s.ledgerTs;
    try { ledgerTs = Math.max(ledgerTs, statSync(LEDGER_PATH).mtimeMs); } catch { /* unreadable -> tool-observed only */ }
    // Write-triggered gates keep their original semantics exactly: no writes,
    // no evaluation — a pure-read session never pays the write-path checks.
    if (nonLedger.length) {
      if (ledgerTs < lastWrite) issues.push(['ledger', nonLedger.map((w) => w.f), CORRECTION_LEDGER]);
      else if (!tailHasReceipt(s)) issues.push(['receipt', nonLedger.map((w) => w.f), CORRECTION_RECEIPT]);
    }
    // Opening-time obligation (F1/F24): the admission classification stamped
    // a MANDATORY-domain unit at UserPromptSubmit — the close is owed even
    // when write-detection saw nothing (shell-only operational units were
    // invisible end-to-end, measured 2026-12-15). A write-path correction
    // already covers it, so this only engages when nothing else fired. The
    // grading is STRICTLY this session's appended region — the newest-entry
    // fallback grades history the session never wrote (D12d doctrine).
    if (!issues.length && s.obligationTs && !sessionRegionHasReceipt(s)) {
      issues.push(['obligation', [`obligation:${s.obligationTs}`], CORRECTION_OBLIGATION]);
    }
  }
  if (!issues.length) return;
  const print = fp(issues.map(([k, files]) => k + ':' + files.sort().join(',')).join('\n'));
  if (s.corrected.includes(print) || s.corrections >= MAX_CORRECTIONS) return;
  s.corrected.push(print);
  s.corrections += 1;
  save(s);
  process.stdout.write(JSON.stringify({
    decision: 'block',
    reason: issues.map(([, , text]) => text).join('\n\n'),
  }) + '\n');
}

/**
 * STRICTLY this session's appended ledger region carries a #### Receipt
 * block. Unlike tailHasReceipt there is no newest-entry fallback: the
 * opening-time obligation grades what THIS session closed, and history it
 * never wrote cannot satisfy or convict it. ledgerBase 0 means the ledger
 * itself is this session's work — the whole file is the region.
 */
function sessionRegionHasReceipt(s) {
  let buf;
  try { buf = readFileSync(LEDGER_PATH); } catch { return true; }
  const appended = s.ledgerBase > 0
    ? (buf.length > s.ledgerBase ? buf.slice(s.ledgerBase).toString('utf8') : '')
    : buf.toString('utf8');
  if (!appended.trim()) return false;
  return RECEIPT_BLOCK_RE.test(appended);
}

/**
 * The session's ledger work carries a #### Receipt block.
 * Primary seam: the byte region appended since SessionStart (ledgerBase) —
 * correct under parallel sessions writing to the same ledger. Fallback when
 * no offset was recorded (older state, rotated ledger): the newest `### `
 * entry must carry it — same rule the commit veto applies.
 * Fail-open on unreadable ledger: a gate that guesses blocks nothing.
 */
function tailHasReceipt(s) {
  let buf;
  try { buf = readFileSync(LEDGER_PATH); } catch { return true; }
  if (s.ledgerBase > 0 && buf.length > s.ledgerBase) {
    const appended = buf.slice(s.ledgerBase).toString('utf8');
    if (appended.trim()) return RECEIPT_BLOCK_RE.test(appended);
  }
  const text = buf.toString('utf8');
  const heads = [...text.matchAll(ENTRY_HEADING_RE)];
  // Zero headings is a legitimate shape — a ledger whose only entry is this
  // session's — never a vacuous parse: the whole file IS the tail then, and
  // the receipt check still grades real content (pinned by D8a/D8b).
  if (heads.length === 0) return RECEIPT_BLOCK_RE.test(text);
  const tail = text.slice(heads[heads.length - 1].index);
  return RECEIPT_BLOCK_RE.test(tail);
}

try { main(); } catch { /* fail-open */ }
