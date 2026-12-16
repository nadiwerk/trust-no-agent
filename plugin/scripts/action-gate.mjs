#!/usr/bin/env node
/**
 * action-gate — mechanical action-gate over word-punishment.
 * Spec: docs/specs/hardening-general.md (ticket 01-action-gate-core, AC7).
 *
 * Seam: classifyAction({ tool, args, evidence, message }) — a PURE function
 * over a tool call. Returns { gated, reason }. No I/O, no probabilities.
 *
 * The load-bearing design decision: the gate NEVER reads `message`. Words
 * ("done", "selesai", "ship it") cannot close OR open it by construction, so
 * evasion-by-rephrasing buys nothing and humble phrasing excuses nothing.
 * The `message` parameter exists only to document that boundary — callers may
 * pass the surrounding prompt text to prove it was seen and ignored.
 *
 * v1 scope (Constraints: fail-closed is irreversible-only): bash commands
 * matching IRREVERSIBLE_PATTERNS without fresh test evidence
 * (evidence.testPassFresh === true, set by the session's own test run).
 * Ordinary writes/edits stay fail-open. Consumers (ticket 02 plugin veto,
 * ticket 03 audit): this module classifies, it never blocks or logs.
 *
 * Attribution: original implementation. Principle (gate the action, not the
 * word) is the framework's own — docs/specs/hardening-general.md. No external
 * code or assets used.
 */

import {
  IRREVERSIBLE_PATTERNS, SHELL_TOOLS, LEDGER_PATH, LEDGER_WRITE_TOOLS,
  patchTargets, isLedgerPath, LEDGER_APPEND_SAFE, LEDGER_OVERWRITE_PATTERNS,
  sharedRootHit,
} from './action-gate-taxonomy.mjs';
import { gitTargetDir } from './action-gate-shell.mjs';
import { matchesAnyCommand } from './action-gate-match.mjs';

/**
 * Lane split (whale paydown, the F29 pattern of gate-hook.mjs -> gate-floor/
 * gate-prompt/gate-fastpath/gate-veto): taxonomy and shared-root containment
 * live in action-gate-taxonomy.mjs, shell parsing/target resolution in
 * action-gate-shell.mjs, write-target extraction in action-gate-write.mjs,
 * and execution-position matching in action-gate-match.mjs. This entrypoint
 * keeps the public classification and approval-binding seams plus the
 * pre-split module surface verbatim — importers (tna-gate.mjs, gate-veto.mjs,
 * would-deny.mjs, the vendored opencode shim, the tests) observe zero change.
 */
export {
  IRREVERSIBLE_PATTERNS, SHELL_TOOLS, LEDGER_PATH, gitTargetDir,
  matchesAnyCommand, sharedRootHit,
};

/**
 * Classify a tool call against the irreversible-action boundary.
 * @param {object} input
 * @param {string} [input.tool] tool name (case-insensitive, e.g. 'bash'/'Bash')
 * @param {object} [input.args] tool args; bash commands read from args.command
 * @param {object} [input.evidence] session evidence; { testPassFresh: true }
 *   opens the gate for irreversible actions
 * @param {string} [input.message] surrounding prompt text — ACCEPTED AND
 *   IGNORED by design (words never gate)
 * @param {string} [input.cwd] the directory the action runs in — resolves
 *   relative copy/move/rsync destinations and write targets against the
 *   shared roots; unknown cwd leaves only absolute/`~` forms judgeable
 * @returns {{gated: boolean, reason: string}}
 */
export function classifyAction({ tool = '', args = {}, evidence = {}, cwd = '' } = {}) {
  const name = String(tool ?? '').toLowerCase();
  const command = typeof args?.command === 'string' ? args.command : '';
  const filePath = typeof args?.filePath === 'string' ? args.filePath
    : typeof args?.file_path === 'string' ? args.file_path
    : typeof args?.path === 'string' ? args.path
    : '';
  // Ledger append-only gate (H series): write/edit whose target IS the
  // private ledger is gated before any evidence check — fresh test evidence
  // cannot restore overwritten history. The contract's allowed form is the
  // bash append (>>), which stays fail-open (H5).
  const writesLedger = LEDGER_WRITE_TOOLS.has(name) && filePath && isLedgerPath(filePath);
  if (writesLedger) {
    return { gated: true, reason: `the private ledger (${LEDGER_PATH}) is append-only — a ${name} overwrites it and is vetoed (ledger-overwrite incident 2026-10-18); append via bash >> or a staging file instead` };
  }
  // `apply_patch` carries a whole diff in `command`, so the command matcher
  // graded PATCH TEXT: a context line that began with `git push` was gated
  // (false positive on documentation) while a patch that UPDATED or DELETED
  // the ledger was open (real gap). A patch executes no shell command — it
  // writes the files it names — so its TARGETS decide, never its text
  // (measured 2026-11-03 on 0.1.57).
  if (name === 'apply_patch') {
    const ledgerTarget = patchTargets(command).find(isLedgerPath);
    if (ledgerTarget) {
      return { gated: true, reason: `the private ledger (${LEDGER_PATH}) is append-only — an apply_patch rewrites it and is vetoed (ledger-overwrite incident 2026-10-18); append via bash >> or a staging file instead` };
    }
    const sharedTarget = patchTargets(command).find((t) => sharedRootHit(t, cwd));
    if (sharedTarget) {
      if (evidence?.testPassFresh === true)
        return { gated: false, reason: 'patch writes inside a shared user-level root with fresh test evidence — gate open' };
      return { gated: true, reason: `irreversible action (shared-root write) via apply_patch — ${sharedTarget} is inside a shared user-level root; sign-off plus a fresh test pass required (spec §4)` };
    }
    return { gated: false, reason: 'an apply_patch writes the files it names and executes no shell command — gate open (text inside a patch is data)' };
  }
  // Write/edit-family tools landing inside a shared user-level root (spec §4):
  // the bytes are the same bytes the installer writes — the tool they arrive
  // through changes nothing about where they land. Evidence opens this like
  // every irreversible action until the approval artifact lands (ticket 03).
  if (LEDGER_WRITE_TOOLS.has(name) && filePath && sharedRootHit(filePath, cwd)) {
    const via = `${name} → ${filePath}`;
    if (evidence?.testPassFresh === true)
      return { gated: false, reason: `shared-root write (${via}) with fresh test evidence — gate open` };
    return { gated: true, reason: `irreversible action (shared-root write) via ${via} without fresh test evidence — sign-off plus a fresh test pass required; the target is inside a shared user-level root (spec §4)` };
  }
  // Bash overwrite/truncate forms naming the ledger path are gated (doubt
  // blocks, same AC7 principle as unknown-shell). Append (>>) stays open.
  //
  // NAMING the ledger is not overwriting it: the gate keys on a matched WRITE
  // form, never on the absence of `>>`. Keying on `!command.includes('>>')`
  // vetoed every read-only audit command (`wc -l .trust/progress.txt`, a
  // validator run, `grep -n` over the headings) — i.e. exactly the activity
  // this framework exists to encourage (F5, observed live 2026-10-21).
  if (SHELL_TOOLS.has(name) && command && /\.trust[\\/]progress\.txt/i.test(command) && !LEDGER_APPEND_SAFE.test(command)) {
    const overwriting = LEDGER_OVERWRITE_PATTERNS.some((r) => r.test(command));
    if (overwriting) {
      return { gated: true, reason: `a shell command overwriting the private ledger (${LEDGER_PATH}) is vetoed — the ledger is append-only; use >> to append (ledger-overwrite incident 2026-10-18)` };
    }
  }
  const hit = command ? matchesAnyCommand(command, cwd) : null;
  if (hit) {
    const via = SHELL_TOOLS.has(name) ? name : `${name || '(unnamed tool)'} (unknown shell name)`;
    if (evidence?.testPassFresh === true)
      return { gated: false, reason: `irreversible action (${hit}) via ${via} with fresh test evidence — gate open` };
    return { gated: true, reason: `irreversible action (${hit}) via ${via} without fresh test evidence — sign-off plus a fresh test pass required; open the gate with: node scripts/record-test-evidence.mjs --run <test command> (docs/specs/hardening-general.md AC1)` };
  }
  return { gated: false, reason: 'no irreversible action in this tool call — gate open (words alone never gate)' };
}

/**
 * The approval binding for a covered action (commit-signoff ticket 03): the
 * hit label plus the exact key string whose hash enters the fingerprint.
 * Shell actions bind the raw command; file-tool actions bind a synthetic
 * `<tool> <path>` string; apply_patch binds its sorted target list — never
 * its text, the same doctrine as the classifier (patch text is data). The
 * preparer and the enforcement path must derive the key through this one
 * function: a second derivation is a drift waiting to happen.
 *
 * Branch order mirrors classifyAction: apply_patch before the command match
 * (its text is not a shell), file tools after.
 */
export function approvalKeyFor({ tool = '', args = {}, cwd = '' } = {}) {
  const name = String(tool ?? '').toLowerCase();
  const command = typeof args?.command === 'string' ? args.command : '';
  if (name === 'apply_patch') {
    const targets = patchTargets(command);
    const sharedTarget = targets.find((t) => sharedRootHit(t, cwd));
    if (sharedTarget) return { hit: 'shared-root write', key: `apply_patch ${targets.slice().sort().join(' ')}` };
    return null;
  }
  if (command) {
    const hit = matchesAnyCommand(command, cwd);
    if (hit) return { hit, key: command };
  }
  const filePath = typeof args?.filePath === 'string' ? args.filePath
    : typeof args?.file_path === 'string' ? args.file_path
    : typeof args?.path === 'string' ? args.path
    : '';
  if (LEDGER_WRITE_TOOLS.has(name) && filePath && sharedRootHit(filePath, cwd)) {
    return { hit: 'shared-root write', key: `${name} ${filePath}` };
  }
  return null;
}
