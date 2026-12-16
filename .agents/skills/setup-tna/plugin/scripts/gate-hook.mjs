#!/usr/bin/env node
/**
 * trust-no-agent — Claude Code hook: the router's mechanical boundary.
 *
 * Two jobs, both driven by the event Claude Code puts on stdin:
 *
 *   SessionStart → inject the discipline floor (Iron Laws +
 *     the MANDATORY section, derived from the live AGENTS.md so the injected
 *     block cannot drift from the rules it re-injects — the same invariant as
 *     scripts/reinject.mjs in the framework repo). This single event covers
 *     startup, resume, and compaction: both harnesses re-fire SessionStart with
 *     `source: "compact"` after a compaction, and PostCompact cannot carry the
 *     context (see the handler for the measurements).
 *
 *   UserPromptSubmit → classify the prompt against the three MANDATORY domains
 *     with the framework's own classifier (mandatory-gate.mjs) and inject a
 *     LOAD directive when a domain is touched.
 *
 * Contract notes (deliberate, each one load-bearing):
 *
 *   - FAIL-OPEN, ALWAYS. Any error — missing router, missing classifier,
 *     unparsable stdin — exits 0 with no output. A discipline layer that can
 *     break the user's session is worse than no discipline layer, and a hook
 *     that fails loudly on a correct install teaches the user to ignore it.
 *
 *   - A KEYWORD SIGNAL IS NOT PROOF. The classifier is a binary matcher; its
 *     findings are "check whether this rule applies", never "you violated it".
 *     The injected text says so, and nothing here blocks a tool call — an
 *     uncalibrated keyword gate that hard-fails on the word "done" would fire
 *     on "I'm done explaining" (spec §Constraints, and the v0.1.15 lesson).
 *
 *   - THE FLOOR TEXT IS LOADED FROM THE ROUTER, NOT COPIED. If AGENTS.md is
 *     missing, the hook says nothing rather than injecting a stale copy.
 *
 *   - PRETOOL DENY IS THE ONE LOUD ANSWER. PreToolUse on a classified
 *     irreversible action without sign-off + fresh evidence returns a deny
 *     decision on stdout (exit 0) — see denyPreTool for the shape and the live probes
 *     behind it. Everything else about this hook stays fail-open: unparseable
 *     input, unknown shapes, and allowed calls all exit 0 silent. A veto that
 *     fires on hook confusion would teach the user to uninstall it.
 *
 * Usage (this is a hook, not a CLI):
 *   echo '{"hook_event_name":"UserPromptSubmit","prompt":"fix the crash"}' \
 *     | node gate-hook.mjs
 */

/**
 * Imports are DYNAMIC so a broken install is loud instead of silent.
 *
 * Origin 2026-11-03 (audit P0). These were static imports. A missing or broken
 * sibling module — a partial payload, a deleted file, a syntax error next door
 * — made Node exit 1 BEFORE main() ran and printed nothing on stdout, and
 * main()'s own try/catch cannot catch a module-load throw (measured: a copy of
 * this file without its siblings exited 1 with ERR_MODULE_NOT_FOUND). On Claude
 * Code, "exit 1 without valid JSON" is a NON-BLOCKING hook error, so the floor
 * and the veto vanished for the whole session while the session looked normal;
 * `--self-check` lives in this same module and could not report it either.
 * Codex's handling of exit 1 is unverified, which is reason enough not to rely
 * on it. A load failure is now the documented warn-but-allow answer: exit 0
 * with a user-visible `systemMessage` that names the gate as inactive.
 */
let readFileSync, existsSync, writeSync, writeFileSync, mkdirSync;
let dirname, join;
let fileURLToPath;
let buildReinject, decideBefore, logVeto, observeAfter, recordedTestRun, TEST_RUN, codexTranscriptExit, reconcileTranscriptEvidence, parseSkillOverlays, composeFloor, parseStamp, vetoVerdict, matchesAnyCommand, gitTargetDir, recordApproval, consumeApproval, wouldDenyCommand;
let LOAD_ERROR = null;
try {
  ({ readFileSync, existsSync, writeSync, writeFileSync, mkdirSync } = await import('node:fs'));
  ({ dirname, join } = await import('node:path'));
  ({ fileURLToPath } = await import('node:url'));
  // The EAGER set is exactly what the exported SYNC functions need —
  // scanSessionOverlays/canonicalSessionFloor are called synchronously by
  // the doctor, so their dependencies cannot wait for a lazy load. The
  // verdict half (tna-gate, action-gate, receipt-enforcement, onboarding)
  // loads on demand via loadGate(): measured 2026-11-24, module import tax
  // was ~36 ms of every ~98 ms hook call, paid by tool events that could
  // never reach the gate.
  ({ buildReinject } = await import('./reinject.mjs'));
  ({ parseSkillOverlays } = await import('./overlay-registry.mjs'));
  ({ composeFloor } = await import('./floor-composer.mjs'));
} catch (err) {
  LOAD_ERROR = err;
}

/**
 * The warning a load failure emits. `systemMessage` is the documented
 * user-visible field on BOTH harnesses (Claude renders it without turning it
 * into a decision; Codex carries it as a common output field), and exit 0
 * blocks nothing. `--self-check` gets the same text as plain lines so the
 * doctor can tell "installed and quiet" from "installed and broken".
 */
function loadFailureMessage() {
  const detail = String(LOAD_ERROR?.message ?? LOAD_ERROR ?? 'unknown load error').split('\n')[0];
  return `[trust-no-agent] the gate hook could not load its modules (${detail}). ` +
    "This session's discipline floor and irreversible-action veto are INACTIVE. " +
    'Reinstall the plugin or run node plugin/scripts/doctor.mjs, then restart the session.';
}

/**
 * True when this file is the process entry point. A load failure may only
 * exit the process when the HOOK is what the harness ran: imported as a
 * library (the doctor's overlay scan), the module must fail the import so the
 * caller can catch it. Measured 2026-11-03: without this guard the load-failure
 * handler called process.exit(0) inside the doctor and truncated its report
 * halfway — the shell-configured `systemMessage` even landed in the doctor's
 * own stdout.
 */
const IS_ENTRY = typeof process.argv[1] === 'string' && process.argv[1].endsWith('gate-hook.mjs');

/** The warn-but-allow answer for a load failure — entry point only. */
function emitLoadFailure() {
  try {
    const selfCheck = process.argv.includes('--self-check');
    process.stdout.write((selfCheck ? loadFailureMessage() : JSON.stringify({ systemMessage: loadFailureMessage() })) + '\n');
  } catch {
    /* nothing left to report through */
  }
  process.exit(0);
}

if (LOAD_ERROR) {
  if (!IS_ENTRY) throw LOAD_ERROR;  // let the importer decide (doctor reports it)
  emitLoadFailure();
}

/**
 * The verdict half, loaded on demand. A `false` from mayGatePreTool means
 * neither buildPreToolVerdict nor receiptVerdict could return a verdict, so
 * these modules are never imported on the fast path — and a load failure
 * found only here reports through the same warn-but-allow contract as an
 * eager one. The classifier keeps its designed-inert semantics: absent, the
 * prompt half is quiet, never a LOAD_ERROR.
 */
let GATE_READY = false;
async function loadGate() {
  if (GATE_READY) return;
  GATE_READY = true;
  try {
    ({ decideBefore, logVeto, observeAfter, recordedTestRun } = await import('./tna-gate.mjs'));
    ({ TEST_RUN } = await import('./test-runners.mjs'));
    ({ codexTranscriptExit, reconcileTranscriptEvidence } = await import('./transcript-evidence.mjs'));
    ({ parseStamp } = await import('./onboarding-stamp.mjs'));
    ({ vetoVerdict } = await import('./receipt-enforcement.mjs'));
    ({ matchesAnyCommand, gitTargetDir } = await import('./action-gate.mjs'));
    ({ recordApproval, consumeApproval, wouldDenyCommand } = await import('./action-approval.mjs'));
  } catch (err) {
    LOAD_ERROR = err;
  }
  if (process.env.TNA_DEBUG_HOOK) {
    try { writeSync(2, '[gate-hook] verdict modules: tna-gate.mjs action-gate.mjs receipt-enforcement.mjs onboarding-stamp.mjs\n'); } catch { /* debug only */ }
  }
  try {
    ({ classifyPrompt: classify, MANDATORY_DOMAINS: mandatoryDomains } = await import(
      new URL('./mandatory-gate.mjs', import.meta.url).href
    ));
  } catch {
    classify = null; // no classifier → the mandatory half is inert; advisory scan below still runs
  }
  try {
    ({ recommendSkillsForPrompt: recommendSkills, formatSkillRecommendations: formatRecommendations } = await import(
      new URL('./skill-recommendation.mjs', import.meta.url).href
    ));
  } catch {
    recommendSkills = null; // advisory recall is additive — never a load failure
  }
}

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = join(HERE, '..');

// The discipline floor spans TWO files and neither carries both halves:
// the four Iron Laws live in WORKFLOW.md, the MANDATORY section in AGENTS.md.
// (Learned the hard way — see the extractFloor note below.) The plugin carries
// copies of both; the framework repo checkout is a fallback for a plugin copy
// that has gone stale. Plugin copies are preferred so the hook keeps working
// when the repo has moved (re-clone, repo deleted, another checkout).
const ROUTER_SOURCE_FILES = ['WORKFLOW.md', 'AGENTS.md'];
const ROUTER_ROOTS = [
  PLUGIN_ROOT,
  join(process.env.HOME || process.env.USERPROFILE || '', 'projects', 'trust-no-agent'),
];

function readStdin() {
  try {
    return readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

/** The discipline floor: Iron Laws + the MANDATORY section, quoted from AGENTS.md.
 *
 * Extraction is delegated to the framework's own `buildReinject` (reinject.mjs)
 * rather than reimplemented here. First draft of this hook hand-rolled a regex
 * over the router and silently dropped the Iron Laws — the laws live in a
 * fenced block under "## The four Iron Laws", and the hand-rolled matcher
 * neither found that heading nor matched the lines inside it, so the hook
 * injected the MANDATORY section alone and looked like it worked. That is the
 * exact silent-failure mode the framework exists to kill (AGENTS.md §2), and
 * the reason the tested extractor is the one that ships.
 */
function extractFloor(agentsText) {
  const block = buildReinject(agentsText);
  if (!block) return null;
  // Drop the extractor's header line — this hook supplies its own framing.
  const lines = block.split(/\r?\n/);
  const firstHeading = lines.findIndex((l) => /^#+\s/.test(l));
  const body = (firstHeading === -1 ? lines : lines.slice(firstHeading)).join('\n').trim();
  return body || null;
}

/**
 * Where are the skills, really?
 *
 * Both candidate roots ship with the plugin, and the personal dir is where the
 * documented manual install copies them. The floor used to assert the personal
 * dir unconditionally — an assumption, and the plugin install does not put
 * skills there, so on a machine that installed only through the marketplace the
 * sentence pointed the agent at an empty directory. Check, then say only what
 * exists (2026-09-30, gap found by walking the install paths of a fresh
 * adopter).
 *
 * @returns {{roots: string[], text: string}}
 */
function resolveSkillRoots() {
  const candidates = [
    join(PLUGIN_ROOT, 'skills'),
    join(process.env.CLAUDE_CONFIG_DIR || join(process.env.HOME || process.env.USERPROFILE || '', '.claude'), 'skills'),
  ];
  const roots = candidates.filter((p) => p && existsSync(p));
  if (roots.length)
    return {
      roots,
      text:
        `Skills are available at: ${roots.join(', ')}. Check the trigger matrix before ` +
        'responding; the three MANDATORY skills load on their domain, not on self-trigger.',
    };
  return {
    roots: [],
    text:
      'No skill directory found next to the router or in the personal skills dir — the ' +
      'router is active but the skills may not be installed; verify the install ' +
      '(docs/installation.md) before relying on a skill load.',
  };
}

function buildSessionStartContext() {
  const r = scanSessionOverlays(process.cwd());
  return r ? r.text : null;
}

/**
 * Scan the session's overlay registry and compose the floor in ONE place —
 * the session hook and the doctor share this seam, so the doctor's
 * budget-omission count is provably the number the session would omit (a
 * count computed against a different string would be a lie with a number).
 * Fail-open: an absent or unreadable registry leaves the canonical floor
 * standing with a named error for the doctor.
 */
export function scanSessionOverlays(cwd, routerRoot = null) {
  const canonical = canonicalSessionFloor(routerRoot);
  if (!canonical) return null;
  let entries = [];
  let errors = [];
  try {
    ({ entries, errors } = parseSkillOverlays(join(cwd, '.trust', 'skills-overlay')));
  } catch (e) {
    errors = [`registry unreadable — ${e && e.message ? e.message : 'unknown error'}`];
  }
  const { text, omitted } = composeFloor({ canonicalFloor: canonical, overlays: entries, budget: 4000 });
  return { canonical, entries, errors, omitted, text };
}

/**
 * The canonical session floor — the pre-composition string the SessionStart
 * floor is built from. Exported so the doctor computes the overlay budget
 * omission against the SAME canonical floor the session receives; a count
 * computed against a different string would be a lie with a number.
 */
export function canonicalSessionFloor(routerRoot = null) {
  // routerRoot pins the lookup to one tree (the floor-composer CLI regenerates
  // a floor file for an arbitrary checkout); the session hook and doctor pass
  // nothing and get the standard root search exactly as before.
  for (const root of routerRoot ? [routerRoot] : ROUTER_ROOTS) {
    if (!root) continue;
    const texts = ROUTER_SOURCE_FILES.map((f) => join(root, f))
      .filter((p) => existsSync(p))
      .map((p) => readFileSync(p, 'utf8'));
    if (!texts.length) continue;
    const floor = extractFloor(texts.join('\n\n'));
    if (!floor) continue;
    return (
      'trust-no-agent — the router is installed. These rules are active in this session, ' +
      'quoted verbatim from the router (WORKFLOW.md + AGENTS.md):\n\n' +
      floor +
      '\n\n' +
      resolveSkillRoots().text
    );
  }
  return null;
}

/**
 * `--self-check`: report what this hook resolved, for the human verifying an
 * install.
 *
 * Why it exists: the hook fails OPEN by design, so its absence is silent — a
 * session with no floor looks exactly like a session with one, and the only
 * honest signal was the user noticing the rules were not there. This mode makes
 * the difference between "wired and quiet" and "not wired" observable without
 * breaking the fail-open contract: it is opt-in, and the hook paths the harness
 * calls stay exactly as before (2026-09-30).
 */
function selfCheck() {
  const routerRoot = ROUTER_ROOTS.find((r) => r && existsSync(join(r, 'WORKFLOW.md')) && existsSync(join(r, 'AGENTS.md')));
  const skills = resolveSkillRoots();
  const classifier = existsSync(join(HERE, 'mandatory-gate.mjs'));
  const lines = [
    `router: ${routerRoot ? 'FOUND at ' + routerRoot : 'NOT FOUND (looked in: ' + ROUTER_ROOTS.filter(Boolean).join(', ') + ')'}`,
    `skills: ${skills.roots.length ? 'FOUND at ' + skills.roots.join(', ') : 'NOT FOUND'}`,
    `classifier: ${classifier ? 'FOUND at ' + join(HERE, 'mandatory-gate.mjs') : 'NOT FOUND'}`,
    `hooks: wired by the harness — if the floor does not appear at session start, re-check hooks.json (${join(HERE, '..', 'hooks', 'hooks.json')})`,
  ];
  process.stdout.write(lines.join('\n') + '\n');
}

// One directive per domain — the flag is a per-turn injection, so every
// sentence the skill's own body already carries is narration paid on every
// flag (measured 2026-11-30: 671 chars for a two-domain flag; gate-hook.test
// section S pins the bound).
const DOMAIN_INSTRUCTION = {
  'expect-fail': 'no production code or test without a failing test first',
  'root-cause': 'find the root cause before proposing a fix',
  receipts: 'no done-claim, commit, or PR without fresh in-session verification',
  'pr-flow': 'PR lifecycle discipline (recommended domain, not an Iron-Law gate)',
};

let classify = null;
let mandatoryDomains = [];
let recommendSkills = null;
let formatRecommendations = null;

/**
 * Opening-time obligation (F1/F24, measured on devin 2026-12-15): operational
 * units — install/config/audit sessions — are shell-only, so write-detection
 * never engages and the done-gate saw nothing to evaluate; the session closed
 * with no receipt owed. The MANDATORY-domain classification already runs here
 * at admission, and that IS the unit opening: stamp it into the done-gate
 * state the Stop evaluation reads. Harness-agnostic by design — the file is
 * inert where no devin done-gate runs, and the obligation itself is real
 * regardless of which harness the session rides. Never throws: admission is
 * never broken by the obligation layer.
 */
/**
 * Enforcement-liveness beacon (F26, 2026-12-16). The droid first-session
 * ledger-overwrite anomaly was never reproducible — the suspected failure mode
 * is cold-start hooks not firing at all, which by construction leaves no
 * evidence of itself. This beacon is the recurrence detector: SessionStart
 * refreshes it, so post-hoc audit can correlate project activity against
 * enforcement presence. Harness-agnostic, fire-and-forget: the write must
 * never break the floor, the session, or the hook — fail-open beats
 * observability, always.
 */
function writeEnforcementBeacon(cwd, event, payload) {
  try {
    const project = process.env.DEVIN_PROJECT_DIR || cwd || process.cwd();
    const dir = join(project, '.trust');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'tna-enforcement-alive.json'), JSON.stringify({
      ts: new Date().toISOString(),
      event,
      source: typeof payload?.source === 'string' ? payload.source : undefined,
    }) + '\n');
  } catch { /* observability never outranks the session */ }
}

function stampDoneObligation(cwd, domains) {
  try {
    const project = process.env.DEVIN_PROJECT_DIR || cwd || process.cwd();
    const statePath = process.env.TNA_DONE_GATE_STATE || join(project, '.trust', 'done-gate-devin.json');
    let s = {};
    try { s = JSON.parse(readFileSync(statePath, 'utf8')); } catch { /* blank or unreadable — merge over */ }
    if (!s || typeof s !== 'object') s = {};
    s.obligationTs = Date.now();
    s.obligationDomains = domains;
    mkdirSync(dirname(statePath), { recursive: true });
    writeFileSync(statePath, JSON.stringify(s));
  } catch { /* the obligation layer never breaks admission */ }
}

function buildPromptContext(prompt, cwd = process.cwd(), hitsOut = null) {
  if (!prompt) return null;
  const sections = [];
  let hits = [];
  if (classify) {
    try {
      const verdict = classify(prompt);
      hits = Object.entries(verdict ?? {})
        .filter(([, v]) => v)
        .map(([k]) => k);
    } catch {
      hits = [];
    }
  }

  // Registry recall is admission-facing, but a hit on a gate-managed skill is
  // not advisory: it is the same mandatory domain discovered through the
  // multilingual matcher rather than the legacy keyword table. Escalate those
  // names into the mandatory block and keep the advisory tier for the rest.
  let registryHits = [];
  if (recommendSkills) {
    try {
      registryHits = recommendSkills(prompt, { projectDir: cwd, exclude: hits, cap: 6 }).hits;
      for (const hit of registryHits) {
        if (DOMAIN_INSTRUCTION[hit.name] && !hits.includes(hit.name)) hits.push(hit.name);
      }
    } catch {
      registryHits = [];
    }
  }

  if (hits.length) {
    const lines = hits.map((h) => `- **${h}** — ${DOMAIN_INSTRUCTION[h]}`);
    const mandatoryOnly = hits.every((h) => mandatoryDomains.includes(h));
    sections.push(
      (mandatoryOnly
        ? 'trust-no-agent mandatory-gate flagged this request '
        : 'trust-no-agent gate flagged this request ') +
      '(keyword signal — verify, it is not proof of a violation):\n\n' +
      lines.join('\n') +
      '\n\nLoad each flagged skill before the work it governs — or name the false flag and proceed.'
    );
  }

  if (formatRecommendations && registryHits.length) {
    try {
      const advisory = registryHits.filter((hit) => !hits.includes(hit.name));
      const text = formatRecommendations(advisory);
      if (text) sections.push(text);
    } catch {
      /* advisory recall never breaks admission */
    }
  }
  if (Array.isArray(hitsOut)) hitsOut.push(...hits);
  return sections.length ? sections.join('\n\n') : null;
}

function emit(eventName, context) {
  if (!context) return;
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: eventName,
        additionalContext: context,
      },
    })
  );
}

/**
 * PreToolUse verdict: the same irreversible-action boundary as the opencode
 * veto (ticket 02's decideBefore over the project's recorded evidence),
 * answered in the hook runner's exit code. The tool name and input are read
 * from the harness payload (`tool_name`/`tool_input`, with `tool`/`args`
 * aliases); the evidence is read from the payload's `cwd`, so a session
 * running in a project dir shares that project's test-run record. A payload
 * too shapeless to judge returns null — deny needs a classified action, and
 * confusion is always fail-open (the contract pinned by the B-suite).
 */
function buildPreToolVerdict(payload) {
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
function targetDirFor(input, cwd) {
  const command = typeof input?.command === 'string' ? input.command : '';
  const target = command && matchesAnyCommand(command) ? gitTargetDir(command, cwd) : null;
  return target && existsSync(target) ? target : cwd;
}

/**
 * The fast-path pre-filter: a STRICT SUPERSET of everything the verdict path
 * can gate, so `false` proves both verdicts would return null and skipping
 * the load is observably identical to running it. The needle set covers the
 * irreversible literals (commit/push/publish/merge/release), the destructive
 * git families (reset/clean/branch/tag, `gh pr`), the installer entrypoint
 * (onboarding.mjs), the shared-root path fragments and the copy/move program
 * family whose relative destinations only resolve through them, the recursive-
 * delete program family (rm, del, erase, rd, rmdir, remove-item, ri — wider
 * than the `rm -rf` literal), and the ledger path. Quotes and backslashes are
 * erased before matching because the classifier's splitWords consumes them:
 * `git com'mit'` IS a gated commit, so the filter must see it too.
 * Overmatches cost one module load and are free; an undermatch is a fail-open
 * hole — gate-hook-fastpath.test.mjs runs the real classifier as the oracle.
 */
// `computer`/`browser` keyed on the NAMESPACE, not the verbs (F30b): the synthetic
// input-injection candidates and the eval cells that carry them both mention the
// namespace — a verb-keyed needle would rot the day omp ships a new actuation verb.
const PRE_GATE_HINT = /commit|push|publish|merge|release|reset|clean|branch|tag|\bpr\b|\bcomputer\b|\bbrowser\b|onboarding\.mjs|progress\.txt|\.tna|\.agents\/skills|\.claude|\.codex|\.omp\/agent|\.pi\/agent|opencode|\.dsh|\.gemini\/config|\.gemini\/settings\.json|\.config\/devin|\brm\b|\bdel\b|\berase\b|\brd\b|\brmdir\b|\bremove-item\b|\bri\b|\bcp\b|\bmv\b|\bcopy\b|\bmove\b|\brsync\b/i;

function toolInputOf(payload) {
  return payload && typeof payload.tool_input === 'object' && payload.tool_input ? payload.tool_input
    : payload && typeof payload.args === 'object' && payload.args ? payload.args : null;
}

export function mayGatePreTool(payload) {
  const input = toolInputOf(payload);
  if (!input) return false;
  let raw;
  try {
    // The whole payload, not just tool_input (commit-signoff ticket 02): cwd
    // carries the shared-root fragment whenever a relative copy/move or
    // write-tool path can only resolve into shared state through it.
    raw = JSON.stringify(payload);
  } catch {
    return true; // unserializable → unjudgeable → let the full gate decide
  }
  // Two normalizations because neither alone survives both spellings: erasing
  // backslashes keeps quote-split needles visible (`git com'mit'` IS a gated
  // commit), while folding them to forward slashes keeps Windows path
  // fragments matchable (`.agents\skills` IS `.agents/skills` to the
  // classifier, whose normalizeSlashes makes the same fold).
  const erased = raw.replace(/["'\\]/g, '');
  const slashed = raw.replace(/\\/g, '/').replace(/["']/g, '');
  return PRE_GATE_HINT.test(erased) || PRE_GATE_HINT.test(slashed);
}

function cwdFor(payload) {
  return typeof payload.cwd === 'string' && payload.cwd ? payload.cwd : process.cwd();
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

function denyPreTool(reason) {
  writeSync(1, JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: `[trust-no-agent] ${reason}`,
    },
  }) + '\n');
  process.exit(0);
}

async function main() {  // Opt-in reporting path: the harness never passes --self-check, so this
  // cannot affect a live session. The self-check still loads the verdict
  // half first — with lazy loading an exit 0 would otherwise prove nothing.
  if (process.argv.includes('--self-check')) {
    await loadGate();
    if (LOAD_ERROR) emitLoadFailure();
    return selfCheck();
  }
  let payload = {};
  try {
    const raw = readStdin();
    payload = raw ? JSON.parse(raw) : {};
  } catch {
    payload = {};
  }

  // Onboarding consent (onboarding ticket 07): the stamp from the project
  // cwd gates this hook. Declined hooks -> nothing runs; declined floor ->
  // the floor is not emitted; declined evidence gate -> the veto does not
  // fire. No stamp keeps the fail-closed default (the pre-onboarding
  // behavior). Consent is real by construction — the menu is not decoration.
  // The stamp is read only by paths that can do work: a skipped fast-path
  // event exits silently either way, so the read is observably identical.
  const consentChecked = () => {
    const c = readConsent(cwdFor(payload));
    return { consent: c, hooksOff: !!(c && !c.components.hooks) };
  };

  const event = String(payload.hook_event_name || '');
  try {
    if (event === 'UserPromptSubmit') {
      await loadGate();
      if (LOAD_ERROR) emitLoadFailure();
      const { consent, hooksOff } = consentChecked();
      if (hooksOff) process.exit(0);
      const promptText = String(payload.prompt || '');
      const approvalNote = capturePromptApproval(promptText, cwdFor(payload));
      const promptHits = [];
      const promptCtx = buildPromptContext(promptText, cwdFor(payload), promptHits);
      // The stamp rides the evidenceGate consent: the obligation is the
      // opening half of evidence enforcement, so declining the gate declines
      // the obligation with it (xwf-04 ruling logic, extended at opening).
      if ((!consent || consent.components.evidenceGate !== false) && Array.isArray(mandatoryDomains)) {
        const mandatory = promptHits.filter((h) => mandatoryDomains.includes(h));
        if (mandatory.length) stampDoneObligation(cwdFor(payload), mandatory);
      }
      emit(event, [approvalNote, promptCtx].filter(Boolean).join('\n\n'));
    } else if (event === 'SessionStart') {
      await loadGate();
      if (LOAD_ERROR) emitLoadFailure();
      const { consent, hooksOff } = consentChecked();
      if (hooksOff) process.exit(0);
      // SessionStart is the ONLY delivery path for the floor, by measurement,
      // not by preference (2026-11-03). Both harnesses fire it with
      // `source: "compact"` after a compaction, and it accepts
      // `hookSpecificOutput.additionalContext`; neither manifest wires
      // PostCompact any more, because Claude discards `systemMessage`/`continue`
      // on that event and documents additionalContext only for SessionStart,
      // SubagentStart and PostModelSwitch, while Codex's PostCompact accepts the
      // common output fields only. The old `|| event === 'PostCompact'` branch
      // emitted JSON that both harnesses dropped — a hook that ran and did
      // nothing, which reads exactly like a hook that worked.
      writeEnforcementBeacon(cwdFor(payload), event, payload);
      if (!consent || consent.components.floor !== false) emit(event, buildSessionStartContext());
    } else if (event === 'PreToolUse') {
      // Fast path: mayGatePreTool is a strict superset of the gated-action
      // space, so false proves both verdicts below would be null — skipping
      // the load is the same silent allow, not a shortcut around the gate.
      if (mayGatePreTool(payload)) {
        await loadGate();
        if (LOAD_ERROR) emitLoadFailure();
        const { consent, hooksOff } = consentChecked();
        if (hooksOff) process.exit(0);
        let verdict = null;
        let rv = null;
        if (!consent || consent.components.evidenceGate !== false) {
          // Codex reconciliation (F2): the rollout journal entry for a test
          // run exists by the time the NEXT gated action arrives — record it
          // before the verdict reads evidence state. No-op on every other
          // harness (no transcript_path in the payload).
          try { reconcileTranscriptEvidence(typeof payload.cwd === 'string' ? payload.cwd : process.cwd(), payload.transcript_path, observeAfter); } catch { /* never blocks the verdict */ }
          try {
            verdict = buildPreToolVerdict(payload);
          } catch {
            verdict = null; // unjudgeable → fail-open, same as every other error here
          }
          // The receipt rule (receipt-enforcement ticket 05): a commit's newest
          // ledger entry must carry a valid receipt (and a gateable claim).
          // Consent binding 2026-12-04 (xwf-04 ruling): it rides the evidenceGate
          // component — receipts ARE the evidence-of-claims layer, and a user
          // declining commit-time evidence enforcement declines both. Before the
          // strict doctrine this ran unconditionally but vacuously for no-ledger,
          // so the binding was never observable.
          rv = receiptVerdict(payload);
        }
        // Compose rather than first-hit-wins: when both the receipt layer and
        // the evidence layer refuse, the denial names BOTH — a worker fixing
        // one hole and hitting the other reads it as a moving goalpost.
        const denied = [verdict, rv].filter((v) => v && !v.allow);
        if (denied.length) {
          logVeto(payload.cwd, { harness: 'gate-hook', tool: String(payload.tool_name ?? payload.tool ?? ''), command: String(payload.tool_input?.command ?? payload.args?.command ?? '') });
          denyPreTool(denied.map((v) => v.reason).join(' — and — '));
        }
        // Composition-time consumption (2026-12-13): the verdict validated
        // WITHOUT spending the approval, so the independent receipt denial
        // above can never burn it — the spec's "consumed at the moment it
        // opens the gate" is this moment, after every layer agreed to open.
        // A lost concurrent race fails closed: exactly one spender wins.
        if (verdict && verdict.allow && verdict.consumeFingerprint) {
          const consumed = consumeApproval({ fingerprint: verdict.consumeFingerprint, root: verdict.consumeTarget });
          if (!consumed.ok) {
            logVeto(payload.cwd, { harness: 'gate-hook', tool: String(payload.tool_name ?? payload.tool ?? ''), command: String(payload.tool_input?.command ?? payload.args?.command ?? '') });
            const cmd = String(payload.tool_input?.command ?? payload.args?.command ?? '');
            denyPreTool(`irreversible action — approval consumption failed at the final allow (${consumed.reason}) — a concurrent spender won or the artifact drifted; re-prepare with: ${wouldDenyCommand(`--prepare-approval ${JSON.stringify(cmd)}`)}`);
          }
        }
        // Positive allow evidence (roast r1 F6): silent exit-0 cannot tell an
        // evaluated allow from a crashed fail-open, so stderr carries the
        // outcome — the harness's verbose channel; stdout stays the JSON
        // decision contract. 'unjudgeable' means the verdict path did not
        // evaluate (declined evidence gate, unjudgeable input, thrown error).
        process.stderr.write(`[tna] evaluated: ${verdict && verdict.allow ? 'allow' : 'unjudgeable'}\n`);
      }
    } else if (event === 'PostToolUse') {
      // Evidence recording (the opencode execute.after mirror): a finished
      // tool call whose command was a real test-run invocation records
      // testPassFresh itself — evidence from the session's own runs, not an
      // out-of-band write. observeAfter's contract keeps the boundaries:
      // only a matched runner invocation records, an unknown outcome records
      // nothing, and recording never throws (wrapped like every event here).
      try {
        const toolName = String(payload.tool_name ?? payload.tool ?? '');
        const input = toolInputOf(payload);
        if (toolName && input && typeof input.command === 'string') {
          await loadGate();
          if (LOAD_ERROR) emitLoadFailure();
          const { hooksOff } = consentChecked();
          if (hooksOff) process.exit(0);
          const cwd = cwdFor(payload);
          // Pass the WHOLE response through, not just an error flag.
          //
          // Origin 2026-10-25 (audit-run-blockers #2, measured): this built
          // `{ metadata: { error: resp.error ?? null } }` and dropped everything
          // else — including `exitCode` and `stdout`. `observeAfter` then inferred
          // "pass" from the ABSENCE of an error, so a red suite that reported no
          // error object was recorded green. The exit signal now survives the hop.
          //
          // Origin 2026-10-27 (ads-tracker live, gate denied forever): Claude Code
          // names the finished tool's result `toolUseResult` —
          // `{ stdout, stderr, interrupted, isImage, noOutputExpected }` — and
          // sends NO `tool_response` field at all. Reading only tool_response made
          // this recorder blind on that harness: a green vitest run recorded
          // nothing, the state stayed stale, and every commit/push was refused
          // while the PreToolUse veto kept firing. Read BOTH names, tool_response
          // preferred (Codex canonical shape) so the two cannot drift apart.
          // Droid's Execute tool_response is a STRING, not an object (measured
          // live on the owner machine 2026-12-15, first droid dogfood): the
          // terminal output verbatim with the exit signal embedded as
          // "[Process exited with code N]". Normalize it into the object shape
          // before the shared read — stdout is the output with the marker
          // stripped, exitCode comes from the marker alone. Absent the marker
          // the shape stays unknown: no exitCode key, no completion attestation,
          // and observeAfter records nothing — F8 doctrine unchanged.
          const droidString = typeof payload.tool_response === 'string' ? payload.tool_response : null;
          const droidExit = droidString !== null ? /\[Process exited with code (\d+)\]/.exec(droidString) : null;
          // Codex carries stdout in the string tool_response with NO exit
          // signal at all (measured live 2026-12-15, codex-cli 0.177.4 — a
          // green run is bare output, a nonzero run can be empty). The same
          // payload names transcript_path + tool_use_id, and the rollout
          // records function_call_output entries keyed by call_id whose
          // output embeds "Process exited with code N" (no brackets). The
          // fallback reads exactly that entry — an absent entry keeps the
          // shape unknown and records nothing, F8 doctrine unchanged.
          let codexExit = null;
          if (droidString !== null && !droidExit && typeof payload.transcript_path === 'string' && typeof payload.tool_use_id === 'string') {
            try { codexExit = codexTranscriptExit(payload.transcript_path, payload.tool_use_id); } catch { /* an unreadable transcript is not evidence */ }
          }
          const droidNormalized = droidString !== null
            ? {
                stdout: droidString.replace(/\[Process exited with code \d+\]/, '').trim(),
                ...(droidExit ? { exitCode: Number(droidExit[1]) } : {}),
                ...(codexExit !== null ? { exitCode: codexExit } : {}),
              }
            : null;
          const resp =
            (payload.tool_response && typeof payload.tool_response === 'object' ? payload.tool_response : null) ??
            (payload.toolUseResult && typeof payload.toolUseResult === 'object' ? payload.toolUseResult : null) ??
            droidNormalized ??
            {};
          const output = {
            metadata: { error: resp.error ?? null, ...(resp.exitCode !== undefined ? { exitCode: resp.exitCode } : {}) },
            ...(typeof resp.stdout === 'string' ? { stdout: resp.stdout } : {}),
            ...(resp.exitCode !== undefined ? { exitCode: resp.exitCode } : {}),
          };
          // Claude Code attestation (2026-12-05, xwf closeout, measured live):
          // the fingerprint keys (interrupted / isImage / noOutputExpected)
          // mark the Claude result shape, and Claude's PostToolUse fires ONLY
          // after a successful tool completion — documented in the official
          // hooks reference, measured on print mode 2.1.334 (a nonzero-exit
          // Bash run produced NO PostToolUse payload at all). The event's own
          // firing is therefore the harness's positive exit-0 signal, attested
          // to passFromOutput as completionSuccess — where it ranks BELOW every
          // explicit exit/failure signal, so red cannot launder through it.
          // interrupted:true is never a completion. Unattested shapes (Codex
          // tool_response without these keys) keep the F8 doctrine unchanged.
          const claudeFingerprint = 'interrupted' in resp || 'isImage' in resp || 'noOutputExpected' in resp;
          if (claudeFingerprint && resp.interrupted !== true) {
            output.metadata.completionSuccess = true;
          }
          observeAfter(cwd, { tool: toolName, args: { command: input.command } }, output);
          // Purity feedback (F20, measured live in the dsh audit 2026-12-15):
          // agents naturally decorate the run (`node y.test.mjs; echo $?`) and
          // the positional doctrine correctly refuses to record — but nothing
          // told the session WHY the gate stayed closed. When a command invokes
          // a runner anywhere yet fails the positional rule, answer with the
          // pure form. Non-test commands stay silent — the advisory never becomes noise.
          try {
            const cmdText = String(input.command ?? '');
            const segments = cmdText.split(/;|&&|\|\||\|/).map((s) => s.trim()).filter(Boolean);
            const invokesRunner = typeof TEST_RUN?.test === 'function' && segments.some((seg) => TEST_RUN.test(seg));
            if (invokesRunner && typeof recordedTestRun === 'function' && !recordedTestRun(cmdText)) {
              emit('PostToolUse', [
                '[trust-no-agent] this test run was NOT recorded as evidence: the shell reports the LAST',
                "command's exit status, and a trailing decoration (`; echo …`, `&& …`) makes it unattributable.",
                'Run the test PURE — the runner invocation as the final segment, nothing after it — and the',
                'recorder will pick it up (e.g. `npm test` alone, or `cd <dir> && npm test`).',
              ].join('\n'));
            }
          } catch { /* advisory never breaks recording */ }
        }
      } catch {
        /* recording never breaks the session — fail-open */
      }
    }
    // Any other event: nothing to say.
  } catch {
    /* fail-open */
  }
  process.exit(0);
}

/** The onboarding consent stamp from the project cwd, or null (no consent). */
function readConsent(cwd) {
  try { return parseStamp(readFileSync(join(cwd, '.trust', 'onboarding.json'), 'utf8')); } catch { return null; }
}


/**
 * The receipt veto for a commit (receipt-enforcement ticket 05): the newest
 * ledger entry must carry a valid receipt and a gateable claim. Non-commit
 * actions return null (the rule governs commits); a missing ledger returns
 * null too (the evidence precondition owns that case).
 */
function receiptVerdict(payload) {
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

// Self-execute only when run directly (the repo-wide guard pattern: every
// other script in scripts/ carries it — importing this module must not run
// the hook, so the doctor can reuse canonicalSessionFloor).
if (process.argv[1] && process.argv[1].endsWith('gate-hook.mjs')) await main();
