#!/usr/bin/env node
/**
 * trust-no-agent doctor — installation self-check for adopters.
 * Pure Node, zero dependencies. Run: node scripts/doctor.mjs
 *   (from inside the project whose installation you want to check; the script
 *   may live in a trust-no-agent clone — canonical skill names are read from
 *   its own ../skills when present, so a clone can doctor any project.)
 * Exit 0 = installation healthy. Exit 1 = an enforcement gap found.
 *
 * Checks an adopter's installation against the documented install contract:
 *  C1. Router present — repo mode requires AGENTS.md + WORKFLOW.md; adopter
 *      mode accepts any router file the project's harness reads (merge path).
 *  C2. Git hooks active: core.hooksPath set to a dir holding pre-commit +
 *      commit-msg (and, in repo mode, every tracked hook present and identical
 *      to its tracked copy).
 *  C3. Every canonical skill exists in at least one harness discovery path:
 *      ./skills (repo / clone-on-demand), project .agents/.opencode/.claude/
 *      skills dirs, or ~/.agents/skills (agentskills.io standard).
 *  C4. Ledger ready: .trust/ either absent-but-creatable on first ship-log
 *      (warn) or present and confirmed gitignored.
 *  C5. Corrective tier enforced: a ledger with entries but no .trust/lessons.md
 *  C7. Ledger audit (M1–M8) — the M8 half is fed the tier text so a repair
 *      entry with no lesson dated with it is a configurable lead, not silence.
 *      warns during a 14-day grace period (measured from the oldest dated
 *      ledger entry, ship-log `## YYYY-MM-DD` headers), then FAILS — after
 *      grace, lesson capture is mandatory, not optional. Test override:
 *      TNA_DOCTOR_GRACE_DAYS. Decision logic lives in corrective-tier.mjs.
 *  C14. Discipline floor resolvable from the project's own router files —
 *      the mechanical form of installation.md §Verify step 5 ("the Iron Laws
 *      must be recitable from the project's own files"). A merged adoption
 *      that dropped a gate section fails here even while every file C1
 *      checks still exists.
 */
import { accessSync, constants, existsSync, readdirSync, statSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { checkStarve, checkStale, DEFAULT_GRACE_DAYS } from './corrective-tier.mjs';
import { scanHookComposition, scanStaleDevinPluginCaches, defaultCompositionInputs, formatCompositionFinding } from './hook-composition.mjs';
import { hookVerdict, repositoryHookCoverageVerdict, pickLedgerPath, blindSpotWarning, gateVerdict, manifestVerdict, overlayVerdict, grandfatherVerdict, payloadDriftVerdict, installedPluginVerdict, shimHookVerdict, collectPayloadPairs, extractHookTargets, hookTargetVerdict, floorVerdict, resolveFloor, ROUTER_CANDIDATES, resolveHooksDir, enforcementBeaconVerdict } from './doctor-checks.mjs';
import { loadPins, matchPin, pinExpired } from './known-failures.mjs';
import { parseStamp } from './onboarding.mjs';
// The hook module is imported LAZILY (see the G hook-load section below): a
// static import here meant the doctor died on the same load throw that made the
// hook silent, i.e. exactly when its report mattered (2026-11-03).
import { createHash } from 'node:crypto';
import { detectHarness, adaptersFor, dshProfileDirs, detectInstalledAdapters, installationReadinessVerdict } from './onboarding.mjs';
import { buildHarnessReadinessMatrix, combinedInstallation, renderHarnessReadinessMatrix, reportAdapterState } from './harness-readiness-matrix.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const REPO_SKILLS = join(ROOT, 'skills');
// Used only when doctor runs outside a trust-no-agent clone (no ../skills to
// read). Kept in sync with the repo layout; a clone run reads the filesystem.
const FALLBACK_SKILLS = [
  'breakpoint', 'make-it-so',
  'expect-fail', 'root-cause', 'roast-my-code', 'receipts', 'no-thanks',
  'pr-flow', 'setup-tna', 'slice-it',
];

const cwd = process.cwd();
const problems = [];
const notes = [];
const knownPinned = [];
// Known-red quarantine: .trust/known-failures.json pins expected failures by
// message substring; a pinned problem reports KNOWN (visible, not red) while
// an expired pin stops shielding and a never-matching pin warns as stale.
const { pins: knownPins, warning: pinsWarning } = loadPins(join(cwd, '.trust', 'known-failures.json'));
const expiredPinWarned = new Set();
const pass = (m) => console.log('PASS  ' + m);
const warn = (m) => { notes.push(m); console.log('WARN  ' + m); };
if (pinsWarning) warn(pinsWarning);
const fail = (m) => {
  const pin = matchPin(m, knownPins);
  if (pin && !pinExpired(pin, new Date())) {
    pin._matched = true;
    knownPinned.push({ problem: m, pin });
    console.log(`KNOWN ${m} — pinned: ${pin.reason ?? 'no reason given'}`);
    return;
  }
  if (pin && !expiredPinWarned.has(pin)) {
    expiredPinWarned.add(pin);
    warn(`pin expired ${pin.expires} — no longer shields "${pin.match}"; re-pin deliberately or fix the gap`);
  }
  problems.push(m); console.log('FAIL  ' + m);
};

// ---- canonical skill names: filesystem truth in repo mode, fallback list otherwise ----
let skillNames = FALLBACK_SKILLS;
if (existsSync(REPO_SKILLS)) {
  const names = [];
  for (const cat of readdirSync(REPO_SKILLS)) {
    const catDir = join(REPO_SKILLS, cat);
    if (!statSync(catDir).isDirectory()) continue;
    for (const skill of readdirSync(catDir)) {
      if (statSync(join(catDir, skill)).isDirectory() && existsSync(join(catDir, skill, 'SKILL.md')))
        names.push(skill);
    }
  }
  if (names.length) skillNames = names.sort();
}

console.log(`trust-no-agent doctor — checking ${cwd}`);
console.log(`expects ${skillNames.length} skills (${skillNames.join(', ')})`);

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
    warn(`devin plugins_cache: stale trust-no-agent versions coexist under ${stale.pluginDir} (newest ${stale.newest.version}). Repair: ${stale.repair}`);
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

// ---- C3. skills in a discovery location ----
// A skill root may use either layout: the repo's categorized
// skills/<cat>/<name>/SKILL.md or an adopter's flattened skills/<name>/SKILL.md
// (README install: cp -r skills/*/*). A candidate dir counts when either shape
// holds the skill.
const candidates = [];
const pushIfExists = (p) => { if (existsSync(p)) candidates.push(p); };
const skillPresent = (dir, name) => {
  if (existsSync(join(dir, name, 'SKILL.md'))) return true; // flattened
  // categorized: any <cat>/<name>/SKILL.md under the root
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry, name, 'SKILL.md');
    if (existsSync(p)) return true;
  }
  return false;
};
pushIfExists(join(cwd, 'skills')); // repo checkout / clone-on-demand layout
pushIfExists(join(cwd, '.agents', 'skills'));
pushIfExists(join(cwd, '.opencode', 'skills'));
pushIfExists(join(cwd, '.claude', 'skills'));
pushIfExists(join(homedir(), '.agents', 'skills')); // agentskills.io shared path
const missing = skillNames.filter((name) => !candidates.some((d) => skillPresent(d, name)));
skillsFound = missing.length === 0;
if (missing.length)
  fail(`skills missing from every discovery location: ${missing.join(', ')}`);
else
  pass(`${skillNames.length} skills found in harness discovery path(s)`);

// ---- C3b. cross-location skill copy skew (F11) ----
// The same skill name is discovered from several roots (project .agents/
// .opencode/.claude, user ~/.agents, ~/.config/opencode). First-wins ordering
// makes a stale copy shadow the current one SILENTLY — measured in opencode
// session logs as duplicate-skill warnings 2026-12-15. Bytes cannot be unified
// away (each harness owns its discovery root), so the honest defense is drift
// detection: byte-compare every copy of every skill across roots and name any
// skew. The nested setup-tna payload mirror is excluded — it is the installer
// payload by design, not a discovery copy.
{
  const skewRoots = [
    join(cwd, '.agents', 'skills'),
    join(cwd, '.opencode', 'skills'),
    join(cwd, '.claude', 'skills'),
    join(homedir(), '.agents', 'skills'),
    join(homedir(), '.config', 'opencode', 'skills'),
  ].filter((d) => existsSync(d));
  const hashFile = (f) => {
    try { return createHash('sha256').update(readFileSync(f)).digest('hex').slice(0, 16); } catch { return null; }
  };
  const skews = [];
  for (const name of skillNames) {
    const copies = new Map(); // hash -> [locations]
    for (const root of skewRoots) {
      for (const variant of [join(root, name, 'SKILL.md'), ...(['engineering', 'discipline', 'meta'].map((cat) => join(root, cat, name, 'SKILL.md')))]) {
        if (!existsSync(variant)) continue;
        if (variant.includes(`setup-tna${join('/', 'skills')}`) || variant.includes('setup-tna/skills') || variant.includes('setup-tna\\skills')) continue;
        const h = hashFile(variant);
        if (!h) continue;
        if (!copies.has(h)) copies.set(h, []);
        copies.get(h).push(variant);
      }
    }
    if (copies.size > 1) {
      const detail = [...copies.entries()].map(([h, locs]) => `${h}:${locs.length}`).join(' vs ');
      skews.push(`${name} (${detail})`);
    }
  }
  if (skews.length) {
    warn(`skill copy skew across discovery roots — first-wins shadowing risk (F11): ${skews.slice(0, 3).join('; ')}${skews.length > 3 ? ` +${skews.length - 3} more` : ''} — re-sync copies from one canonical source`);
  } else if (skewRoots.length > 1) {
    pass('skill copies byte-identical across discovery roots (no first-wins shadowing risk)');
  }
}

// ---- C6. update check (stale skills) ----
// Detection is mechanical; the update itself is a user decision — see
// docs/installation.md "Updating" (model proposes, user approves).
// Installed version: .trust/tna-version, stamped at install/update time.
// Upstream version: highest [x.y.z] heading in this clone's CHANGELOG.md.
{
  const changelog = join(ROOT, 'CHANGELOG.md');
  const upstreamVersion = existsSync(changelog)
    ? (readFileSync(changelog, 'utf8').match(/^## \[(\d+\.\d+\.\d+)\]/m) || [])[1] || ''
    : '';
  const marker = join(cwd, '.trust', 'tna-version');
  const installedVersion = existsSync(marker) ? readFileSync(marker, 'utf8').trim() : '';
  const res = checkStale({ installedVersion, upstreamVersion });
  if (res.level === 'stale') warn(res.message);
  else if (res.level === 'unstamped') warn(res.message);
  else if (res.level === 'current' && installedVersion)
    pass(`skills version current (v${installedVersion})`);
  // 'unknown' (no upstream changelog or nothing installed) degrades silently

  // ---- C9. plugin manifest agrees with the stamp ----
  // Two writers of one fact. The stamp is what an install path wrote; the
  // plugin manifest is what an installed plugin advertises. Until this check
  // existed only the stamp was ever read, so a manifest could sit releases
  // behind while every gate reported healthy (2026-09-27 audit: stamp 0.1.20,
  // installed plugin.json 0.1.16, doctor said "current").
  //
  // Both documented manifest locations are probed, because the plugin and the
  // project are different trees: the project-local `.claude-plugin/` (a repo
  // that IS the plugin) and the harness install root `~/.claude/plugins/
  // <name>/` (what docs/installation.md §[Claude Code] CLI describes). The
  // first wiring of this check read only the project-local path and so reported
  // nothing about the very manifest that was stale — the check was blind for
  // the same reason the defect existed.
  const manifestCandidates = [
    join(cwd, '.claude-plugin', 'plugin.json'),
    join(homedir(), '.claude', 'plugins', 'trust-no-agent', '.claude-plugin', 'plugin.json'),
  ];
  for (const manifestPath of manifestCandidates) {
    if (!existsSync(manifestPath)) continue;
    let manifestVersion = '';
    try {
      manifestVersion = String(JSON.parse(readFileSync(manifestPath, 'utf8')).version || '');
    } catch {
      warn(`${manifestPath} is not readable as JSON — cannot compare its version against the install stamp`);
      continue;
    }
    const mv = manifestVerdict({ stampVersion: installedVersion, manifestVersion, manifestPath });
    if (mv.level === 'warn') warn(mv.message);
  }
}

// ---- C4. ledger ----
// Two legitimate ledger locations: the upstream `.trust/progress.txt` (private,
// gitignored) and the adopter router's `progress.txt` at the project root
// (tracked, project convention). Doctor must read whichever exists — it used to
// assume the former, so on a real adopter ledger the audit never ran at all.
const trust = join(cwd, '.trust');
const { path: ledgerRel, shadowed } = pickLedgerPath({
  hasTrustLedger: existsSync(join(trust, 'progress.txt')),
  hasRootLedger: existsSync(join(cwd, 'progress.txt')),
});
const ledgerPath = ledgerRel ? join(cwd, ledgerRel) : null;
if (shadowed)
  warn(`two ledgers found: auditing "${ledgerRel}" while "${shadowed}" also exists — the audit reads one file, so say which is canonical or the other will shadow it silently`);
if (!existsSync(trust)) {
  warn('.trust/ ledger not created yet — created on first ship-log entry; add .trust/ to .gitignore to keep it private');
} else {
  try {
    const out = execFileSync('git', ['check-ignore', '.trust/progress.txt'], { cwd, encoding: 'utf8' });
    if (out.trim()) pass('.trust/ confirmed gitignored');
    else fail('.trust/ exists but is NOT gitignored — add .trust/ to .gitignore (private ledger)');
  } catch {
    // exit 1 = not ignored; exit 128 = not a git repo — distinguish
    try { execFileSync('git', ['rev-parse', '--git-dir'], { cwd, encoding: 'utf8' }); fail('.trust/ exists but is NOT gitignored — add .trust/ to .gitignore (private ledger)'); }
    catch { warn('not inside a git repo — cannot verify .trust/ is gitignored'); }
  }
}

// ---- C4b. enforcement-liveness beacon (F26 detector) ----
// gate-hook writes .trust/tna-enforcement-alive.json at every SessionStart
// since 1.1.4. A project whose ledger exists with no beacon either ran before
// the detector or ran with enforcement silently inert — the non-reproducing
// droid cold-start anomaly given a recurrence surface. WARN only: the beacon
// is observability, never installation proof.
{
  const beaconPath = join(trust, 'tna-enforcement-alive.json');
  let beaconTs = null;
  try { beaconTs = JSON.parse(readFileSync(beaconPath, 'utf8'))?.ts ?? null; } catch { beaconTs = null; }
  const verdict = enforcementBeaconVerdict({ beaconExists: existsSync(beaconPath), beaconTs, ledgerExists: Boolean(ledgerPath) });
  if (verdict?.level === 'warn') warn(verdict.message);
  else if (verdict?.level === 'pass') pass(verdict.message);
}

// ---- C5. corrective tier enforced (grace, then hard) ----
// lessons.md is the corrective memory tier; its writers are the make-it-so
// repair loop and the receipts lesson capture (see eval.mjs check 18). A
// ledger that grows while lessons.md never appears means lessons are being
// skipped. checkStarve (corrective-tier.mjs) turns that drift into a signal:
// WARN during the grace period, FAIL once grace is exhausted — after grace,
// lesson capture is mandatory, not optional.
if (ledgerPath) {
  const lessonsPath = join(trust, 'lessons.md');
  let ledgerText = '';
  try { ledgerText = readFileSync(ledgerPath, 'utf8'); } catch { ledgerText = 'unreadable'; }
  const graceDays = Number(process.env.TNA_DOCTOR_GRACE_DAYS ?? '') || DEFAULT_GRACE_DAYS;
  const res = checkStarve({
    ledgerText,
    lessonsExists: existsSync(lessonsPath),
    today: new Date(),
    graceDays,
  });
  if (res.level === 'fail') fail(res.message);
  else if (res.level === 'warn') warn(res.message);
  else pass('corrective tier healthy (lessons.md exists)');

  // ---- C7. ledger audit (Loaded:-gap / visual-gate / context-gap) ----
  // The audit is WARN, not FAIL: the ledger is private working memory and its
  // format is agent-written, so findings are leads for the next session to fix
  // (add the missing line or load the skill), not installation defects. The
  // verdict is three-valued (ledgerVerdict): "clean" and "unprovable" must not
  // print the same line — a blind audit reported as clean is the false green
  // this framework exists to prevent. Decision logic lives in ledger-audit.mjs,
  // tested by ledger-audit.test.mjs + doctor.test.mjs.
  try {
    const { auditLedger, ledgerVerdict, formatFindingGroup, formatFindingGroupNextDay } = await import('./ledger-audit.mjs');
    const { rollupLedgerFindings, gateFindingVerdict } = await import('./doctor-checks.mjs');
    // M8 needs the corrective tier's text (the L7 seam: omitted means M8 stays
    // silent). Read next to the ledger, degrade to null when the file is absent
    // — checkStarve above already reports a missing tier, so M8 must not turn
    // the same absence into a per-entry finding (one defect, one signal).
    let lessonsText = null;
    try { lessonsText = readFileSync(lessonsPath, 'utf8'); } catch { lessonsText = null; }
    const { findings, gaps, stats } = auditLedger({ ledgerText, today: new Date(), lessonsText, root: cwd });
    const verdict = ledgerVerdict({ findings, gaps });
    if (verdict.level === 'clean') pass(`${verdict.message} — ${ledgerRel}`);
    // Findings present: the rollup line REPLACES the verdict wall (A+C, Master
    // 2026-10-14) — dev mode collapses to one badge line; adopters get the
    // rollup + the per-kind detail under the threshold.
    else if (repoMode)
      warn(`dev-mode ledger — ${rollupLedgerFindings({ findings, total: findings.length })} — detail: node scripts/ledger-audit.mjs`);
    else
      warn(rollupLedgerFindings({ findings, total: findings.length }) + ` — ${ledgerRel}`);
    // One line per KIND, not per finding: the first live adopter run printed 18
    // warning lines and buried the two real signals in the wall. A check that
    // fires on everything is a check nobody reads — so each kind gets a count,
    // its entry dates, and the producer's own summary line (formatFindingGroup
    // lives with the messages it formats, not here).
    const byKind = new Map();
    for (const f of findings) {
      if (!byKind.has(f.kind)) byKind.set(f.kind, []);
      byKind.get(f.kind).push(f);
    }
    // C8b — the gate's findings are annotated, never filtered (2026-09-29: the
    // first design suppressed them as duplicates; measurement showed 22 of 33
    // are entries the literal audit cannot see, so suppression would have thrown
    // away real signal). Every gate finding is reported; the count that overlaps
    // the literal audit is a number in the message.
    // Kinds that arrive in BULK get the per-day rollup; the rest keep the flat
    // listing (a handful of findings reads better as dates than as counts). A
    // threshold rather than a per-kind special case: measured 2026-09-29, the
    // adopter ledger's next-gap ran to 44 findings and read as a wall, while a
    // three-finding kind stays legible as-is — a number the reader cannot scan
    // is the defect, whatever kind produced it.
    // (A+C, Master 2026-10-14) The rollup line above replaces the wall when
    // findings are bulk; per-kind lines survive only in ADOPTER mode under the
    // threshold so a small real signal still shows its dates. Dev mode prints
    // the rollup only — the framework's own ledger is never an adopter's lead.
    const BULK_THRESHOLD = 8;
    if (!repoMode && findings.length > BULK_THRESHOLD) {
      for (const [kind, list] of byKind) {
        if (kind === 'gated-loaded-gap') continue; // annotated below
        warn(formatFindingGroupNextDay(kind, list));
      }
    }
    const gateList = byKind.get('gated-loaded-gap') || [];
    if (gateList.length && !repoMode && findings.length <= BULK_THRESHOLD) {
      warn(formatFindingGroup('gated-loaded-gap', gateList));
      warn(gateFindingVerdict({ gateFindings: gateList.length, literalFindings: (byKind.get('loaded-gap') || []).length }).message);
    }

    // ---- C10. gate meter (WARN-only, hardening-general 06/AC8) ----
    // "Kuat" is measured, not asserted: veto fires from the project's
    // veto-fire log, fake-compliance detections from this audit's own
    // findings, TRIGGER scores from the evals evidence log. Every source is
    // optional — an absent source reads as "no data yet" inside the message,
    // and the verdict is warn-level by Master decision (a missing meter is a
    // gap in knowledge, never an install defect), so this block cannot fail
    // the install it reports on.
    try {
      const { parseVetoLog, parseTriggerTable, meterVerdict } = await import('./gate-meter.mjs');
      let vetoFires = 0;
      try {
        vetoFires = parseVetoLog(readFileSync(join(cwd, '.trust', 'tna-gate-log.jsonl'), 'utf8')).fires;
      } catch { /* no log yet = no data yet */ }
      let triggerRows = [];
      try {
        const battery = join(ROOT, 'evals', 'scenarios.md');
        if (existsSync(battery)) triggerRows = parseTriggerTable(readFileSync(battery, 'utf8'));
      } catch { /* unreadable table = no data yet */ }
      const fakeDetects = findings.filter((f) => f.kind === 'fake-compliance').length;
      warn(meterVerdict({ vetoFires, fakeDetects, triggerRows }).message);
    } catch (e) {
      warn(`gate meter could not run — ${e && e.message ? e.message : 'unknown error'}`);
    }

  } catch (e) {
    // Name the real failure: this block now covers grouping and the M4 call, so
    // blaming an unreadable module for any crash here is the confident-false-
    // signal class the audit exists to kill (roast finding 2026-09-19).
    warn(`ledger audit could not run — ${e && e.message ? e.message : 'unknown error'}`);
  }

  // M4 — the anti-blind-spot stat, finally consumed (it was computed and read
  // by nobody; a component with no consumer fails silently, per AGENTS.md §5).
  try {
    const { blindSpotWarning } = await import('./doctor-checks.mjs');
    const { auditLedger } = await import('./ledger-audit.mjs');
    const { stats } = auditLedger({ ledgerText, today: new Date() });
    for (const msg of blindSpotWarning(stats)) warn(msg);
  } catch { /* the audit's own error above already reported; do not double-warn */ }
}

// ---- O. Overlay registry (decision composition 04; spec AC9/AC10/AC16) ----
// Trust COMPUTED at read time: every doctor run re-scans the registry — a
// mutated file changes the verdict with no cache in between (the
// computed-verdict culture, never a cached table claim). Deliberately OUTSIDE
// the ledgerPath block: the overlay tier is independent of the ledger, and
// the first version nested it inside — a checkout with no ledger saw no
// overlay verdict at all (the live P-tests caught it). The scan and the
// budget-omission count run through the SAME seam the session hook uses
// (scanSessionOverlays), so the number the doctor prints is the number the
// session would omit. Defects fail by name.
{
  let scanSessionOverlays = null;
  try { ({ scanSessionOverlays } = await import('./gate-floor.mjs')); } catch { /* reported by the G section below */ }
  const r = scanSessionOverlays ? scanSessionOverlays(cwd) : null;
  if (!r) {
    pass('overlay tier not present (optional — .trust/skills-overlay/)');
  } else {
    const ov = overlayVerdict({ errors: r.errors, entryCount: r.entries.length, omittedCount: r.omitted.length, tierPresent: existsSync(join(cwd, '.trust', 'skills-overlay')) });
    for (const l of ov.lines) { if (ov.level === 'fail') fail(l); else if (ov.level === 'warn') warn(l); else pass(l); }
  }
}

let gateHookAdapterSelfTest = 'not run';
// ---- G. The gate hook loads, proven OUT OF PROCESS (2026-11-03) ----
// The hook fails open by design, so a hook that cannot even LOAD is invisible:
// Node exits 1 before main() runs, and `--self-check` lives inside the same
// module. A doctor that imports the hook cannot see it either — it dies on the
// same throw (that is exactly what happened before this section existed). So
// the proof spawns the hook in a SEPARATE process and reads the answer:
//   - exit 0                            → loaded (the --self-check path ran)
//   - exit 0 + a `systemMessage` warning → the hook itself reported a load
//                                          failure and stayed fail-open
//   - any non-zero exit                  → a real installation defect, named
// A hook tree that is absent is not a defect here (adopter mode installs no
// hooks); the C2 section already reports whether any gate is wired at all.
{
  const hookCandidates = [join(ROOT, 'scripts', 'gate-hook.mjs'), join(cwd, 'scripts', 'gate-hook.mjs')];
  const hookPath = hookCandidates.find((p) => existsSync(p));
  if (!hookPath) {
    pass('gate hook not present in this install (nothing to load — see the C2 verdict)');
  } else {
    let probe = null;
    try {
      probe = spawnSync(process.execPath, [hookPath, '--self-check'], { cwd, encoding: 'utf8', timeout: 60000 });
    } catch { probe = null; }
    const out = `${probe?.stdout ?? ''}${probe?.stderr ?? ''}`;
    if (!probe || probe.status === null) {
      gateHookAdapterSelfTest = 'unproven — probe did not complete';
      warn(`gate hook could not be probed (${probe?.error?.code ?? 'no result'}) — reachability unproven`);
    } else if (probe.status !== 0) {
      gateHookAdapterSelfTest = `failed (exit ${probe.status})`;
      const why = (out.split('\n').find((l) => /Error|error/.test(l)) ?? out.split('\n')[0] ?? '').trim();
      fail(`gate hook FAILS TO LOAD (exit ${probe.status}) — the floor and the veto are inactive this session :: ${why}`);
    } else if (/could not load its modules/i.test(out)) {
      gateHookAdapterSelfTest = 'failed — module load failure reported by the hook';
      fail(`gate hook reports a module load failure — the floor and the veto are INACTIVE :: ${out.split('\n')[0].trim()}`);
    } else if (/router: NOT FOUND/i.test(out) || /classifier: NOT FOUND/i.test(out)) {
      gateHookAdapterSelfTest = 'incomplete — hook loaded but resolved no router/classifier';
      warn(`gate hook loads but resolves nothing: ${out.split('\n').filter((l) => /NOT FOUND/.test(l)).join(' | ')}`);
    } else {
      gateHookAdapterSelfTest = 'passed — gate-hook --self-check in a subprocess';
      pass(`gate hook loads and resolves its inputs (exit 0, --self-check)`);
    }
  }
}

// ---- ON. Onboarding consent (onboarding spec; AC12/AC13) ----
// The stamp is read fresh every run (computed at read time). A working
// install with no stamp is GRANDFATHERED — warn naming the CLI, never
// fail, so the update never reddens a machine that already works. A stamp
// that declines a component is recorded by name, loudly: a lighter install
// is a visible decision, never a silent one.
{
  let stamp = null;
  try { stamp = parseStamp(readFileSync(join(cwd, '.trust', 'onboarding.json'), 'utf8')); } catch { /* no stamp */ }
  if (!stamp) {
    const gv = grandfatherVerdict({ hooksWired, skillsFound });
    if (gv.level === 'warn') warn(gv.message);
    else pass(gv.message);
  } else {
    const declined = ['floor', 'hooks', 'overlays', 'evidenceGate'].filter((c) => stamp.components[c] === false);
    if (declined.length)
      warn(`onboarding consent: declined at onboarding (mechanically OFF): ${declined.join(', ')} — a lighter install is a visible decision`);
    else
      pass('onboarding consent: all components consented');
  }
}

// ---- C14. Discipline floor resolvable from the project's own router ----
// A merged adoption keeps the project's router as the only router and
// cherry-picks the framework's gates into it — a merge that drops the
// MANDATORY section or the Iron Laws leaves every FILE C1 checks present
// while the floor injection emits a NOT FOUND half (reinject.mjs exits 1).
// That is a silent hole no file-presence check sees: the install reports
// healthy on a floor that cannot be read back. This check resolves the floor
// from the router text itself — the same extraction the session injection
// uses — and weighs the verdict against the onboarding stamp's floor
// consent. resolveFloor imports reinject.mjs DYNAMICALLY, so a payload
// missing that file degrades this block to a named warn instead of killing
// the report (the K12 lesson: the checker must outlive the defect).
{
  const scanned = ROUTER_CANDIDATES.filter((f) => existsSync(join(cwd, f)));
  const routerText = scanned
    .map((f) => { try { return readFileSync(join(cwd, f), 'utf8'); } catch { return ''; } })
    .join('\n\n');
  let floorConsented = null;
  try {
    const s = parseStamp(readFileSync(join(cwd, '.trust', 'onboarding.json'), 'utf8'));
    floorConsented = s ? s.components.floor : null;
  } catch { /* unreadable stamp = unknown consent */ }
  try {
    const { lawsFound, mandatoryFound } = await resolveFloor(routerText);
    const res = floorVerdict({ mode: repoMode ? 'repo' : 'adopter', floorConsented, filesScanned: scanned, lawsFound, mandatoryFound });
    if (res.level === 'fail') fail(res.message);
    else if (res.level === 'warn') warn(res.message);
    else pass(res.message);
  } catch (e) {
    warn(`floor resolution could not run — ${e && e.message ? e.message : 'unknown error'}`);
  }
}

// ---- RS. Receipt staleness + grandfather (receipt-enforcement 06) ----
// The doctor surfaces the claims awaiting re-verification and the
// grandfathered pre-feature count as warns at session start (trust decays
// with time; the audit carries the hard rule).
{
  try {
    const ledgerText = readFileSync(join(cwd, '.trust', 'progress.txt'), 'utf8');
    const { auditLedgerReceipts } = await import('./receipt-enforcement.mjs');
    const rr = auditLedgerReceipts({ ledgerText, today: new Date(), root: cwd });
    for (const w of rr.warns) warn(w);
    if (rr.stale.length)
      warn(`receipt staleness: ${rr.stale.length} ledger claim(s) older than the window await re-verification (re-run their cited gates before gating)`);
  } catch { /* no ledger — nothing to surface */ }
}

// ---- AD. Per-harness adapter state (C10, 2026-10-25) ----
// Capture the project harness before the adapter scan: dshProfileDirs' legacy
// fallback can create a project .dsh probe dir, and letting that side effect
// reclassify a devin project would make readiness inspect the wrong harness.
const readinessHarness = detectHarness(cwd);
const installedAdapterScan = detectInstalledAdapters(cwd);
reportAdapterState({ cwd, groups: installedAdapterScan.groups, pass, warn });

// ---- LR. Layered readiness verdict (first-install trust-layer AC11) ----
// Doctor's subprocess probe is adapter evidence only. Since doctor is not the
// live host consuming the hook, live host proof is explicitly open unless a
// future harness-owned proof surface can attest it. A missing, drifted,
// declined, unsupported, or uninspectable layer therefore caps the final
// verdict instead of being folded into "installation healthy".
let readinessRows = [];
let readinessMatrix = [];
let liveHostProof = { state: 'unattested', reason: 'no live harness-session proof is recorded' };
{
  let components = null;
  let onboardingStamp = null;
  try {
    onboardingStamp = parseStamp(readFileSync(join(cwd, '.trust', 'onboarding.json'), 'utf8'));
    components = onboardingStamp?.components ?? null;
  } catch { /* no stamp */ }
  readinessMatrix = buildHarnessReadinessMatrix({
    cwd,
    readinessHarness,
    groups: installedAdapterScan.groups,
    components,
    routerVersion: onboardingStamp?.routerVersion ?? '',
  });
  const primaryEntry = readinessMatrix.find((entry) => entry.harness === readinessHarness) ?? readinessMatrix[0] ?? null;
  const reportingEntry = primaryEntry && !primaryEntry.dormant
    ? primaryEntry
    : readinessMatrix.find((entry) => !entry.dormant) ?? primaryEntry;
  readinessRows = reportingEntry?.rows ?? [];
  liveHostProof = reportingEntry?.proof ?? liveHostProof;
  for (const line of renderHarnessReadinessMatrix(readinessMatrix, { readinessHarness, adapterSelfTest: gateHookAdapterSelfTest })) console.log(line);
}

// ---- PL. Installed skill payload freshness (C11, omp fix-list #3) ----
// The payload under ~/.agents/skills/setup-tna (and each harness's skills dir) is
// what a FRESH install copies from. Doctor used to PASS on the live adapters
// while that payload shipped a pre-2026-10-25 veto with no recorder — a wall for
// anyone who followed the skill's own instruction.
{
  const payloadPairs = [];
  const home = homedir();
  const shippedRoot = join(ROOT, 'skills', 'meta', 'setup-tna');
  const installedRoots = [
    join(home, '.agents', 'skills', 'setup-tna'),
    join(home, '.omp', 'agent', 'skills', 'setup-tna'),
    join(home, '.pi', 'agent', 'skills', 'setup-tna'),
    join(home, '.claude', 'skills', 'setup-tna'),
    join(home, '.dsh', 'skills', 'setup-tna'),
  ];
  const sha = (p) => {
    try { return createHash('sha256').update(readFileSync(p)).digest('hex'); } catch { return ''; }
  };
  // Whole-tree byte currency (ticket 9, G3): the fixed four-file rel list
  // never looked at skill prose, so a payload could sit a release behind on
  // the version label's green face (measured 2026-12-08: root-cause 6463B
  // installed vs 6619B canonical, doctor said current). Currency is a byte
  // property — walk the shipped tree and grade every file present in both.
  for (const root of installedRoots) {
    if (!existsSync(root)) continue;
    payloadPairs.push(...collectPayloadPairs({ shippedRoot, installedRoot: root }));
  }
  const pv = payloadDriftVerdict({ pairs: payloadPairs });
  if (pv.level === 'warn') warn(pv.message);
  else pass(pv.message);
}

// ---- CC. The REAL Claude Code plugin install (C12, audit #9) ----
// C9 looks for a path Claude Code never creates. The source of truth is
// `~/.claude/plugins/installed_plugins.json`; without reading it a 0.1.50 install
// sat beside a 0.1.52 repo while doctor said "version current", and the stale
// classifier allowed `git -C . commit`.
{
  const home = homedir();
  const registry = join(home, '.claude', 'plugins', 'installed_plugins.json');
  const installed = [];
  try {
    const parsed = JSON.parse(readFileSync(registry, 'utf8'));
    for (const [key, entries] of Object.entries(parsed?.plugins ?? {})) {
      if (!key.startsWith('trust-no-agent@')) continue;
      for (const e of Array.isArray(entries) ? entries : []) {
        installed.push({ name: key.split('@')[0], version: String(e?.version ?? ''), installPath: String(e?.installPath ?? '') });
      }
    }
  } catch { /* not installed here */ }
  let repoVersion = '';
  // The plugin manifest lives under plugin/, not at the repo root.
  for (const rel of ['plugin.json', join('plugin', '.claude-plugin', 'plugin.json'), join('plugin', 'plugin.json')]) {
    if (repoVersion) break;
    try { repoVersion = JSON.parse(readFileSync(join(ROOT, rel), 'utf8')).version ?? ''; } catch { /* try next */ }
  }
  const pv = installedPluginVerdict({ repoVersion, installed });
  if (pv.level === 'warn') warn(pv.message);
  else pass(pv.message);
}

// ---- summary ----
console.log('');
for (const p of knownPins) {
  if (!p._matched) warn(`stale pin — "${p.match ?? p}" matches no current failure; remove or re-aim it (a stale pin is the same lie as a stale ceiling)`);
}
const knownNote = knownPinned.length ? `, ${knownPinned.length} known/pinned` : '';
if (problems.length) {
  console.error(`FAIL: ${problems.length} installation gap(s), ${notes.length} warning(s)${knownNote}.`);
  process.exit(1);
}
// Doctor is an inspector, never the host consuming the hook. Installation
// readiness is therefore reported separately from live-host proof: a correct
// install can reach full installation readiness while the live dimension stays
// unattested or operator-attested rather than pretending to be independently
// proven here.
const activeReadinessEntries = readinessMatrix.filter((entry) => !entry.dormant);
const installation = activeReadinessEntries.length ? combinedInstallation(activeReadinessEntries) : installationReadinessVerdict(readinessRows);
if (installation.state === 'full') {
  console.log(`OK: installation readiness full; live host proof ${liveHostProof.state} (${notes.length} warning(s)).`);
} else if (installation.state === 'partial') {
  console.log(`PARTIAL: installation readiness — ${installation.blockers.join(', ')}; live host proof ${liveHostProof.state} (${notes.length} warning(s)).`);
} else {
  console.log(`${installation.state.toUpperCase()}: installation readiness ${installation.summary}; live host proof ${liveHostProof.state} (${notes.length} warning(s)).`);
}
process.exit(0);
