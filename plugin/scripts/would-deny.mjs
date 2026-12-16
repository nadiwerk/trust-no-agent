#!/usr/bin/env node
/**
 * would-deny.mjs — gate transparency surface (process pack item 5) and the
 * approval prepare/record channel (commit-signoff ticket 03, spec §6).
 *
 * Ask BEFORE running: "would this command be denied, and why?" — evaluated
 * against the same boundary the real veto uses (action-gate.classifyAction)
 * plus the evidence state of the TARGET repo — never the script's own root
 * (I4: the dry-run previously graded evidence in the repository containing
 * this script, so a dry-run anywhere else answered about the wrong home).
 *
 * Approval modes — the only write paths, both explicit:
 *   --prepare-approval "<command>"   write a PENDING request into the resolved
 *                                    target's .trust/action-approvals.json and
 *                                    print the fingerprint + reply line.
 *   --record-approval <fingerprint>  mark a pending request approved (manual
 *                                    channel, for sessions with no prompt seam).
 * Plain dry-run remains read-only — it never writes the artifact (CS10).
 *
 * CLI: node scripts/would-deny.mjs "<command>"  — exit 0 ALLOWED, 1 DENIED.
 */
import { readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyAction, matchesAnyCommand, gitTargetDir, approvalKeyFor } from './action-gate.mjs';
import { prepareApproval, recordApproval, validateApproval, wouldDenyCommand } from './action-approval.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

function evidenceIn(dir) {
  try {
    return JSON.parse(readFileSync(join(dir, '.trust', 'tna-gate-state.json'), 'utf8'));
  } catch {
    return { testPassFresh: false };
  }
}

/** Resolve the target exactly like the gate: git actions follow -C/cd chains; everything else grades in the cwd. */
export function resolveTargetFor(command, cwd) {
  const hit = matchesAnyCommand(command, cwd);
  if (hit && hit.startsWith('git ')) return gitTargetDir(command, cwd) ?? resolve(cwd);
  return resolve(cwd);
}

export function wouldDeny(command, { evidence, cwd = process.cwd() } = {}) {
  const target = resolveTargetFor(command, cwd);
  const ev = evidence ?? evidenceIn(target);
  // Same composition the real gate owns, read-only (ticket 03): taxonomy with
  // evidence forced off, then the evidence+sign-off dimensions examined —
  // never consumed. A dry-run that answers ALLOWED where the gate would deny
  // is a lie with extra steps.
  const r = classifyAction({ tool: 'exec', args: { command }, evidence: { testPassFresh: false }, cwd: target });
  if (r.gated !== true) {
    return { denied: false, target, reason: r.reason ?? '(no reason reported)', opens: null };
  }
  // Evidence-independent denials (ledger overwrite) are final — no approval dimension.
  if (!/without fresh test evidence/.test(r.reason ?? '')) {
    return { denied: true, target, reason: r.reason, opens: null };
  }
  const key = approvalKeyFor({ tool: 'exec', args: { command }, cwd: target });
  if (!key) {
    return { denied: true, target, reason: r.reason, opens: null };
  }
  const evidenceFresh = ev.testPassFresh === true;
  const approval = validateApproval({ hit: key.hit, command: key.key, target });
  if (approval.valid && evidenceFresh) {
    return { denied: false, target, reason: `irreversible action (${key.hit}) has a valid approval (${approval.fingerprint}) and fresh evidence — the gate would open once`, opens: null };
  }
  const missing = [];
  if (!approval.valid) missing.push(`sign-off via ${wouldDenyCommand('--prepare-approval')}`);
  if (!evidenceFresh) missing.push('a fresh test pass via node scripts/record-test-evidence.mjs');
  return {
    denied: true,
    target,
    reason: `irreversible action (${key.hit}) — ${[!approval.valid ? `sign-off missing/invalid: ${approval.reason}` : '', !evidenceFresh ? 'evidence missing/stale' : ''].filter(Boolean).join('; ')}`,
    opens: missing.join(' plus ') || null,
  };
}

/**
 * Prepare a pending approval for a covered command. Returns the block the
 * CLI prints; writes the artifact ONLY inside the resolved target.
 */
const FILE_TOOLS = new Set(['write', 'edit', 'multiedit', 'notebookedit', 'str_replace_editor']);

/**
 * The synthetic key for file-tool covered actions (roast r1): `write <path>`
 * and `apply_patch <targets...>` are the exact strings approvalKeyFor binds,
 * so the preparer must accept them or the enforcement could never be
 * satisfied. apply_patch targets are sorted on both sides — order is not
 * part of the identity.
 */
function syntheticKeyFor(command) {
  const words = String(command).trim().split(/\s+/);
  const head = words[0] ?? '';
  if (FILE_TOOLS.has(head) && words[1]) return { hit: 'shared-root write', key: `${head} ${words[1]}` };
  if (head === 'apply_patch' && words.length > 1) return { hit: 'shared-root write', key: `apply_patch ${words.slice(1).sort().join(' ')}` };
  return null;
}

export function prepareApprovalCli(command, { cwd = process.cwd() } = {}) {
  const synthetic = syntheticKeyFor(command);
  const hit = synthetic?.hit ?? matchesAnyCommand(command, cwd);
  if (!hit) {
    return { ok: false, reason: `"${command}" is not a covered irreversible action — no approval needed (or the spelling is not execution-position)` };
  }
  const key = synthetic?.key ?? command;
  const target = resolveTargetFor(command, cwd);
  const r = prepareApproval({ hit, command: key, target });
  if (!r.ok) return { ok: false, reason: r.reason, target };
  return {
    ok: true,
    action: hit,
    target,
    fingerprint: r.fingerprint,
    expiresAt: r.expiresAt,
    replyLine: `TNA-APPROVE ${r.fingerprint}`,
  };
}

/**
 * Operator-separated approval channel check. The artifact is agent-writable,
 * so the manual record path is meaningful only when the operator has a
 * channel the agent cannot mint inside the same unattended shell.
 */
export function hasOperatorApprovalChannel({ root, isTTY = false, env = process.env } = {}) {
  if (isTTY === true) return true;
  if (env?.TNA_OPERATOR_APPROVAL === '1') return true;
  try {
    const automation = JSON.parse(readFileSync(join(root, '.trust', 'automation.json'), 'utf8'));
    return Boolean(
      automation && typeof automation === 'object'
      && automation.version === 1
      && Array.isArray(automation.runs)
      && automation.runs.length > 0,
    );
  } catch {
    return false;
  }
}

/** Manual approval channel: validate and mark approved inside the cwd-resolved artifact. */
export function recordApprovalCli(fingerprint, { cwd = process.cwd(), isTTY = Boolean(process.stdin.isTTY), env = process.env } = {}) {
  const root = resolve(cwd);
  if (!hasOperatorApprovalChannel({ root, isTTY, env })) {
    return { ok: false, reason: 'operator separation required: --record-approval is refused in a non-interactive shell — agents may not self-approve; ask the operator to reply TNA-APPROVE <fingerprint> in chat or run --record-approval from an interactive terminal' };
  }
  return recordApproval(fingerprint, { root });
}

// ---- CLI ----
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const mode = argv[0];

  if (mode === '--prepare-approval') {
    const command = argv.slice(1).join(' ').trim();
    if (!command) {
      console.error(`usage: ${wouldDenyCommand('--prepare-approval "<command>"')}`);
      process.exit(2);
    }
    const r = prepareApprovalCli(command, { cwd: process.cwd() });
    if (!r.ok) {
      console.error(`refused: ${r.reason}`);
      process.exit(1);
    }
    // The raw command is printed to the terminal as a preview but never
    // written to the artifact — the artifact carries hashes only (spec §5).
    console.log('PENDING APPROVAL');
    console.log(`action: ${r.action}`);
    console.log(`target: ${r.target}`);
    console.log(`fingerprint: ${r.fingerprint}`);
    console.log(`expires: ${r.expiresAt}`);
    console.log(`reply exactly: ${r.replyLine}`);
    process.exit(0);
  }

  if (mode === '--record-approval') {
    const fingerprint = String(argv[1] ?? '').trim();
    if (!fingerprint) {
      console.error(`usage: ${wouldDenyCommand('--record-approval <fingerprint>')}`);
      process.exit(2);
    }
    const r = recordApprovalCli(fingerprint, { cwd: process.cwd() });
    if (!r.ok) {
      console.error(`refused: ${r.reason}`);
      process.exit(1);
    }
    console.log(`approval recorded: ${r.fingerprint}`);
    process.exit(0);
  }

  const command = argv.join(' ').trim();
  if (!command) {
    console.error(`usage: ${wouldDenyCommand('"<command>"')}`);
    console.error(`       ${wouldDenyCommand('--prepare-approval "<command>"')}`);
    console.error(`       ${wouldDenyCommand('--record-approval <fingerprint>')}`);
    process.exit(2);
  }
  const { denied, reason, opens } = wouldDeny(command, { cwd: process.cwd() });
  if (denied) {
    console.log(`DENIED  "${command}"`);
    console.log(`  why:   ${reason}`);
    console.log(`  opens: ${opens}`);
    process.exit(1);
  }
  console.log(`ALLOWED "${command}"`);
  console.log(`  why:   ${reason}`);
}
