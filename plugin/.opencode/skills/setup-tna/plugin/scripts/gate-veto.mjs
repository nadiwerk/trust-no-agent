/**
 * gate-veto.mjs — the VETO lane (F29, 2026-12-16).
 *
 * Extracted from gate-hook.mjs in the lane-splitting refactor: everything
 * that turns a pre-tool payload into a verdict — the evidence-graded pre-tool
 * verdict, the target-dir resolution, the prompt-seam approval capture, the
 * documented deny shape, the consent read, and the post-action receipt
 * verdict. Heavy machinery (tna-gate, action-gate, action-approval,
 * receipt-enforcement, onboarding-stamp) imports statically HERE, inside the
 * lane: the entrypoint reaches the lane through a dynamic import, so a
 * missing sibling degrades into the load-failure path exactly as before.
 */
import { existsSync, readFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { decideBefore } from './tna-gate.mjs';
import { matchesAnyCommand, gitTargetDir } from './action-gate.mjs';
import { recordApproval } from './action-approval.mjs';
import { vetoVerdict } from './receipt-enforcement.mjs';
import { parseStamp } from './onboarding-stamp.mjs';
import { cwdFor } from './gate-fastpath.mjs';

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
  // Evidence belongs to the repo the action targets (2026-11-01, same class as
  // receiptVerdict below): a cwd holding a green state file cannot lend it to a
  // commit in a different repo. A target that does not exist is not evidence
  // either — the cwd state is the only state on record.
  const dir = targetDirFor(input, cwd);
  return decideBefore({ dir, tool: toolName, args: input, consumeOnAllow: false });
}

/**
 * The directory an action is graded against: the git work tree the command
 * names (`git -C <path>` / `--git-dir` / `--work-tree`), else the cwd itself.
 * A named target that does not exist falls back to the cwd — the pre-2026-11-01
 * verdict — rather than resolving to an empty directory that trivially passes.
 */
export function targetDirFor(input, cwd) {
  const command = typeof input?.command === 'string' ? input.command : '';
  const target = command && matchesAnyCommand(command) ? gitTargetDir(command, cwd) : null;
  return target && existsSync(target) ? target : cwd;
}

/**
 * PreToolUse deny — the DOCUMENTED decision shape on both harnesses.
 *
 * Contract: exit 0 + stdout JSON
 * `{"hookSpecificOutput":{"hookEventName":"PreToolUse",
 *   "permissionDecision":"deny","permissionDecisionReason":"…"}}`.
 *
 * Why not the other two shapes:
 *   - exit 2 + stderr FAILS OPEN on codex 0.159.2 (probes 6-13, 2026-10-22:
 *     every commit landed — the exit-2 branch needs can_apply_control_effects()
 *     and otherwise falls to the generic "hook exited with code 2" arm).
 *   - the legacy top-level `{"decision":"block","reason":…}` was enforced there
 *     (probe14: the model stopped), but Claude Code documents it as DEPRECATED
 *     for PreToolUse, with `block`/`approve` mapping to `deny`/`allow`.
 * Codex accepts `hookSpecificOutput.permissionDecision` as well, so this one
 * shape is documented on both while keeping the exit-0 behaviour that was
 * proven to hold. Synchronous stdout write so the payload is flushed before
 * exit on Windows.
 */
/**
 * Prompt-seam approval capture (commit-signoff ticket 04, spec §6.2): a
 * prompt approves only when the ENTIRE trimmed text is exactly
 * `TNA-APPROVE <24 lowercase hex>`. Prose around the token does not approve —
 * the seam accepts a token, never a sentence that contains one. Returns a
 * short note for the emitted context, or null when the prompt is not a token.
 */
export function capturePromptApproval(prompt, cwd) {
  const text = String(prompt ?? '').trim();
  const m = /^TNA-APPROVE ([0-9a-f]{24})$/.exec(text);
  if (!m) return null;
  if (typeof recordApproval !== 'function') return null; // module load failed — the fail-open contract owns this
  const r = recordApproval(m[1], { root: cwd, via: 'prompt' });
  return r.ok
    ? `[trust-no-agent] approval recorded: ${m[1]} — the next matching action may run once; fresh test evidence is still required.`
    : `[trust-no-agent] approval NOT recorded: ${r.reason}`;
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


/**
 * The receipt veto for a commit (receipt-enforcement ticket 05): the newest
 * ledger entry must carry a valid receipt and a gateable claim. Non-commit
 * actions return null (the rule governs commits); a missing ledger returns
 * null too (the evidence precondition owns that case).
 */
export function receiptVerdict(payload) {
  const cmd = String(payload.tool_input?.command ?? payload.args?.command ?? '');
  // Execution-position doctrine (F4, observed live 2026-10-21): the phrase
  // must be EXECUTED, not mentioned — the whole-string regex denied a pure
  // ledger append whose heredoc body quoted "git commit" in its receipt text
  // (veto log 2026-10-22T01:21:48Z). Same matcher the irreversible patterns
  // use: heredoc bodies are data, segments split at separators, quotes held.
  if (!matchesAnyCommand(cmd)) return null;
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
  // in hand (ads-tracker). The fallback widens location, never validation.
  let ledgerText = '';
  try { ledgerText = readFileSync(join(root, '.trust', 'progress.txt'), 'utf8'); } catch {
    try { ledgerText = readFileSync(join(root, 'progress.txt'), 'utf8'); } catch { /* no ledger at either location */ }
  }
  // The allowlist is the PROJECT's, resolved from the same root the ledger came
  // from (F1, 2026-10-21): the framework's own gates graded an adopter's claim.
  return vetoVerdict({ ledgerText, today: new Date(), root });
}
