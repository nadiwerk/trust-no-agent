/**
 * orchestrator-brief-core.mjs — the single-brief VALIDATION lane.
 *
 * Extracted from orchestrator-brief.mjs in the lane-splitting refactor
 * (whale paydown, same F29 pattern as gate-hook.mjs -> gate-floor/
 * gate-prompt/gate-fastpath/gate-veto): the constants, text-scanning
 * helpers, skill-routing tables, and the validateBrief contract for ONE
 * delegation brief. Pure logic only — no I/O, no process state; the CLI
 * wiring and verdict composition stayed in the entrypoint, the plan-level
 * validation lives in orchestrator-brief-plan.mjs, and the builder +
 * delegation decision in orchestrator-brief-verdict.mjs. Every line below
 * is verbatim from the pre-split orchestrator-brief.mjs.
 */
import { KEYWORD_TABLES, MANDATORY_DOMAINS, RECOMMENDED_DOMAINS } from './mandatory-gate.mjs';

export const BRIEF_CODES = Object.freeze({
  SECTION: 'brief-section-missing',
  RULES: 'brief-rules-missing',
  LOADING_MISSING: 'brief-loading-missing',
  LOADING_MISMATCH: 'brief-loading-mismatch',
  VERIFY_MISSING: 'brief-verify-missing',
  VERIFY_NOT_COMMAND: 'brief-verify-not-command',
  TIMEBOX_MISSING: 'brief-timebox-missing',
  TIMEBOX_INVALID: 'brief-timebox-invalid',
  PARTIAL_MISSING: 'brief-partial-missing',
  GOAL_MISSING: 'brief-goal-missing',
  READER_MISSING: 'brief-reader-missing',
  ACCEPTANCE_MISSING: 'brief-acceptance-missing',
  STEP_BUDGET_MISSING: 'brief-step-budget-missing',
  STEP_BUDGET_INVALID: 'brief-step-budget-invalid',
  RETRY_CAP_MISSING: 'brief-retry-cap-missing',
  RETRY_CAP_INVALID: 'brief-retry-cap-invalid',
  SCOPE_MISSING: 'brief-scope-missing',
  SCOPE_UNNAMED: 'brief-scope-unnamed',
  SCOPE_ESCAPES: 'brief-scope-escapes',
  SCOPE_NOT_RELATIVE: 'brief-scope-not-relative',
  FORBIDDEN: 'brief-forbidden-work',
  READONLY_WRITE_TOOL: 'brief-readonly-write-tool',
  PLAN_EMPTY: 'plan-empty',
  PLAN_TOO_MANY: 'plan-too-many',
  PLAN_DUPLICATE_ID: 'plan-duplicate-id',
  PLAN_ID_INVALID: 'plan-id-invalid',
  PLAN_UNKNOWN_DEP: 'plan-unknown-dependency',
  PLAN_CYCLE: 'plan-dependency-cycle',
  PLAN_OVERLAP: 'plan-overlap-serial',
  PLAN_CAP: 'plan-parallel-cap',
});

export const REQUIRED_SECTIONS = Object.freeze([
  'TASK', 'EXPECTED OUTCOME', 'REQUIRED TOOLS', 'MUST DO', 'MUST NOT DO', 'CONTEXT',
]);

/**
 * The contract that makes a brief complete before any work starts. A brief
 * without a goal, a reader, acceptance criteria, a step budget, and a retry
 * cap can be executed but cannot be judged — the delegate guesses what
 * "done" means, and a late goal costs the whole run (evals: drip-fed goals
 * lose ~39%). CHECK is the existing VERIFY line; one command, one meaning.
 */
export const CONTRACT_FIELDS = Object.freeze([
  ['GOAL', 'one sentence stating what this work must achieve'],
  ['READER', 'who consumes the result'],
  ['ACCEPTANCE', 'the observable condition that closes the task'],
  ['STEP BUDGET', 'the maximum number of steps before a checkpoint'],
  ['RETRY CAP', 'the maximum retries before stopping and reporting'],
]);

export const MAX_ASSIGNMENTS = 12;
export const MAX_PARALLEL = 4;

/**
 * Work that must never reach a delegate (Iron Law 4 — shared-system and
 * destructive actions are the user's call). Detectors are deliberately
 * narrow: a past-tense mention in CONTEXT ("PR 49 merged") is not a
 * directive, so these regexes run only on directive lines (directiveText).
 */
const FORBIDDEN = [
  { id: 'deploy', re: /\b(deploy|deployment|gh workflow run|docker push)\b/i, why: 'deploy needs main-session user sign-off' },
  { id: 'destructive-migration', re: /\b(drop\s+(table|column|database)|truncate\s+table|destructive\s+migration|drizzle-kit\s+migrate)\b/i, why: 'destructive migration needs main-session user sign-off' },
  { id: 'secret', re: /(\.env\b|process\.env\.[A-Z_]*(SECRET|TOKEN|KEY)|print\s+token|cat\s+\.env)/i, why: 'secrets must never reach a delegate' },
  { id: 'merge', re: /\b(gh\s+pr\s+merge|git\s+merge\b|--admin\b|\bmerge\s+(this|it|the)\s+(pr|branch))\b/i, why: 'merging is the user\'s authority' },
  { id: 'data-delete', re: /\b(delete\s+from|rm\s+-rf|drop\s+schema)\b/i, why: 'data deletion needs main-session user sign-off' },
];

/**
 * Keyword tables for skill routing: one source of truth — the classifier in
 * mandatory-gate.mjs. A copy here would let the builder demand one skill
 * while the prompt gate checked another; two tables drifting apart is how
 * routing stops holding. 'acceptance test' is added because a brief can ask
 * for one specifically.
 */
const ROUTE_KEYWORDS = {
  ...KEYWORD_TABLES,
  'expect-fail': [...KEYWORD_TABLES['expect-fail'], 'acceptance test'],
};
const ROUTED_DOMAINS = [...MANDATORY_DOMAINS, ...RECOMMENDED_DOMAINS];

function matchesAny(text, keywords) {
  return keywords.some((kw) => {
    const esc = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`\\b${esc}\\b`, 'i').test(text);
  });
}

/** Which routed skills this brief's own task text obligates. */
export function obligatedSkills(text) {
  const t = String(text ?? '').toLowerCase();
  return ROUTED_DOMAINS.filter((s) => matchesAny(t, ROUTE_KEYWORDS[s] ?? []));
}

/**
 * The domain a brief belongs to is decided by the WORK, not by its
 * boilerplate. Scanning the whole prompt would trip on the discipline block
 * itself — the rules line ends with "before being called done" (receipts
 * keyword) and PARTIAL mentions "ERROR" (root-cause keyword), so every
 * compliant brief would demand all three skills. TASK + EXPECTED OUTCOME is
 * the statement of intent; that is what routing reads.
 */
function workStatement(prompt, description = '') {
  return [sectionValue(prompt, 'TASK'), sectionValue(prompt, 'EXPECTED OUTCOME'), description]
    .filter(Boolean).join('\n');
}

/**
 * Text that tells a delegate to DO something. Forbidden-work detection reads
 * only these lines: a MUST NOT DO saying "do not deploy" is the opposite of
 * forbidden work, and a CONTEXT line describing a past merge is not a
 * directive. Scanning the whole prompt made every compliant brief fail.
 */
function directiveText(prompt) {
  return ['TASK', 'EXPECTED OUTCOME', 'MUST DO', 'VERIFY']
    .map((s) => sectionValue(prompt, s) ?? lineValue(prompt, s) ?? '')
    .filter(Boolean).join('\n');
}

// Exported for orchestrator-brief-plan.mjs — one constructor, one shape,
// never two copies drifting apart (the lane-split corollary of the
// keyword-table argument below).
export const finding = (code, severity, detail) => ({ code, severity, detail });

function lineValue(prompt, label) {
  // `[ \t]` rather than `\s` on purpose: `\s` swallows the newline and an
  // empty label would capture the NEXT line — an empty section reading as
  // filled (caught by the D-empty test in the source repo).
  const re = new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:[ \\t]*(.*)$`, 'im');
  const m = re.exec(prompt);
  return m ? m[1] : null;
}

function sectionValue(prompt, label) {
  const re = new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:\\s*\\n?([\\s\\S]*?)(?=^\\S[^:\\n]*:|$)`, 'im');
  const m = re.exec(prompt);
  return m ? m[1].trim() : null;
}

// The discipline block's three rules — same fragments the opencode
// delegation-gate checks, both languages the repo's builders emit.
const RULES_FRAGMENTS = {
  'Repo rules': ['Repo rules', 'Aturan repo'],
  verified: ['verified', 'diverifikasi'],
  'No refactoring outside the requested scope': ['No refactoring outside the requested scope', 'Jangan refactor di luar scope'],
  'No touching files outside the allowed path list': ['No touching files outside the allowed path list', 'Jangan menulis/mengubah file di luar daftar path'],
};

const hasFragment = (prompt, key) => RULES_FRAGMENTS[key].some((f) => prompt.includes(f));

const WRITE_TOOLS = /\b(edit|write|multiedit|notebookedit|bash|exec|shell|apply_patch)\b/i;
const READ_ONLY_LABEL = /\b(read[- ]only|read_only)\b/i;

/**
 * Validate one delegation brief against the §5 contract.
 * @param {{prompt?: string, scope?: string[]|string, files?: string[]}} brief
 */
export function validateBrief(brief = {}) {
  const prompt = String(brief.prompt ?? brief.task ?? '');
  const findings = [];

  for (const [key, forms] of Object.entries(RULES_FRAGMENTS)) {
    if (!forms.some((f) => prompt.includes(f))) {
      findings.push(finding(BRIEF_CODES.RULES, 'error',
        `discipline block missing rule fragment: '${key}'`));
    }
  }

  // Skills reach a delegate by two spellings — a `Loading:` line or a
  // harness-native `load_skills:` parameter echo. Either satisfies the line;
  // the WORK still decides which skills must appear in one of them.
  const loadingLine = lineValue(prompt, 'Loading');
  const loadSkillsLine = lineValue(prompt, 'load_skills');
  if (loadingLine === null && loadSkillsLine === null) {
    const obligated = obligatedSkills(workStatement(prompt, brief.description));
    findings.push(finding(BRIEF_CODES.LOADING_MISSING, 'error',
      obligated.length
        ? `no Loading line for routed skill(s) ${obligated.join(', ')} — the work triggers their domain`
        : 'no `Loading:`/`load_skills:` line — routed skills never reach the delegate'));
  } else {
    const named = [loadingLine, loadSkillsLine].filter(Boolean).join('\n');
    const obligated = obligatedSkills(workStatement(prompt, brief.description));
    const missing = obligated.filter((s) => !new RegExp(`\\b${s}\\b`).test(named));
    if (missing.length > 0) {
      findings.push(finding(BRIEF_CODES.LOADING_MISMATCH, 'error',
        `work obligates ${missing.join(', ')} but Loading/load_skills names only: ${named.trim()}`));
    }
  }

  for (const section of REQUIRED_SECTIONS) {
    if (lineValue(prompt, section) === null && sectionValue(prompt, section) === null) {
      findings.push(finding(`${BRIEF_CODES.SECTION}:${section}`, 'error',
        `missing section '${section}:'`));
    }
  }

  const verify = lineValue(prompt, 'VERIFY');
  if (verify === null) {
    findings.push(finding(BRIEF_CODES.VERIFY_MISSING, 'error', 'VERIFY: required'));
  } else if (verify.trim() === '' || /^\(/.test(verify.trim())) {
    findings.push(finding(BRIEF_CODES.VERIFY_NOT_COMMAND, 'error',
      'VERIFY must be the literal command, not a placeholder'));
  }

  const timebox = lineValue(prompt, 'TIMEBOX');
  if (timebox === null) {
    findings.push(finding(BRIEF_CODES.TIMEBOX_MISSING, 'error', 'TIMEBOX: required (minutes)'));
  } else if (!/\d/.test(timebox)) {
    findings.push(finding(BRIEF_CODES.TIMEBOX_INVALID, 'error',
      `TIMEBOX "${timebox.trim()}" carries no minute count`));
  }

  if (lineValue(prompt, 'PARTIAL') === null) {
    findings.push(finding(BRIEF_CODES.PARTIAL_MISSING, 'error', 'PARTIAL: required'));
  }

  // The contract fields: without these, a delegate can run but cannot know
  // what "done" means. They are line fields, not sections, so a short brief
  // stays short.
  const missingCode = {
    GOAL: BRIEF_CODES.GOAL_MISSING,
    READER: BRIEF_CODES.READER_MISSING,
    ACCEPTANCE: BRIEF_CODES.ACCEPTANCE_MISSING,
    'STEP BUDGET': BRIEF_CODES.STEP_BUDGET_MISSING,
    'RETRY CAP': BRIEF_CODES.RETRY_CAP_MISSING,
  };
  for (const [label, why] of CONTRACT_FIELDS) {
    const value = lineValue(prompt, label);
    if (value === null || value.trim() === '' || /^\([^()]*\)$/.test(value.trim())) {
      findings.push(finding(missingCode[label], 'error',
        `${label}: required — ${why}`));
    }
  }
  const stepBudget = lineValue(prompt, 'STEP BUDGET');
  if (stepBudget !== null && !/\d/.test(stepBudget)) {
    findings.push(finding(BRIEF_CODES.STEP_BUDGET_INVALID, 'error',
      `STEP BUDGET "${stepBudget.trim()}" carries no number of steps`));
  }
  const retryCap = lineValue(prompt, 'RETRY CAP');
  if (retryCap !== null && !/\d/.test(retryCap)) {
    findings.push(finding(BRIEF_CODES.RETRY_CAP_INVALID, 'error',
      `RETRY CAP "${retryCap.trim()}" carries no attempt count`));
  }

  // Read-only delegates carrying write tools is a silent privilege leak.
  const tools = sectionValue(prompt, 'REQUIRED TOOLS') ?? lineValue(prompt, 'REQUIRED TOOLS') ?? '';
  if (READ_ONLY_LABEL.test(tools) && WRITE_TOOLS.test(tools.replace(READ_ONLY_LABEL, ''))) {
    findings.push(finding(BRIEF_CODES.READONLY_WRITE_TOOL, 'error',
      'brief declared read-only but REQUIRED TOOLS lists a write tool'));
  }

  // Scope: the delegate's boundary must be declared AND echoed in its prompt.
  const fieldScope = brief.scope ?? brief.files;
  const scopeFromLine = lineValue(prompt, 'Scope');
  const scope = fieldScope ?? scopeFromLine;
  if (scope == null || (Array.isArray(scope) && scope.length === 0)) {
    // Absent scope is a warn, not a veto: §5 pins the discipline block +
    // sections + window + Loading, and adopter briefs predate the field.
    // A scope that IS declared but malformed or unechoed still fails loudly.
    findings.push(finding(BRIEF_CODES.SCOPE_MISSING, 'warn',
      'no scope declared — a project-relative path list bounds the delegate'));
  } else {
    const list = Array.isArray(scope) ? scope : String(scope).split(',').map((s) => s.trim()).filter(Boolean);
    const escaping = list.filter((p) => String(p).includes('..'));
    if (escaping.length) findings.push(finding(BRIEF_CODES.SCOPE_ESCAPES, 'error',
      `scope escapes the checkout: ${escaping.join(', ')}`));
    const absolute = list.filter((p) => /^([A-Za-z]:|[\\/])/.test(String(p)));
    if (absolute.length) findings.push(finding(BRIEF_CODES.SCOPE_NOT_RELATIVE, 'error',
      `scope must be project-relative: ${absolute.join(', ')}`));
    // "declared but not echoed to the worker" is a different defect from "no
    // scope at all" — the delegate cannot know a boundary it never saw.
    const unnamed = list.filter((p) => !prompt.includes(String(p)));
    if (unnamed.length) findings.push(finding(BRIEF_CODES.SCOPE_UNNAMED, 'warn',
      `scope ${unnamed.join(', ')} not named in the prompt — delegate cannot know its boundary`));
  }

  for (const rule of FORBIDDEN) {
    if (rule.re.test(directiveText(prompt))) {
      findings.push(finding(BRIEF_CODES.FORBIDDEN, 'error', `${rule.id}: ${rule.why}`));
    }
  }

  return { ok: findings.every((f) => f.severity !== 'error'), findings };
}
