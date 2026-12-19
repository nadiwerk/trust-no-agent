/**
 * orchestrator-brief-verdict.mjs — the BUILDER + DECISION lane.
 *
 * Extracted from orchestrator-brief.mjs in the lane-splitting refactor
 * (whale paydown, same F29 pattern as the gate-hook lanes): buildBrief —
 * the forcing function whose output cannot forget the discipline block —
 * and delegateVerdict, the ONE delegation decision shared by every harness
 * adapter. Pure logic only — no I/O, no throw; callers turn `allow: false`
 * into their own veto shape. Validation lives in orchestrator-brief-core.mjs
 * and orchestrator-brief-plan.mjs. Every line below is verbatim from the
 * pre-split orchestrator-brief.mjs.
 */
import { obligatedSkills, validateBrief } from './orchestrator-brief-core.mjs';
import { validatePlan, normalizePlan, extractBriefs } from './orchestrator-brief-plan.mjs';

/**
 * Build a compliant delegate brief — the forcing function behind the gate:
 * a caller that uses this cannot forget the discipline block, and `Loading:`
 * is DERIVED from the task text with the same keyword tables the gate
 * checks, so routing cannot drift from what the work obligates.
 *
 * It refuses to invent what it does not know: no scope in -> no scope out
 * (the gate then fails loudly instead of a guessed path reaching a worker).
 */
export function buildBrief(input = {}) {
  const {
    id, scope, task = '', outcome = '', verify, timebox, mode,
    tools, mustDo, mustNotDo, context, partial, dependsOn,
    goal, reader, acceptance, stepBudget, retryCap,
  } = input;

  const readOnly = mode === 'read-only';
  const steps = stepBudget == null || stepBudget === '' ? 10 : Number(stepBudget);
  const retries = retryCap == null || retryCap === '' ? 3 : Number(retryCap);
  const toolsLine = tools ?? (readOnly ? 'Read, Grep, Glob (read-only)' : 'Read, Edit, Write, Bash');

  const obligated = obligatedSkills(`${task}\n${outcome}`);
  const loading = obligated.join(', ') || '(none — no routed domain triggered)';

  const scopeList = Array.isArray(scope) ? scope : scope ? [scope] : [];
  const scopeText = scopeList.length > 0 ? scopeList.join(', ') : '(not specified)';

  const rules =
    'Repo rules: (1) every file change is verified (typecheck/test/error output) before being ' +
    'called done — no done claim without evidence. (2) No refactoring outside the requested ' +
    'scope; edit only the lines that complete the task. (3) No touching files outside the ' +
    'allowed path list; report back if another file is needed.';

  const lines = [
    `Loading: ${loading}`,
    `Scope: ${scopeText}`,
    `GOAL: ${goal || task || '(fill in the goal)'}`,
    `READER: ${reader || 'the user who requested this work'}`,
    `ACCEPTANCE: ${acceptance || outcome || 'VERIFY passes and the requested change is present'}`,
    `STEP BUDGET: ${Number.isFinite(steps) ? steps : 10} steps`,
    `RETRY CAP: ${Number.isFinite(retries) ? retries : 3} attempts`,
    ...(readOnly ? ['Mode: read-only'] : []),
    rules,
    `TASK: ${task}`,
    `EXPECTED OUTCOME: ${outcome || '(fill in the verifiable result)'}`,
    `REQUIRED TOOLS: ${toolsLine}`,
    `MUST DO: ${mustDo || (readOnly
      ? `Read only inside scope: ${scopeText}. Return findings as re-checkable file:line citations.`
      : `Work only inside scope: ${scopeText}. Run VERIFY before reporting done; report its output verbatim.`)}`,
    `MUST NOT DO: ${mustNotDo || (readOnly
      ? 'Write or modify any file (read-only mode); leave the scope; claim without file:line citation.'
      : 'Leave the scope above; refactor outside the task; claim done without evidence; touch .env/secrets; deploy/merge/destructive migrations.')}`,
    `CONTEXT: ${context || `Scope allowed: ${scopeText}. Router: AGENTS.md + WORKFLOW.md.`}`,
    `VERIFY: ${verify || (readOnly ? 'return a list of re-checkable file:line citations' : '(fill in the literal verification command)')}`,
    `TIMEBOX: ${Number.isFinite(Number(timebox)) ? Number(timebox) : 30}`,
    `PARTIAL: ${partial || 'Return the evidence collected so far (command output, changed files, ERROR lines) then stop — do not start new work.'}`,
  ];

  const brief = { id, files: scopeList, prompt: lines.join('\n') };
  if (Array.isArray(dependsOn) && dependsOn.length) brief.depends_on = dependsOn;
  return brief;
}

/** Tool names that spawn a subagent across harnesses. */
export const DELEGATION_TOOLS = Object.freeze(new Set([
  'agent', 'task', 'subagent', 'general-purpose', 'run_subagent', 'spawn_agent',
]));

/**
 * The ONE delegation decision, shared by every harness adapter. Pure: no I/O,
 * no throw — callers turn `allow: false` into their own veto shape (exit 2 /
 * deny JSON / thrown veto).
 */
export function delegateVerdict(call) {
  const tool = String(call?.tool ?? '').toLowerCase();
  if (!DELEGATION_TOOLS.has(tool)) return { allow: true, reason: 'not a delegation tool' };

  const args = call?.args ?? call?.tool_input ?? {};
  const prompt = String(args.prompt ?? args.task ?? '');
  const description = String(args.description ?? args.title ?? '');
  const text = [prompt, description].filter((x) => x.trim() !== '').join('\n');
  if (text.trim() === '') return { allow: false, reason: 'delegation prompt is empty — no discipline guards reach the delegate' };

  // Skill obligation reads the work statement — TASK/OUTCOME/description —
  // never the boilerplate. Feed the description through at the primary pass:
  // the old port scanned description+prompt, so a second pass would let the
  // two paths disagree.
  let r;
  try {
    const plan = extractBriefs(text) ?? (() => {
      try { return normalizePlan(JSON.parse(text)); } catch { return null; }
    })();
    r = plan && Array.isArray(plan.assignments)
      ? { kind: 'plan', ...validatePlan(plan) }
      : { kind: 'brief', ...validateBrief({ prompt, description }) };
  } catch (e) {
    return { allow: true, reason: `gate error, allowing (${String(e?.message ?? e)})` };
  }
  const errors = r.findings.filter((f) => f.severity === 'error');
  if (!errors.length) {
    return { allow: true, reason: 'brief carries the discipline block and its routed skills' };
  }
  return {
    allow: false,
    reason: 'delegation without its discipline guards — the brief must carry: ' +
      errors.map((f) => `${f.code} (${f.detail})`).join('; '),
    findings: errors,
  };
}
