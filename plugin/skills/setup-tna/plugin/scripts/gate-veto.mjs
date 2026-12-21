/**
 * gate-veto.mjs — the VETO lane (F29, 2026-12-16).
 * Keep heavy imports here, behind gate-hook's dynamic import failure boundary.
 */
import { existsSync, readFileSync, writeSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { decideBefore } from './tna-gate.mjs';
import { matchesAnyCommand, gitTargetDir } from './action-gate.mjs';
import { approvalOffer, hashCommand, readApprovals, recordApproval } from './action-approval.mjs';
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

// Fall back to cwd for nonexistent Git targets, never an empty repository.
export function targetDirFor(input, cwd) {
  const command = typeof input?.command === 'string' ? input.command : '';
  const target = command && matchesAnyCommand(command) ? gitTargetDir(command, cwd) : null;
  return target && existsSync(target) ? target : cwd;
}

// PreToolUse requires exit 0 and hookSpecificOutput on both hosts.
// Codex 0.159.2 can fail open on exit 2; Claude deprecated top-level block.
// Use synchronous stdout to flush before exit on Windows.
// Never search backwards for a matching offer across another turn.
function lastOffer(path, reply) {
  if (typeof path !== 'string') return null;
  try {
    const lines = readFileSync(path, 'utf8').trimEnd().split('\n');
    const pop = () => {
      const row = JSON.parse(lines.pop());
      if (row.type === 'agent_turn_outcome') return { outcome: row };
      const message = row.message ?? row;
      const blocks = message.content;
      const text = typeof blocks === 'string' ? blocks :
        Array.isArray(blocks) ? blocks.filter(b => b.type === 'text').map(b => b.text).join('\n') : '';
      return { id: row.id, role: message.role, text: text.trim(), empty: message.role === 'user' && Array.isArray(blocks) && !blocks.length };
    };
    // Live Droid interleaves chrome and acknowledgements between the offer and
    // the reply; only a genuine user message is a turn boundary.
    const chrome = /^(<system-reminder>|trust-no-agent |While you were away,|\w* hook error)/;
    const verbs = ['commit', 'push', 'merge', 'publish', 'lanjutkan'];
    let last = pop();
    if (last.role === 'user' && last.text === reply) last = pop();
    let bound = null;
    for (;;) {
      // user machinery carries no text (tool_result blocks, empty rows); chrome
      // rows are harness injections; a bare verb is a repeated approval reply.
      if (last.role === 'user' && (chrome.test(last.text) || !last.text || verbs.includes(last.text.toLowerCase()))) { last = pop(); continue; }
      if (last.outcome) {
        const { reason, resultKind, answerMessageId } = last.outcome;
        if (reason !== 'completed' || resultKind !== 'text') return null;
        // Live Droid omits answerMessageId; bind to the nearest assistant text.
        bound = typeof answerMessageId === 'string' && answerMessageId ? answerMessageId : null;
        last = pop();
        continue;
      }
      if (last.role !== 'assistant') return null;
      if (bound !== null) {
        if (last.id !== bound) return null;
        bound = null;
        if (/^Menunggu(?: balasan)?\.$/.test(last.text)) { last = pop(); continue; }
      } else if (!last.text) { last = pop(); continue; } // thinking/tool_use machinery
      if (last.text.startsWith('Setujui ')) return last.text;
      if (last.text.split('TNA-NEXT').length !== 2) return null;
      return last.text.split('\n').at(-1);
    }
  } catch { return null; }
}

function proposalRoot(cwd, proposal) {
  const match = /^Setujui "(?:[^"\\]|\\.)*" di ("(?:[^"\\]|\\.)*") sebelum \S+\?$/.exec(proposal);
  if (!match) return null;
  let target;
  try { target = JSON.parse(match[1]); } catch { return null; }
  if (!target || target.includes('\0') || resolve(target) !== target) return null;
  if (target === resolve(cwd)) return target;
  // A transcript is not authority to open an arbitrary approval store.
  // Ask the session repository first, then reject stale/replaced worktrees.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  const git = (dir, ...args) => {
    const r = spawnSync('git', args, { cwd: dir, env, encoding: 'utf8', timeout: 3000 });
    return r.status === 0 ? r.stdout : null;
  };
  const list = git(cwd, 'worktree', 'list', '--porcelain', '-z');
  if (!list?.split('\0\0').some(row => row.startsWith('worktree ' + target + '\0') && !row.includes('\0bare\0'))) return null;
  const common = dir => git(dir, 'rev-parse', '--path-format=absolute', '--git-common-dir');
  const origin = common(cwd);
  return origin && origin === common(target) && git(target, 'rev-parse', '--show-toplevel')?.trimEnd() === target ? target : null;
}

export function capturePromptApproval(prompt, cwd, transcriptPath) {
  const text = String(prompt ?? '').trim();
  let fingerprint = /^TNA-APPROVE ([0-9a-f]{24})$/.exec(text)?.[1];
  let offer, proposal;
  if (!fingerprint) {
    const reply = text.toLowerCase().replace(/^(?:(?:ya|oke|ok),? )?(?:lanjutkan |please )?(commit|push|merge|publish)$/, '$1');
    const generic = ['approve', 'oke lakukan', 'lanjutkan', 'setuju', 'go ahead'].includes(reply);
    if (!generic && !['commit', 'push', 'merge', 'publish'].includes(reply)) return null;
    offer = lastOffer(transcriptPath, text);
    if (offer?.startsWith('Setujui ')) {
      proposal = offer;
      cwd = proposalRoot(cwd, proposal);
      if (!cwd) return '[trust-no-agent] approval NOT recorded: check the proposed worktree';
      const digest = hashCommand(proposal);
      const entry = Object.values(readApprovals(cwd).requests).find(e => e.proposalHash === digest);
      if (!entry) return '[trust-no-agent] approval NOT recorded: request a fresh proposal';
      offer = approvalOffer(entry.hit, entry.fingerprint, entry.expiresAt);
    }
    const match = /^TNA-NEXT (commit|push|merge|publish) ([0-9a-f]{24}) \S+$/.exec(offer);
    if (!match || (!generic && reply !== match[1])) return null;
    fingerprint = match[2];
  }
  const r = recordApproval(fingerprint, { root: cwd, via: 'prompt', offer, proposal });
  return r.ok
    ? '[trust-no-agent] approval recorded: the next matching action may run once; fresh test evidence is still required.'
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


// The evidence precondition owns missing ledgers; only commits need receipts.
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
