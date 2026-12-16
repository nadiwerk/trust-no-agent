/**
 * doctor-structure-checks.mjs — the router/hooks/gate structural-check lane.
 *
 * Extracted from doctor.mjs in the lane-splitting refactor (whale paydown,
 * same F29 pattern as gate-hook.mjs -> gate-floor/gate-prompt/gate-fastpath/
 * gate-veto): C1 router presence, C2 hook wiring and shim grading, C13 hook
 * target liveness, C15 duplicate-hook composition, and C8 mandatory-gate
 * self-test orchestration. Every logic line below is verbatim from the
 * pre-split doctor.mjs; the exported run seam is the only mechanical
 * addition. No behavior change is intended or permitted here.
 */
import { accessSync, constants, existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { scanHookComposition, scanStaleDevinPluginCaches, defaultCompositionInputs, formatCompositionFinding } from './hook-composition.mjs';
import { hookVerdict, repositoryHookCoverageVerdict, gateVerdict, shimHookVerdict, extractHookTargets, hookTargetVerdict, ROUTER_CANDIDATES, resolveHooksDir } from './doctor-checks.mjs';
import { parseStamp } from './onboarding.mjs';

/**
 * Where a dispatcher shim delegates: the hooksPath the REPO/user configured
 * (which the shim reads back out of git config), falling back to the git
 * common hooks dir. Mirrors the shim's own resolution in commit_credit.rs.
 * Returns null when resolution fails (the verdict then grades target-missing).
 */
function hooksTargetDirForShim(cwd, shimDir) {
  // Read the config FILE, not `git config --get`: zeron injects its own
  // shim path through GIT_CONFIG_KEY_n environment variables, and an
  // env-sensitive read resolves the hooksPath back to the shim dir itself
  // — the exact misresolution the shim's --file read exists to avoid
  // (measured live 2026-05-15: repo config said scripts/hooks, env said the
  // shim dir, first wiring fell through to an empty common hooks dir and
  // false-warned target-missing).
  let common = '';
  try {
    common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd, encoding: 'utf8' }).trim();
  } catch { return null; }
  try {
    const configured = execFileSync('git', ['config', '--file', join(common, 'config'), '--get', 'core.hooksPath'], { cwd, encoding: 'utf8' }).trim();
    if (configured) {
      const resolved = resolveHooksDir(cwd, configured);
      if (resolved !== shimDir) return resolved;
    }
  } catch { /* unset in the file */ }
  return join(common, 'hooks');
}

export function runStructureChecks({ cwd, ROOT, pass, warn, fail }) {
// ---- C1. router ----
// Mode signal hoisted above C1 (it used to be declared below, at C2): the
// framework checkout must carry both router files; an adopter's router may
// keep the name its own harness reads — the merge path never renames it.
const repoMode = existsSync(join(cwd, 'skills', 'engineering', 'breakpoint', 'SKILL.md'));
const routersFound = ROUTER_CANDIDATES.filter((f) => existsSync(join(cwd, f)));
if (repoMode) {
  for (const f of ['AGENTS.md', 'WORKFLOW.md']) {
    if (existsSync(join(cwd, f))) pass(`router ${f} present`);
    else fail(`router ${f} missing — the framework checkout carries both`);
  }
} else if (routersFound.length) {
  pass(`router present: ${routersFound.join(', ')}`);
} else {
  fail('no router file at the project root — merge the framework router into the file your harness reads (AGENTS.md, CLAUDE.md, GEMINI.md, or your own)');
}

// ---- C2. git hooks ----
// Mode is derived, not configured: a directory carrying the framework's own
// categorized skill tree IS the framework checkout (repo mode, strict C2); any
// other project adopted the skills and is held to the adopter contract, which
// never FAILs here (see doctor-checks.mjs hookVerdict for why).
//
// Where the SCRIPT lives is not what the DIRECTORY is (origin 2026-11-01): the
// old `|| cwd === ROOT` made every distributed payload — plugin/ in the
// checkout, and the installed plugin cache — claim repo mode, so the strict
// checkout contract (tracked hooks dir, tracked gate self-test) was applied to
// a distribution artifact that legitimately carries neither, and doctor
// reported two FAILs on a correct install. A real checkout already satisfies
// the skill-tree test above, so the clause only ever fired for payloads.
// (repoMode itself is computed above C1 — the router check needs it too.)
// Working-install signals for the onboarding grandfather verdict (08).
let hooksWired = false;
let skillsFound = false;
let hooksPath = '';
try {
  hooksPath = execFileSync('git', ['config', '--get', 'core.hooksPath'], { cwd, encoding: 'utf8' }).trim();
} catch { /* not set */ }
{
  const hp = hooksPath ? resolveHooksDir(cwd, hooksPath) : '';
  const hasPre = hp ? existsSync(join(hp, 'pre-commit')) : false;
  const hasMsg = hp ? existsSync(join(hp, 'commit-msg')) : false;
  // Adopter mode: any hook in .git/hooks counts as a deliberate guard.
  let customHookExists = false;
  try {
    const gitDir = execFileSync('git', ['rev-parse', '--git-dir'], { cwd, encoding: 'utf8' }).trim();
    const hd = join(cwd, gitDir, 'hooks');
    if (existsSync(hd))
      customHookExists = readdirSync(hd).some((f) => !f.endsWith('.sample'));
  } catch { /* not a git repo */ }

  // Repository-hook coverage is a separate fact from harness adapter health.
  // Onboarding v1.1.1+ records it machine-readably; legacy stamps degrade to
  // an explicit unverified state instead of implying coverage.
  let repositoryHookCoverage = null;
  try {
    repositoryHookCoverage = parseStamp(readFileSync(join(cwd, '.trust', 'onboarding.json'), 'utf8'))?.did?.repositoryHooks ?? null;
  } catch { /* no stamp — the helper reports the legacy unverified state */ }

  const hookRunnable = (name) => {
    if (process.platform === 'win32') return true;
    try { accessSync(join(hp, name), constants.X_OK); return true; } catch { return false; }
  };
  const preRunnable = hasPre && hookRunnable('pre-commit');
  const msgRunnable = hasMsg && hookRunnable('commit-msg');
  const res = hookVerdict({ mode: repoMode ? 'repo' : 'adopter', hooksPath, hasPre, hasMsg, preRunnable, msgRunnable, customHookExists });
  hooksWired = res.level === 'pass';
  const explicitCoverageState = ['absent', 'declined', 'unsupported'].includes(repositoryHookCoverage?.state);
  const redundantNoHookWarning = res.level === 'warn'
    && explicitCoverageState
    && res.message.startsWith('no git hook found');
  if (res.level === 'fail') fail(res.message);
  else if (res.level === 'warn' && !redundantNoHookWarning) warn(res.message);
  else if (res.level !== 'warn') pass(res.message);

  // "Some hook exists" is weaker than an active configured repository-hook
  // layer. A custom .git/hooks script must not masquerade as core.hooksPath
  // enforcement; active means a configured hooks dir carrying both hook files.
  const repositoryHooksActive = Boolean(hooksPath && preRunnable && msgRunnable);
  const coverageVerdict = repositoryHookCoverageVerdict({ coverage: repositoryHookCoverage, repositoryHooksActive });
  if (coverageVerdict.level === 'warn') warn(coverageVerdict.message);
  else pass(coverageVerdict.message);

  // Repo mode: compare against the tracked copies so a stale hook is caught.
  if (repoMode && hooksPath && hasPre) {
    const tracked = join(ROOT, 'scripts', 'hooks');
    let trackedHooks = [];
    try { trackedHooks = readdirSync(tracked).filter((f) => !f.endsWith('.sample')); } catch { /* none */ }
    for (const h of trackedHooks) {
      if (!existsSync(join(hp, h))) {
        warn(`${h} is tracked in scripts/hooks/ but missing from the active hooks dir — refresh it`);
        continue;
      }
      const a = readFileSync(join(hp, h), 'utf8');
      const b = readFileSync(join(tracked, h), 'utf8');
      // Shim-aware grading (ticket 9, G2): zeron dispatcher shims are never
      // byte-copies by design — they delegate to the repo-configured hooks
      // dir (or the git common hooks dir) and add co-author credit. Grading
      // their bytes against the tracked copy false-positive-warned on every
      // zeron machine, and the suggested repair would have broken delegation.
      let targetText = null;
      let targetExists = false;
      const targetDir = hooksTargetDirForShim(cwd, hp);
      if (targetDir && existsSync(join(targetDir, h))) {
        targetExists = true;
        try { targetText = readFileSync(join(targetDir, h), 'utf8'); } catch { /* unreadable */ }
      }
      const v = shimHookVerdict({ installedText: a, trackedText: b, targetText, targetExists });
      if (v && v.level === 'warn') {
        // Non-shim drift keeps the legacy repair hint; shim verdicts carry
        // their own repair because 'refresh it' against the shim itself
        // would overwrite the dispatcher and break delegation (the G2 bug).
        const shim = v.message.startsWith('is a dispatcher shim');
        warn(`${h} ${v.message}${shim ? '' : ' — refresh it'}`);
      }
      else if (v && v.level === 'pass') pass(`${h} ${v.message}`);
    }
  }
}

// ---- C13. hook-target liveness — a hook naming a file that does not exist ----
// is a dead gate with a green face. Measured adopter incident (2026-11-16):
// settings.local.json invoked a delegation-brief script for days while the
// script lived only on another branch — every delegation ungated, every
// call silent. C2 checks hooks are WIRED; this check proves the files they
// name exist. Applies in both modes whenever a hook config is present; a
// `[ ! -f ]`-guarded target is optional by the config's own declaration.
{
  const HOOK_CONFIGS = [
    join('.claude', 'settings.json'),
    join('.claude', 'settings.local.json'),
    join('.devin', 'hooks.v1.json'),
    join('.devin', 'hooks.json'),
    join('.codex', 'hooks.json'),
    join('.opencode', 'hooks.json'),
    join('.opencode', 'opencode.json'),
    'hooks.json',
  ];
  const found = [];
  const targets = [];
  for (const rel of HOOK_CONFIGS) {
    const p = join(cwd, rel);
    if (!existsSync(p)) continue;
    let parsed;
    try { parsed = JSON.parse(readFileSync(p, 'utf8')); }
    catch { warn(`hook config ${rel} is not readable JSON — its targets cannot be liveness-checked`); continue; }
    found.push(rel);
    for (const t of extractHookTargets(parsed)) targets.push(t);
  }
  const missing = targets.filter((t) => !t.optional && !existsSync(join(cwd, t.target))).map((t) => t.target);
  const res = hookTargetVerdict({ missing, checked: targets.filter((t) => !t.optional).length, files: found });
  if (res.level === 'fail') fail(res.message);
  else pass(res.message);
}

// ---- C15. duplicate-hook composition (v1.1.2 T05) — one-shot approvals make
// overlapping approval-consuming hooks a broken-approval machine: the first
// hook consumes, the second denies. Detection + classification + the exact
// safe repair; the operator owns the edit, nothing is ever silently disabled.
{
  const inputs = defaultCompositionInputs({ cwd });
  const findings = scanHookComposition(inputs);
  const consuming = findings.filter((f) => f.consuming);
  const intentional = findings.filter((f) => f.classification === 'intentional-composition');
  for (const f of consuming) warn(formatCompositionFinding(f));
  for (const f of intentional) pass(formatCompositionFinding(f));
  if (findings.length === 0) pass('hook composition: single approval-consuming owner per event');
  else if (consuming.length === 0) pass(`hook composition: no approval-consuming overlap (${intentional.length} intentional composition(s))`);

  for (const stale of scanStaleDevinPluginCaches()) {
    warn(`devin plugins_cache: multiple trust-no-agent plugin caches coexist under ${stale.pluginDir} (newest ${stale.newest.version}). Repair: ${stale.repair}`);
  }
}

// ---- C8. mandatory-gate: the mechanical boundary of MANDATORY routing ----
// Decision logic in doctor-checks.mjs (gateVerdict) — strict in repo mode,
// warn in adopter mode (the gate is not part of the documented adopter
// install). Self-test evidence: the gate's own test file must pass, so the
// check RUNS it rather than trusting file presence alone. By design this
// executes code from the audited tree (the test file is the evidence — roast
// finding 2026-09-20, security axis): only point doctor at checkouts you
// already trust enough to run its scripts. A missing test file is reported as
// its own fact (`gateTestExists`), distinct from a failing one — the payload
// never ships `.test.mjs`, so conflating the two accused a green classifier of
// drift in every payload-based install (origin 2026-11-01).
{
  const gateScript = join(cwd, 'scripts', 'mandatory-gate.mjs');
  const gateTest = join(cwd, 'scripts', 'mandatory-gate.test.mjs');
  const gateExists = existsSync(gateScript);
  const gateTestExists = existsSync(gateTest);
  let gateSelfTestPasses = false;
  if (gateExists && gateTestExists) {
    try {
      execFileSync(process.execPath, [gateTest], { cwd, stdio: 'pipe' });
      gateSelfTestPasses = true;
    } catch { /* non-zero exit or spawn failure = self-test failed */ }
  }
  const res = gateVerdict({ gateExists, gateTestExists, gateSelfTestPasses, mode: repoMode ? 'repo' : 'adopter' });
  if (res.level === 'fail') fail(res.message);
  else if (res.level === 'warn') warn(res.message);
  else pass(res.message);
}

  return { repoMode, hooksWired };
}
