#!/usr/bin/env node
/**
 * orchestrator-brief — mechanical gate for delegation briefs.
 *
 * Why this exists: a subagent only receives its prompt string. Every
 * discipline the router promises it (3 repo rules, MANDATORY skill routing,
 * the six brief sections, VERIFY/TIMEBOX/PARTIAL) has to be inside that
 * prompt — an unloaded skill is a dead skill (AGENTS.md §5), and adopter
 * ledgers measured delegations shipped with no Loading line at all. This
 * gate makes the boundary countable instead of trusting model initiative.
 *
 * Contract: AGENTS.md §5. Verdicts are findings, not throws — `ok` is false
 * only when at least one finding is error-severity.
 *
 * Fail-open when wired as a hook (`--pretool`): a bug here must not break a
 * session. The CLI (`--text` / `--file` / `--json`) is the hard path.
 *
 * Usage:
 *   node scripts/orchestrator-brief.mjs --text "<plan or brief>" [--json]
 *   node scripts/orchestrator-brief.mjs --file <path> [--json]
 *   node scripts/orchestrator-brief.mjs --pretool   (stdin JSON, PreToolUse)
 *   node scripts/orchestrator-brief.mjs --tests     (self-check)
 */
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import {
  BRIEF_CODES, REQUIRED_SECTIONS, MAX_ASSIGNMENTS, MAX_PARALLEL,
  obligatedSkills, validateBrief,
} from './orchestrator-brief-core.mjs';
import { validatePlan, normalizePlan, extractBriefs, validateAny } from './orchestrator-brief-plan.mjs';
import { buildBrief, DELEGATION_TOOLS, delegateVerdict } from './orchestrator-brief-verdict.mjs';

/**
 * Lane split (whale paydown, the F29 pattern of gate-hook.mjs -> gate-floor/
 * gate-prompt/gate-fastpath/gate-veto): the pure logic lives in three sibling
 * lanes — orchestrator-brief-core.mjs (single-brief validation),
 * orchestrator-brief-plan.mjs (plan validation, normalization, extraction),
 * orchestrator-brief-verdict.mjs (buildBrief + delegateVerdict). This
 * entrypoint keeps the CLI (--text/--file/--json/--pretool/--tests), the
 * PreToolUse deny wiring, and the format helper. The re-export below is the
 * pre-split module surface verbatim — importers (delegation-gate.mjs, the
 * vendored opencode shim, the tests) observe zero change.
 */
export {
  BRIEF_CODES, REQUIRED_SECTIONS, MAX_ASSIGNMENTS, MAX_PARALLEL,
  obligatedSkills, validateBrief, validatePlan, buildBrief, normalizePlan,
  extractBriefs, validateAny, DELEGATION_TOOLS, delegateVerdict,
};

function format(result) {
  const lines = result.findings.map((f) =>
    `${f.severity === 'error' ? 'ERROR' : 'WARN '} ${f.code} — ${f.detail}`);
  return [`${result.ok ? 'PASS' : 'FAIL'} (${result.kind})`, ...lines].join('\n');
}

/** PreToolUse delegation decision shared by `--pretool` and gate-hook. */
export function delegatePreToolVerdict(payload) {
  const tool = String(payload?.tool_name ?? '');
  if (!DELEGATION_TOOLS.has(tool.toLowerCase())) return null;

  const input = payload?.tool_input ?? {};
  const text = [input.prompt ?? input.task, input.description ?? input.title]
    .filter((x) => typeof x === 'string' && x.trim() !== '').join('\n');
  if (text.trim() === '') return null;

  let dv;
  try { dv = delegateVerdict({ tool, args: input }); } catch { return null; }
  if (dv.allow) return null;

  return `[orchestrator-brief] Delegation denied — the prompt carries no discipline block. ` +
    (dv.findings ?? []).map((f) => `${f.code} (${f.detail})`).join('; ') +
    ` Rebuild it with buildBrief() from scripts/orchestrator-brief.mjs ` +
    `(check first: --text "<plan>"), then resend. Contract: AGENTS.md §5.`;
}

function main(argv) {
  const has = (f) => argv.includes(f);
  const argOf = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };

  // --pretool: PreToolUse veto on delegation tools. The DOCUMENTED deny shape
  // on Claude Code AND Codex is exit 0 + stdout JSON permissionDecision:"deny"
  // (gate-hook.mjs denyPreTool — measured 2026-10-22: exit 2 + stderr fails
  // OPEN on codex 0.159.2, every blocked commit landed). Fail-open on anything
  // unexpected: a broken gate must not wedge a session.
  if (has('--pretool')) {
    let payload = {};
    try { payload = JSON.parse(readFileSync(0, 'utf8') || '{}'); } catch { return 0; }
    const reason = delegatePreToolVerdict(payload);
    if (!reason) return 0;
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: reason,
      },
    }) + '\n');
    return 0;
  }

  let text = argOf('--text');
  const file = argOf('--file');
  if (!text && file) {
    if (!existsSync(file)) { process.stderr.write(`no such file: ${file}\n`); return 2; }
    text = readFileSync(file, 'utf8');
  }
  if (!text && has('--tests')) {
    const good = buildBrief({ id: 'A', scope: ['src/'], task: 'write the failing test', verify: 'node scripts/orchestrator-brief.test.mjs' });
    const r = validatePlan({ assignments: [good] });
    process.stdout.write(format({ kind: 'plan', ...r }) + '\n');
    return r.ok ? 0 : 1;
  }
  if (!text) {
    process.stderr.write('usage: --text <s> | --file <f> | --pretool | --tests [--json]\n');
    return 2;
  }
  const r = validateAny(text);
  process.stdout.write(has('--json') ? JSON.stringify(r, null, 2) + '\n' : format(r) + '\n');
  return r.ok ? 0 : 1;
}

const invokedDirectly = process.argv[1] &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (invokedDirectly) process.exit(main(process.argv.slice(2)));
