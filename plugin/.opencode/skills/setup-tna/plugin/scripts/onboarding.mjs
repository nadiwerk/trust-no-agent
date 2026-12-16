#!/usr/bin/env node
/**
 * Onboarding — the first-run front door (onboarding spec; tickets 01/02
 * here, CLI flow in 03). Zero dependencies.
 *
 * Two pure seams plus the discovery scan:
 *   scanSkillDirs(roots)     — explicit roots -> discovered skills
 *   suggestTriggers(text)    — a skill's own title -> keyword candidates
 *   planOnboarding({...})    — discovered + canonical + existing ->
 *                              proposals / skipped / noted
 *   serializeStamp / parseStamp — the .trust/onboarding.json consent record
 *
 * The consent stamp is PRIVATE (.trust/, gitignored, per-machine): consent
 * is personal, the router stays tracked (per-repo). A missing or malformed
 * stamp parses as NO consent (null) — never partial consent; the doctor's
 * grandfather verdict handles the pre-stamp world.
 */
import { accessSync, constants, readdirSync, existsSync, readFileSync, mkdirSync, writeFileSync, rmSync, rmdirSync, cpSync } from 'node:fs';
import { join, dirname, basename, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { createInterface } from 'node:readline';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { COMPONENTS, serializeStamp, parseStamp } from './onboarding-stamp.mjs';
import { writeLiveHostProof, readLiveHostProof, formatLiveHostProof, terminalSafeText, proofRunbook, formatProofRunbook } from './live-host-proof.mjs';
import { pluginHarnessLayerState, canonicalPluginRoot, claudeInstallPath, codexPluginCandidates, droidInstallEntries, droidInstallPath } from './plugin-readiness.mjs';
import { writeCodexHookTrust, codexPluginIdFromCachePath } from './codex-readiness.mjs';
import { writeVerificationRecord, comparePayloadToCanonical } from './byte-verification.mjs';
import { openCodeVetoInstallPlan } from './opencode-wiring.mjs';
import { normalizePathKey, ownershipRegistryPath, readOwnershipRegistry, serializeOwnershipRegistry, runOwnershipCli, dirHash, dirResourceKey, fileResourceKey } from './ownership-registry.mjs';
import * as m from './upgrade-migration.mjs';
export { serializeStamp, parseStamp };

const STOPWORDS = new Set(['skill', 'the', 'and', 'for', 'with', 'from', 'into', 'that', 'this', 'how', 'what', 'when', 'your', 'you']);

// Harnesses whose install lives at user level (~/.tna runtime + home config
// files), versus harnesses whose payload is copied into the project tree.
// One set — a new user-level harness joins here, not in six places (roast r2
// standards #4).
const USER_LEVEL_HARNESSES = new Set(['devin', 'antigravity', 'gemini']);
// Harnesses whose skills install copies into the project's .agents/skills.
const PROJECT_SKILL_HARNESSES = new Set(['pi', 'omp', 'opencode', ...USER_LEVEL_HARNESSES]);

/**
 * Discover skills under explicit roots: each directory holding a SKILL.md
 * becomes { name, dir, text }. First root wins on name collision.
 */
export function scanSkillDirs(roots) {
  const found = [];
  const seen = new Set();
  for (const root of roots || []) {
    if (!root || !existsSync(root)) continue;
    for (const d of readdirSync(root, { withFileTypes: true })) {
      if (!d.isDirectory() || seen.has(d.name)) continue;
      const skillFile = join(root, d.name, 'SKILL.md');
      if (!existsSync(skillFile)) continue;
      seen.add(d.name);
      found.push({ name: d.name, dir: join(root, d.name), text: readFileSync(skillFile, 'utf8') });
    }
  }
  return found;
}

/** Normalize a directory name to an overlay-registry identifier. */
function normalizeName(name) {
  return String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
}

/**
 * Suggest trigger keywords from a skill's own title. A v1 heuristic —
 * title words minus stopwords, up to three. The spec's Open Questions
 * own the quality tuning; nothing lands without confirmation anyway.
 */
export function suggestTriggers(text) {
  const m = /^#\s+(.+)$/m.exec(String(text || ''));
  if (!m) return [];
  const words = m[1].toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !STOPWORDS.has(w));
  return [...new Set(words)].slice(0, 3);
}

/**
 * Compose the onboarding plan from a discovered list. Pure: the scan
 * result, the canonical names, and the existing overlay names are inputs.
 */
// Workflow-known anchors (xwf-05, from docs/adoption-recipes.md): a foreign
// skill whose overlay placement the recipes already reasoned out. The anchor
// is proposed ONLY when the derived catalog carries it — a catalog that
// doesn't means the install's skills predate the anchor, and anchorless
// remains the first-class fallback. Never a guessed anchor.
const KNOWN_ANCHORS = {
  'verification-before-completion': { extends: 'receipts/the-gate-function', role: 'insert-after' },
  'diagnosing-bugs': { extends: 'root-cause/Phase-1', role: 'insert-after' },
  'doubt-driven-development': { extends: 'roast-my-code/process', role: 'insert-before' },
};

export function planOnboarding({ discovered = [], canonicalNames = new Set(), existingOverlays = new Set(), anchorCatalog = null }) {
  const proposals = [];
  const skipped = [];
  const noted = [];
  for (const skill of discovered) {
    const name = normalizeName(skill.name);
    if (!name) { skipped.push({ name: skill.name, why: 'not an identifier' }); continue; }
    if (canonicalNames.has(name)) { skipped.push({ name, why: 'canonical skill — the framework already provides it' }); continue; }
    if (existingOverlays.has(name)) { noted.push({ name, why: 'already registered as an overlay' }); continue; }
    const proposal = { name, dir: skill.dir, triggers: suggestTriggers(skill.text) };
    const known = KNOWN_ANCHORS[name];
    if (known && anchorCatalog && anchorCatalog.has(known.extends)) {
      proposal.extends = known.extends;
      proposal.role = known.role;
    }
    proposals.push(proposal);
  }
  return { proposals, skipped, noted };
}

// The CLI (consent flow, --map-only, --undo) lands with ticket 03.

// ---- CLI: the human front door (ticket 03) ----
// argv guard (the repo pattern): importing this module never runs the flow —
// consent is a human act, never an agent-driven one.

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// ---- Packaged-layout payload resolution (v1.1.2 hardening T02) ----
// The packaged plugin-cache layout is NOT the source-checkout layout: the
// cache root carries flat runtime skills (skills/<skill>/SKILL.md) and no
// top-level veto-hooks — the complete install payload sits nested at
// .agents/skills/setup-tna (and byte-identical mirrors). Measured on the
// v1.1.1 devin plugin cache (ed26de6): the visible root entrypoint hard-failed
// with misleading "missing required source" errors for bytes that were present
// in the nested payload, never named the canonical entrypoint, and doctor run
// from the cache root reported 'source-missing' for correctly installed
// adapters. The resolution rule is shared by every consumer below: a root is
// the payload when it carries the canonical shape itself; otherwise the first
// shape-complete nested mirror is the payload; otherwise the package is
// incomplete and must fail loudly — never silently copy zero skills.
const NESTED_PAYLOAD_CANDIDATES = [
  join('.agents', 'skills', 'setup-tna'),
  join('.claude', 'skills', 'setup-tna'),
  join('.opencode', 'skills', 'setup-tna'),
  join('copilot', '.agents', 'skills', 'setup-tna'),
  join('skills', 'setup-tna'),
];

function payloadShapeComplete(dir) {
  return existsSync(join(dir, 'skills', 'discipline'))
    && existsSync(join(dir, 'veto-hooks'))
    && existsSync(join(dir, 'scripts', 'onboarding.mjs'));
}

/** Flat runtime shape: skills/<skill>/SKILL.md one level deep — the signature
 * of a packaged cache root, never of a correct payload (whose skills live one
 * category deeper). A damaged payload with skills/ partial or absent does NOT
 * carry this shape — it is the preflight's precise per-file failure domain. */
function hasFlatRuntimeSkillsShape(root) {
  try {
    for (const entry of readdirSync(join(root, 'skills'), { withFileTypes: true })) {
      if (entry.isDirectory() && existsSync(join(root, 'skills', entry.name, 'SKILL.md'))) return true;
    }
  } catch { /* no skills dir at all */ }
  return false;
}

/**
 * @returns {{kind: 'self'} | {kind: 'nested', nested: string} | {kind: 'incomplete'} | {kind: 'unresolved'}}
 *   self       — root carries the canonical payload shape (source checkout, or
 *                the nested setup-tna payload itself);
 *   nested     — root is a packaged-layout root and a shape-complete nested
 *                payload exists at the returned absolute path;
 *   incomplete — root carries the flat runtime shape of a packaged cache but
 *                no complete nested payload: the package cannot install
 *                honestly and must say so in layout terms;
 *   unresolved — none of these (typically a damaged payload): existing
 *                preflight failures name the precise missing files.
 */
function resolvePackagedPayload(root) {
  if (payloadShapeComplete(root)) return { kind: 'self' };
  for (const candidate of NESTED_PAYLOAD_CANDIDATES) {
    const nested = join(root, candidate);
    if (payloadShapeComplete(nested)) return { kind: 'nested', nested };
  }
  if (hasFlatRuntimeSkillsShape(root)) return { kind: 'incomplete' };
  return { kind: 'unresolved' };
}

const COMPONENT_LABELS = {
  floor: 'the session floor (Iron Laws + MANDATORY skills quoted into every session)',
  hooks: 'the mechanical hooks (session injection + commit veto before they run)',
  overlays: 'skill mapping (your installed skills proposed as overlays into the workflow)',
  evidenceGate: 'the evidence gate (a commit without fresh test evidence is vetoed)',
};

function canonicalSkillNames() {
  const out = new Set();
  for (const category of ['discipline', 'engineering', 'meta']) {
    try {
      for (const d of readdirSync(join(ROOT, 'skills', category), { withFileTypes: true })) {
        if (d.isDirectory()) out.add(d.name);
      }
    } catch { /* a partial payload still contributes the categories it carries */ }
  }
  return out;
}

/**
 * EVERY harness this tree belongs to, not just the first one found.
 *
 * Origin 2026-10-25 (omp fix-list #10, measured): `detectHarness` returns ONE
 * name and the project order wins absolutely. This repo carries `.opencode/` AND
 * `.pi/`, so it resolved to `opencode`, the stamp recorded `copiedAdapters` for pi
 * only, and the omp adapters on disk came from a `--refresh` sweep with no
 * provenance at all — a single leftover directory made the omp install silently
 * empty. The hooks component must install for every harness present; only the
 * skill destination needs one answer (a tree has one primary runtime).
 *
 * @param {string} cwd
 * @returns {string[]} families present here, primary first
 */
// Project-local markers decide the tree's primary harness. `.devin/` is the
// Devin CLI's project dir; `.agents/hooks.json` and `.gemini/settings.json`
// are FILE markers — a bare `.agents/` is the shared skills dir and belongs
// to nobody, and a bare `.gemini/` can be either gemini or antigravity state.
const PROJECT_MARKERS = [
  ['.opencode', 'opencode'], ['.omp', 'omp'], ['.pi', 'pi'], ['.dsh', 'dsh'], ['.devin', 'devin'],
];
const PROJECT_FILE_MARKERS = [
  ['opencode.json', 'opencode'], ['opencode.jsonc', 'opencode'],
  ['.agents/hooks.json', 'antigravity'], ['.gemini/settings.json', 'gemini'],
];

/** A dsh profile is a directory carrying one of its config files. */
function isDshProfileDir(dir) {
  return existsSync(join(dir, 'cordis.patch.yml'))
    || existsSync(join(dir, 'cordis.yml'))
    || existsSync(join(dir, 'package.json'));
}

/** True when `profilesRoot` holds at least one real dsh profile. */
export function hasDshProfileAt(profilesRoot) {
  if (!existsSync(profilesRoot)) return false;
  try {
    return readdirSync(profilesRoot, { withFileTypes: true }).some((entry) => entry.isDirectory() && isDshProfileDir(join(profilesRoot, entry.name)));
  } catch {
    return false;
  }
}

function hasProjectMarker(cwd, dir, name) {
  if (name !== 'dsh') return existsSync(join(cwd, dir));
  // A bare `.dsh` directory is an intentional project marker (the installer
  // creates the acp fallback). A `.dsh/profiles` tree with no real profile is
  // installer residue, not evidence of a harness.
  if (!existsSync(join(cwd, '.dsh'))) return false;
  const profiles = join(cwd, '.dsh', 'profiles');
  return !existsSync(profiles) || hasDshProfileAt(profiles);
}

/** Every home-level harness present on this machine, in primary-priority order. */
function homeHarnesses() {
  const home = homedir();
  const out = [];
  // DeepSeek Harness keeps its profiles under ~/.dsh; a bare profiles dir with
  // no real profile is residue from an installer fallback, not a harness.
  if (hasDshProfileAt(join(home, '.dsh', 'profiles'))) out.push('dsh');
  if (existsSync(join(home, '.codex', 'config.toml'))) out.push('codex');
  if (process.env.CLAUDE_PLUGIN_ROOT || existsSync(join(home, '.claude'))) out.push('claude');
  if (existsSync(join(home, '.omo'))) out.push('omo');
  // Devin CLI: a hooks-bearing config.json OR the ~/.devin state dir.
  if (devinConfigCandidates().some((p) => existsSync(p)) || existsSync(join(home, '.devin'))) out.push('devin');
  // Antigravity keeps its named hook groups under ~/.gemini/config (the same
  // ~/.gemini root gemini uses — the marker is the config dir, not the root).
  if (existsSync(join(home, '.gemini', 'config')) || existsSync(join(home, '.gemini', 'antigravity'))) out.push('antigravity');
  if (existsSync(join(home, '.gemini', 'settings.json'))) out.push('gemini');
  return out;
}

export function detectHarnessFamilies(cwd) {
  const found = [];
  for (const [dir, name] of PROJECT_MARKERS) {
    if (hasProjectMarker(cwd, dir, name)) found.push(name);
  }
  for (const [file, name] of PROJECT_FILE_MARKERS) {
    if (existsSync(join(cwd, file))) found.push(name);
  }
  // Home signals belong in the family list too — a claude-primary project on a
  // machine that also runs devin/agy/gemini must get every harness's adapters,
  // or the other sessions on this machine stay unenforced (the same class of
  // blind spot the 2026-10-25 families fix closed for omp/pi/dsh).
  for (const name of homeHarnesses()) if (!found.includes(name)) found.push(name);
  const primary = detectHarness(cwd);
  if (primary !== 'unknown' && !found.includes(primary)) found.push(primary);
  // Primary first, then the rest in a stable order.
  return [primary, ...found.filter((f) => f !== primary)].filter((f) => f !== 'unknown');
}

export function detectHarness(cwd) {
  // Project-local signal FIRST: a tree carrying its own harness marker is that
  // harness's tree regardless of the user's home dirs (several harnesses share
  // a machine; the home checks below are the fallback, not the authority).
  for (const [dir, name] of PROJECT_MARKERS) {
    if (hasProjectMarker(cwd, dir, name)) return name;
  }
  for (const [file, name] of PROJECT_FILE_MARKERS) {
    if (existsSync(join(cwd, file))) return name;
  }
  return homeHarnesses()[0] ?? 'unknown';
}

/**
 * The config file each user-level harness reads hook entries from. Devin keeps
 * hooks inside its app config (config.json -> `hooks`); antigravity keeps
 * named hook groups in ~/.gemini/config/hooks.json; gemini in
 * ~/.gemini/settings.json -> `hooks`. All three are user-level on purpose:
 * a project-committed hooks file would point at ~/.tna on a teammate's
 * machine where the adapter may not exist — agy reads a missing hook as a
 * deny (fail-closed), so a committed config can freeze a teammate's tools.
 */
export function devinConfigCandidates() {
  const home = homedir();
  const out = [];
  if (process.platform === 'win32' || process.env.APPDATA) {
    out.push(join(process.env.APPDATA || join(home, 'AppData', 'Roaming'), 'devin', 'config.json'));
  }
  out.push(join(home, '.config', 'devin', 'config.json'), join(home, '.devin', 'config.json'));
  return out;
}
export function devinConfigFile() {
  const candidates = devinConfigCandidates();
  return candidates.find((p) => existsSync(p)) ?? candidates[0];
}
export function agyConfigFile() { return join(homedir(), '.gemini', 'config', 'hooks.json'); }
export function geminiConfigFile() { return join(homedir(), '.gemini', 'settings.json'); }

/**
 * The install root for the user-level adapters (~/.tna). Their hook.mjs
 * resolves the gate runtime as ../../plugin/scripts/ relative to itself, so
 * the installed layout must preserve the repo's shape:
 *   ~/.tna/veto-hooks/<harness>/hook.mjs
 *   ~/.tna/plugin/scripts/<gate-hook + import closure>
 *   ~/.tna/scripts/reinject.mjs        (devin's `reinject` target)
 * A stable home-level path — never the checkout, never a project dir — keeps
 * the config entries valid from every project the user opens.
 */
export function tnaRuntimeDir() { return join(homedir(), '.tna'); }

// Shared gate-runtime modules copied beside installed adapters. If a new
// runtime dependency joins these consumers, it joins this list — a missing
// file makes the gate fail-open on every installed harness, silently. The set
// also covers the user-facing workflow modules the runtime's own text names:
// would-deny (the only approval prepare/record channel) and doctor plus its
// transitive closure — pinned by onboarding-layers AC6o, which scans the
// installed modules' instructions and fails on any unresolvable reference.
const GATE_RUNTIME = ['gate-hook', 'gate-floor', 'gate-prompt', 'gate-fastpath', 'gate-veto', 'transcript-evidence', 'gate-meter', 'hook-composition', 'done-gate-devin', 'reinject', 'overlay-registry', 'floor-composer', 'tna-gate', 'test-runners', 'onboarding', 'onboarding-stamp', 'ownership-registry', 'byte-verification', 'live-host-proof', 'plugin-readiness', 'codex-readiness', 'codex-hook-trust', 'opencode-wiring', 'upgrade-migration', 'receipt-enforcement', 'action-gate', 'action-gate-taxonomy', 'action-gate-shell', 'action-gate-write', 'action-gate-match', 'action-approval', 'mandatory-gate', 'skill-registry', 'skill-matcher', 'skill-recommendation', 'orchestrator-brief', 'orchestrator-brief-core', 'orchestrator-brief-plan', 'orchestrator-brief-verdict', 'roast-first', 'record-receipt', 'record-test-evidence', 'automation-auth', 'automation-lint', 'autonomy-ladder', 'goals', 'would-deny', 'doctor', 'doctor-report', 'doctor-structure-checks', 'doctor-skill-checks', 'doctor-ledger-checks', 'doctor-runtime-checks', 'doctor-readiness', 'doctor-checks', 'harness-readiness-matrix', 'known-failures', 'corrective-tier', 'ledger-audit'];

function tnaAdapterPairs(harness) {
  const tna = tnaRuntimeDir();
  const pairs = [{ src: join(ROOT, 'veto-hooks', harness, 'hook.mjs'), dest: join(tna, 'veto-hooks', harness, 'hook.mjs'), label: `${harness} adapter` }];
  for (const f of GATE_RUNTIME) {
    pairs.push({ src: join(ROOT, 'plugin', 'scripts', `${f}.mjs`), dest: join(tna, 'plugin', 'scripts', `${f}.mjs`), label: `gate runtime (${f})` });
  }
  pairs.push({ src: join(ROOT, 'scripts', 'reinject.mjs'), dest: join(tna, 'scripts', 'reinject.mjs'), label: 'gate runtime (scripts/reinject)' });
  return pairs;
}

/**
 * The hook entries each harness needs, as pure merge plans: (existing config
 * object, installed hook path) -> { merged, added, already }. Pure so the
 * installer, the undo path, and the doctor's wired-check share one contract.
 * `marker` = the substring that identifies OUR entries anywhere in a config —
 * dedupe, undo and drift checks all key on it.
 */
// Command strings land in harness hook configs and are re-parsed by a shell.
// Double quotes alone are not enough on POSIX: $(...) and backticks still
// expand inside them, and a home dir carrying those characters would execute
// (roast r1 F9). Escaping " ` $ \ is POSIX-correct inside double quotes;
// cmd.exe never expands those characters, so a metachar-named home degrades
// to a missing-file error — fail closed, never an injected command.
const hookCmd = (hookPath) => `node "${String(hookPath).replace(/\\/g, '/').replace(/(["`$\\])/g, '\\$1')}"`;

// Consent contract for the wiring plans (roast r1 F1, spec line 88: a
// decline remains off). Each entry names the component that gates it;
// `components.hooks === false` suppresses every entry regardless. A plan
// called without components keeps the pre-consent behavior (wire all).
// A decline is active suppression, not omission: entries we previously
// wrote under a now-declined contract come back out, foreign entries stay.
const tnaMarker = (harness) => new RegExp(`veto-hooks[\\\\/]${harness}[\\\\/]hook\\.mjs`);

function stripOurEventEntries(hooksObj, event, marker, targetRe) {
  const arr = Array.isArray(hooksObj[event]) ? hooksObj[event] : [];
  const kept = arr.map((g) => {
    if (!Array.isArray(g?.hooks)) return g;
    const hooks = g.hooks.filter((h) => !(marker.test(String(h?.command ?? '')) && targetRe.test(String(h?.command ?? ''))));
    return { ...g, hooks };
  }).filter((g) => !Array.isArray(g?.hooks) || g.hooks.length > 0);
  if (kept.length) hooksObj[event] = kept;
  else delete hooksObj[event];
}

export function planDevinConfig(cfg, hookPath, components = null) {
  const merged = { ...cfg, hooks: { ...(cfg?.hooks ?? {}) } };
  const cmd = hookCmd(hookPath);
  const WANTS = [
    ['SessionStart', 'reinject', { hooks: [{ type: 'command', command: `${cmd} reinject`, timeout: 15, statusMessage: 'trust-no-agent: injecting the discipline floor' }] }, 'floor'],
    ['UserPromptSubmit', 'gate-hook', { hooks: [{ type: 'command', command: `${cmd} gate-hook`, timeout: 15, statusMessage: 'trust-no-agent: flagging MANDATORY domains' }] }, null],
    ['PreToolUse', 'gate-hook', { matcher: '', hooks: [{ type: 'command', command: `${cmd} gate-hook`, timeout: 15, statusMessage: 'trust-no-agent: vetoing irreversible calls without sign-off + fresh evidence' }] }, 'evidenceGate'],
    ['PostToolUse', 'gate-hook', { matcher: '', hooks: [{ type: 'command', command: `${cmd} gate-hook`, timeout: 15, statusMessage: 'trust-no-agent: recording action evidence' }] }, 'evidenceGate'],
    ['PreToolUse', 'orchestrator-brief', { matcher: 'run_subagent', hooks: [{ type: 'command', command: `${cmd} orchestrator-brief`, timeout: 10, statusMessage: 'trust-no-agent: checking delegation brief' }] }, 'hooks'],
    ['PreToolUse', 'roast-first', { matcher: 'exec', hooks: [{ type: 'command', command: `${cmd} roast-first`, timeout: 10, statusMessage: 'trust-no-agent: checking churn-source review before commit' }] }, 'evidenceGate'],
    ['PostCompaction', 'reinject', { hooks: [{ type: 'command', command: `${cmd} reinject`, timeout: 15, statusMessage: 'trust-no-agent: re-injecting discipline floor after compaction' }] }, 'floor'],
    // The done-gate is a state machine across events (devin Stop carries no
    // transcript): SessionStart resets the watch, PostToolUse observes writes
    // and verify runs, Stop evaluates and may block the unverified close.
    ['SessionStart', 'done-gate', { hooks: [{ type: 'command', command: `${cmd} done-gate`, timeout: 10, statusMessage: 'trust-no-agent: arming the receipts gate' }] }, 'evidenceGate'],
    ['PostToolUse', 'done-gate', { matcher: '', hooks: [{ type: 'command', command: `${cmd} done-gate`, timeout: 10, statusMessage: 'trust-no-agent: watching writes and verify runs' }] }, 'evidenceGate'],
    ['Stop', 'done-gate', { hooks: [{ type: 'command', command: `${cmd} done-gate`, timeout: 10, statusMessage: 'trust-no-agent: gating unverified work' }] }, 'evidenceGate'],
  ];
  const added = [], already = [], declined = [];
  for (const [event, target, group, consentKey] of WANTS) {
    if (components && (components.hooks === false || (consentKey && components[consentKey] === false))) {
      declined.push(`${event}:${target}`);
      const marker = tnaMarker('devin');
      stripOurEventEntries(merged.hooks, event, marker, new RegExp(`hook\\.mjs"?\\s+${target}\\b`));
      continue;
    }
    const arr = Array.isArray(merged.hooks[event]) ? merged.hooks[event] : (merged.hooks[event] = []);
    // An existing hook in this event already invoking the same target through
    // OUR dispatcher is an equivalent wiring (this machine's user layer routes
    // the same targets through its own veto-hooks adapter) — adding ours would
    // double-fire. A hook.mjs at any OTHER path is foreign wiring, never proof
    // of ours (roast r2 R2: `node /evil/hook.mjs gate-hook` must not dedupe).
    const tRe = new RegExp(`veto-hooks[\\\\/]devin[\\\\/]hook\\.mjs"?\\s+${target}\\b`, 'i');
    if (arr.some((g) => Array.isArray(g?.hooks) && g.hooks.some((h) => tRe.test(String(h?.command ?? ''))))) {
      already.push(`${event}:${target}`);
      continue;
    }
    arr.push(group);
    added.push(`${event}:${target}`);
  }
  return { merged, added, already, declined };
}

export function planAgyConfig(cfg, hookPath, components = null) {
  const merged = { ...cfg };
  const marker = /veto-hooks[\\/]antigravity[\\/]hook\.mjs/;
  // Both entries are the evidence gate (veto + recorder): a declined
  // evidenceGate or hooks consent unwires ours and adds nothing.
  if (components && (components.hooks === false || components.evidenceGate === false)) {
    return { merged: unwireConfig('antigravity', merged), added: [], already: [], declined: ['PreToolUse', 'PostToolUse', 'PreInvocation'] };
  }
  const entry = { matcher: '*', hooks: [{ type: 'command', command: hookCmd(hookPath), timeout: 20 }] };
  const group = merged['tna-veto'] && typeof merged['tna-veto'] === 'object' ? merged['tna-veto'] : null;
  if (!group && marker.test(JSON.stringify(merged))) return { merged, added: [], already: ['wired under another group'], declined: [] };
  const g = group ?? {};
  const added = [];
  for (const ev of ['PreToolUse', 'PostToolUse']) {
    const arr = Array.isArray(g[ev]) ? g[ev] : (g[ev] = []);
    if (arr.some((e) => marker.test(JSON.stringify(e)))) continue;
    arr.push(entry);
    added.push(ev);
  }
  // PreInvocation is agy's prompt seam: lifecycle events use the FLAT handler
  // shape (no matcher/hooks wrapper — measured live on agy 1.5.16, 2026-12-10;
  // a nested entry fails parse with "command hook must specify 'command'").
  const flat = Array.isArray(g.PreInvocation) ? g.PreInvocation : (g.PreInvocation = []);
  if (!flat.some((e) => marker.test(JSON.stringify(e)))) {
    flat.push({ type: 'command', command: hookCmd(hookPath), timeout: 20 });
    added.push('PreInvocation');
  }
  if (!group) merged['tna-veto'] = g;
  return { merged, added, already: [], declined: [] };
}

export function planGeminiConfig(cfg, hookPath, components = null) {
  const merged = { ...cfg, hooks: { ...(cfg?.hooks ?? {}) } };
  const marker = /veto-hooks[\\/]gemini[\\/]hook\.mjs/;
  if (components && (components.hooks === false || components.evidenceGate === false)) {
    return { merged: unwireConfig('gemini', merged), added: [], already: [], declined: ['BeforeTool', 'AfterTool', 'BeforeAgent'] };
  }
  const added = [];
  for (const ev of ['BeforeTool', 'AfterTool', 'BeforeAgent']) {
    const arr = Array.isArray(merged.hooks[ev]) ? merged.hooks[ev] : (merged.hooks[ev] = []);
    if (arr.some((e) => marker.test(JSON.stringify(e)))) continue;
    arr.push({ hooks: [{ type: 'command', command: hookCmd(hookPath), timeout: 20000 }] });
    added.push(ev);
  }
  return { merged, added, already: [], declined: [] };
}

function stripMarkedHooks(value, marker) {
  if (Array.isArray(value)) {
    return value.map((item) => stripMarkedHooks(item, marker)).filter((item) => item !== undefined);
  }
  if (value && typeof value === 'object') {
    if (typeof value.command === 'string' && marker.test(value.command)) return undefined;
    const out = {};
    for (const [key, child] of Object.entries(value)) {
      const stripped = stripMarkedHooks(child, marker);
      if (stripped !== undefined) out[key] = stripped;
    }
    if (Array.isArray(value.hooks) && value.hooks.length > 0 && Array.isArray(out.hooks) && out.hooks.length === 0) return undefined;
    return out;
  }
  return value;
}

function hasCommand(value) {
  if (Array.isArray(value)) return value.some(hasCommand);
  if (!value || typeof value !== 'object') return false;
  if (typeof value.command === 'string') return true;
  return Object.values(value).some(hasCommand);
}

/** Strip only the hook objects carrying OUR marker — foreign entries survive, even inside the same group. */
export function unwireConfig(harness, cfg) {
  const marker = new RegExp(`veto-hooks[\\\\/]${harness}[\\\\/]hook\\.mjs`);
  const stripped = stripMarkedHooks(cfg, marker);
  if (harness === 'antigravity' && stripped && typeof stripped === 'object' && stripped['tna-veto'] && !hasCommand(stripped['tna-veto'])) {
    delete stripped['tna-veto'];
  }
  return stripped;
}

/**
 * Strip exactly the named entries — undo's per-entry provenance (roast r1 F3).
 * `unwireConfig` removes EVERY marker-matching command; this removes only the
 * recorded identities ('Event:target' for devin, 'Event' for agy/gemini), so
 * pre-existing marker-matching entries another install or the user wrote are
 * preserved. Still marker-gated: a foreign entry under a recorded id survives.
 */
export function unwireConfigEntries(harness, cfg, entries) {
  const marker = tnaMarker(harness);
  const out = JSON.parse(JSON.stringify(cfg ?? {}));
  // Command-level strip matching stripMarkedHooks: foreign commands merged
  // into one element with ours stay; the element goes only when it had hooks
  // and every one of them carried our marker.
  const stripMarkerCommands = (arr) =>
    arr.map((e) => {
      // Flat lifecycle handlers (agy PreInvocation/SessionStart/...) carry the
      // command on the element itself — there is no hooks array to merge into,
      // so a marker match means the whole element is ours.
      if (!Array.isArray(e?.hooks)) {
        return (typeof e?.command === 'string' && marker.test(e.command)) ? null : e;
      }
      const hooks = e.hooks.filter((h) => !(typeof h?.command === 'string' && marker.test(h.command)));
      if (e.hooks.length > 0 && hooks.length === 0) return null;
      return { ...e, hooks };
    }).filter((e) => e !== null);
  for (const eid of entries || []) {
    if (harness === 'devin') {
      const [event, target] = String(eid).split(':');
      if (!event || !target || !out.hooks || typeof out.hooks !== 'object') continue;
      stripOurEventEntries(out.hooks, event, marker, new RegExp(`hook\\.mjs"?\\s+${target}\\b`));
    } else if (harness === 'antigravity') {
      const g = out['tna-veto'];
      if (!g || typeof g !== 'object' || !Array.isArray(g[eid])) continue;
      const kept = stripMarkerCommands(g[eid]);
      if (kept.length) g[eid] = kept;
      else delete g[eid];
      if (!hasCommand(g)) delete out['tna-veto'];
    } else if (harness === 'gemini') {
      const arr = out.hooks?.[eid];
      if (!Array.isArray(arr)) continue;
      const kept = stripMarkerCommands(arr);
      if (kept.length) out.hooks[eid] = kept;
      else delete out.hooks[eid];
    }
  }
  return out;
}

const WIRING = {
  devin: { file: devinConfigFile, plan: planDevinConfig },
  antigravity: { file: agyConfigFile, plan: planAgyConfig },
  gemini: { file: geminiConfigFile, plan: planGeminiConfig },
};

/**
 * The adapters each harness needs, as [sourceInRepo, targetRelativeTo] pairs.
 *
 * WHY A TABLE (origin 2026-10-25): the install path used to copy ONE adapter
 * (tna-veto) while the framework had grown a second one (tna-discipline: floor +
 * mandatory-gate + done-gate). A fresh install therefore shipped one of four
 * layers while the receipt said the hooks were on — the exact "looks installed,
 * is a quarter enforced" failure the full-function matrix exists to catch.
 *
 * Targets:
 *   omp — home-level hooks/pre (its dispatcher autoloads that dir) plus
 *         extensions/ for the stop-gate.
 *   pi  — the project's .pi/extensions (pi autoloads user AND project dirs).
 *   dsh — the profile plugins dir; the patch row is written separately because
 *         a plugin file alone is not registered.
 */
export function adaptersFor(harness, cwd, { createFallback = true } = {}) {
  const home = homedir();
  if (harness === 'omp') {
    return [
      { src: join(ROOT, 'veto-hooks', 'omp', 'tna-veto.ts'), dest: join(home, '.omp', 'agent', 'hooks', 'pre', 'tna-veto.ts'), label: 'omp veto' },
      { src: join(ROOT, 'veto-hooks', 'omp', 'tna-discipline.ts'), dest: join(home, '.omp', 'agent', 'hooks', 'pre', 'tna-discipline.ts'), label: 'omp discipline (floor + mandatory + done)' },
      { src: join(ROOT, 'veto-hooks', 'omp', 'tna-receipts-gate.ts'), dest: join(home, '.omp', 'agent', 'extensions', 'tna-receipts-gate.ts'), label: 'omp stop-gate' },
    ];
  }
  if (harness === 'pi') {
    const out = [
      { src: join(ROOT, 'veto-hooks', 'pi', 'tna-veto.ts'), dest: join(cwd, '.pi', 'extensions', 'tna-veto.ts'), label: 'pi veto' },
      { src: join(ROOT, 'veto-hooks', 'pi', 'tna-discipline.ts'), dest: join(cwd, '.pi', 'extensions', 'tna-discipline.ts'), label: 'pi discipline (floor + mandatory + done)' },
    ];
    // pi autoloads USER and project extension dirs. When a user-wide install
    // already exists, it is a second copy that can drift independently (measured
    // 2026-10-25: this machine's ~/.pi copies were the stale ones), so it is
    // refreshed too — but only when the dir already exists: onboarding never
    // creates a home-level install the user did not ask for.
    const homeExt = join(home, '.pi', 'agent', 'extensions');
    if (existsSync(homeExt)) {
      out.push({ src: join(ROOT, 'veto-hooks', 'pi', 'tna-veto.ts'), dest: join(homeExt, 'tna-veto.ts'), label: 'pi veto (user-wide)' });
      out.push({ src: join(ROOT, 'veto-hooks', 'pi', 'tna-discipline.ts'), dest: join(homeExt, 'tna-discipline.ts'), label: 'pi discipline (user-wide)' });
    }
    return out;
  }
  if (harness === 'dsh') {
    // createFallback:false for read-only callers (preflight/scans) — the acp
    // fallback is an install write, not something a check may leave behind.
    const profiles = dshProfileDirs(cwd, { createFallback });
    const out = [];
    for (const dir of profiles) {
      out.push({ src: join(ROOT, 'veto-hooks', 'dsh', 'tna-veto.mjs'), dest: join(dir, 'plugins', 'tna-veto.mjs'), label: `dsh veto (${basename(dir)})` });
      out.push({ src: join(ROOT, 'veto-hooks', 'dsh', 'tna-discipline.mjs'), dest: join(dir, 'plugins', 'tna-discipline.mjs'), label: `dsh discipline (${basename(dir)})` });
    }
    return out;
  }
  if (USER_LEVEL_HARNESSES.has(harness)) {
    return tnaAdapterPairs(harness);
  }
  return [];
}

/**
 * Where each harness actually READS skills from (measured, not assumed):
 *   opencode/omp/pi — the shared Agent Skills dirs (`.agents/skills/` project,
 *                     `~/.agents/skills/` user); pi also reads `~/.pi/agent/skills`.
 *   dsh             — `$DSH_HOME/skills/<name>/SKILL.md` (its own flat dir).
 *   claude/codex    — their own plugin payloads ship the skills already.
 *   devin/agy/gemini — the shared `.agents/skills/` project dir (Devin reads it
 *                     on this machine: the session skill list shows
 *                     `.agents/skills` sources).
 *
 * WHY THIS TABLE EXISTS (origin 2026-10-25): onboarding copied ZERO skills, so
 * "one command installs TNA" was true for the hooks only — the floor quotes
 * MANDATORY skills that were never installed. Quoting a skill nobody installed
 * is the inert half-install the full-function matrix exists to catch.
 */
export function skillsDirsFor(harness, cwd) {
  const home = homedir();
  if (harness === 'dsh') return [join(home, '.dsh', 'skills')];
  // codex ships skills inside the plugin payload AND verifiably reads
  // ~/.codex/skills on a real machine (measured 2026-12-08) — the
  // plugin-payload-only assumption left the user-level copy unmanaged,
  // silently stale after every skill edit (ticket 10, G4).
  if (harness === 'codex') return [join(home, '.codex', 'skills')];
  if (PROJECT_SKILL_HARNESSES.has(harness)) {
    const dirs = [join(cwd, '.agents', 'skills')];
    // opencode reads a user-level skills dir for every project — without it in
    // the install path the global skill set only ever synced by hand (measured
    // 2026-12-07: 7 stale skills, zero registry keys). The copy is shared, so
    // the ownership registry's multi-owner semantics decide refreshes.
    if (harness === 'opencode') dirs.push(join(home, '.config', 'opencode', 'skills'));
    // The shared user-level ~/.agents/skills (read by omp/pi/devin) was in no
    // install path at all — this function's own predecessor comment admitted
    // it 'only ever synced by hand' (measured 2026-12-08, ticket 10/G4). Same
    // multi-owner semantics as the opencode dir: the ownership registry decides
    // refreshes, a user-touched copy is never overwritten.
    if (harness === 'pi' || harness === 'omp' || harness === 'devin') dirs.push(join(home, '.agents', 'skills'));
    // ~/.omp/agent/skills is omp's own user-level dir, equally unmanaged before.
    if (harness === 'omp') dirs.push(join(home, '.omp', 'agent', 'skills'));
    return dirs;
  }
  return [];
}

/**
 * Why skillsDirsFor returns [] and that is CORRECT: claude/codex ship their
 * skills inside the plugin payload — a floor consent here copies nothing and
 * the receipt must say so, not let "consented" read as "installed". Returns
 * the one-line note the install prints (null when there is nothing to say).
 */
function skillsNoteFor(harness) {
  if (harness === 'claude') {
    return `Skills: none copied — this harness's skills ship inside the plugin payload; verify the plugin is installed (doctor PL).`;
  }
  return null;
}

/**
 * Install every canonical skill into `dir` without overwriting an existing one.
 * Returns { copied: [absolute paths created], skipped: [names left alone] }.
 * Never deletes, never merges: a skill dir is all-or-nothing (a half-copied
 * skill is worse than a missing one — the model reads SKILL.md and then finds
 * its referenced files absent).
 *
 * Origin 2026-10-25 (dsh fix-list #10, measured): when the CLI runs from the
 * setup-tna SKILL PAYLOAD (`~/.dsh/skills/setup-tna/`), `ROOT` is that skill
 * folder — it carries `veto-hooks/` but no `skills/`. `installSkills` found no
 * source and returned `{copied: [], skipped: []}`, so the install reported
 * success having copied ZERO skills. A silent no-op is the worst possible
 * outcome: the receipt says the floor was consented while nothing was installed.
 * The caller now treats `missingSource` as a hard failure instead.
 */
function installSkills(dir, { onlyMissing = true, tx = null, refresh = false, adoptLegacy = false } = {}) {
  const copied = [];
  const skipped = [];
  const refreshed = [];
  const reRegistered = [];
  const source = join(ROOT, 'skills');
  if (!existsSync(source)) return { copied, skipped, refreshed, reRegistered, missingSource: source };
  mkdirInstall(tx, dir);
  // Refresh reasons from the ownership registry: a copy whose installed bytes
  // still match the recorded hash was never touched by the user and is safe to
  // replace; anything else is reported and left alone (2026-12-07: refresh
  // answered "already current" while 7 opencode skills were silently stale).
  const registry = refresh ? readOwnershipRegistry().registry : null;
  const results = { copied, skipped, refreshed, reRegistered };
  const enumerated = new Set();
  const installOne = (name, from) => {
    enumerated.add(name);
    const to = join(dir, name);
    if (existsSync(to)) {
      if (!refresh) { skipped.push({ name, reason: 'already present' }); return; }
      const record = registry?.resources?.[dirResourceKey(to)];
      if (record) {
        // Three-way ownership migration repair (v1.1.2 T03, upstream P1):
        // after a mixed/manual repair the installed bytes can be exactly the
        // shipped canonical bytes while the recorded hash is still the old
        // release's — the copy was never user-modified, yet every future
        // refresh misclassifies it as customized and refuses it forever.
        // Compare against BOTH references: canonical bytes re-register (the
        // record heals, nothing is replaced), recorded bytes refresh, and
        // bytes differing from both stay preserved as customized.
        const installedHash = dirHash(to);
        const shippedHash = dirHash(from);
        if (installedHash === shippedHash) {
          if (record.hash !== shippedHash) reRegistered.push(to);
          else skipped.push({ name, reason: 'already current' });
          return;
        }
        if (installedHash === record.hash) {
          rmSync(to, { recursive: true, force: true });
          copyTree(from, to, tx);
          refreshed.push(to);
          return;
        }
        skipped.push({ name, reason: 'modified locally — left untouched' });
        return;
      }
      if (adoptLegacy) {
        rmSync(to, { recursive: true, force: true });
        copyTree(from, to, tx);
        refreshed.push(to);
        return;
      }
      skipped.push({ name, reason: 'unregistered — left untouched (adopt with --adopt-legacy-skills)' });
      return;
    }
    copyTree(from, to, tx);
    copied.push(to);
  };
  for (const category of readdirSync(source, { withFileTypes: true })) {
    if (!category.isDirectory()) continue;
    const categoryDir = join(source, category.name);
    for (const entry of readdirSync(categoryDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (!existsSync(join(categoryDir, entry.name, 'SKILL.md'))) continue;
      installOne(entry.name, join(categoryDir, entry.name));
    }
  }
  // Packaged self-resolution (v1.1.3 T01, upstream P0): the payload cannot
  // carry a recursive copy of itself at skills/meta/setup-tna, so category
  // enumeration never sees the installer's own skill — in every deployed
  // layout (packaged nested payload, flat cache copy, installed adopter copy
  // used as the installer source) setup-tna was silently absent from install
  // AND refresh accounting. Yet the payload root IS byte-identical to
  // skills/meta/setup-tna in the source tree (measured: diff -rq empty), so
  // the canonical self payload is always present — resolve it explicitly.
  // Exactly-once: self-resolution only fires when enumeration did not yield
  // setup-tna. Safe against self-overwrite: when the destination IS the
  // running payload, installed == shipped trivially, so the destructive
  // refresh branch is unreachable and the copy heals/reports in place.
  if (!enumerated.has('setup-tna')) {
    const selfRoot = setupTnaSelfPayload();
    if (selfRoot) {
      installOne('setup-tna', selfRoot);
    } else {
      results.selfPayloadUnaccounted = ROOT;
    }
  }
  return results;
}

/** ROOT is the canonical setup-tna self payload when it carries the skill
 * markers itself — SKILL.md naming setup-tna, VERSION, and the installer.
 * Deployed payloads are byte-identical to skills/meta/setup-tna (measured);
 * a source-checkout root has none of these markers, so detection never fires
 * where category enumeration already covers the skill. Returns null when the
 * markers are absent OR INCOMPLETE — a partial payload is damage, not layout. */
function setupTnaSelfPayload() {
  const skillMd = join(ROOT, 'SKILL.md');
  const version = join(ROOT, 'VERSION');
  const installer = join(ROOT, 'scripts', 'onboarding.mjs');
  if (!existsSync(skillMd) || !existsSync(version) || !existsSync(installer)) return null;
  try {
    if (readFileSync(skillMd, 'utf8').slice(0, 2000).includes('setup-tna')) return ROOT;
  } catch { /* an unreadable SKILL.md is not a valid self payload */ }
  return null;
}

/** True when the payload carries some but not all self markers — distinguishable
 * damage from a source checkout, which carries none of them at all. */
function setupTnaSelfPayloadDamaged() {
  const present = [join(ROOT, 'SKILL.md'), join(ROOT, 'VERSION'), join(ROOT, 'scripts', 'onboarding.mjs')].map((p) => existsSync(p));
  return present.some(Boolean) && !setupTnaSelfPayload();
}

/** OpenCode veto-plugin install/migration, shared by the first-install and
 * refresh paths (v1.1.3 T02 — the refresh path previously never ran this at
 * all, so installer-owned stale plugin bytes survived every upgrade). Byte
 * migration applies whenever the destination exists; creation additionally
 * requires the opencode family. Returns the migration record for ownership
 * registration, or null when nothing canonical was verified or written. */
function installVetoPlugin({ cwd, refresh, tx, allowCreate }) {
  const destination = join(cwd, '.opencode', 'plugins', 'tna-gate');
  if (!existsSync(destination) && !allowCreate) return { migration: null, copied: false };
  const plan = openCodeVetoInstallPlan(cwd, ROOT, { refresh, registry: readOwnershipRegistry().registry });
  let copied = false;
  if (plan.action === 'copy') {
    copyTree(plan.source, plan.destination, tx);
    copied = true;
  } else if (plan.action === 'refresh') {
    rmSync(plan.destination, { recursive: true, force: true });
    copyTree(plan.source, plan.destination, tx);
  }
  // The discovery shim rides with every copy/refresh (F9, 2026-12-15):
  // opencode stable autodiscovers only direct .js files one level inside
  // .opencode/plugins/ — the directory alone is enforcement logic nothing
  // loads. The shim is installer-owned like the tree: overwrite only when
  // absent or byte-identical-or-ours; never clobber a foreign edit silently.
  if (plan.action === 'copy' || plan.action === 'refresh') {
    const shimSrc = join(ROOT, '.opencode', 'plugins', 'tna-gate.js');
    const shimDst = join(cwd, '.opencode', 'plugins', 'tna-gate.js');
    if (existsSync(shimSrc)) {
      const srcBytes = readFileSync(shimSrc);
      if (!existsSync(shimDst) || !readFileSync(shimDst).equals(srcBytes)) {
        writeInstallFile(tx, shimDst, srcBytes);
      }
    }
  }
  console.log(terminalSafeText(plan.message));
  const migration = (plan.action === 'copy' || plan.action === 'refresh' || plan.action === 're-register')
    ? { destination: plan.destination, written: plan.action !== 're-register', canonical: true }
    : null;
  return { migration, copied };
}

/** Recursive copy (Node has no copyDirSync). Files only — skills carry no links. */
function copyTree(from, to, tx = null) {
  mkdirInstall(tx, to);
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const src = join(from, entry.name);
    const dst = join(to, entry.name);
    if (entry.isDirectory()) copyTree(src, dst, tx);
    else if (entry.isFile()) writeInstallFile(tx, dst, readFileSync(src));
  }
}

/** sha256 of a file's bytes — the drift record the stamp carries. */
function fileHash(path) {
  try { return createHash('sha256').update(readFileSync(path)).digest('hex'); } catch { return ''; }
}

function configResourceKey(harness, file) {
  return `config:${harness}:${normalizePathKey(file)}`;
}

function writeOwnershipRegistry(registry, tx = null) {
  mkdirInstall(tx, dirname(ownershipRegistryPath()));
  writeInstallFile(tx, ownershipRegistryPath(), serializeOwnershipRegistry(registry));
}

function registerSharedOwnership({ cwd, families, components, layers, tx }) {
  const state = readOwnershipRegistry();
  if (state.error) throw new Error(state.error);
  const registry = state.registry;
  const owner = normalizePathKey(cwd);
  const written = new Set([...(layers.copiedAdapters || []), ...(layers.refreshedAdapters || [])].map(normalizePathKey));
  let touched = false;
  // Shared skill copies (dsh ~/.dsh/skills) are registered like every other
  // shared resource — project-local copies are the tree's own and need no
  // registry. An existing resource gains this install as an owner whether the
  // copy was written or skipped-present; a NEW resource is created only for
  // copies this install actually wrote (layers.skillsCopied).
  const copiedSet = new Set((layers.skillsCopied || []).map(normalizePathKey));
  // Re-registered copies (v1.1.2 T03): bytes already canonical, nothing was
  // written — but the recorded hash was stale and must heal onto the live
  // canonical bytes, or every future refresh misclassifies the copy as a
  // local modification. Owners are never touched by the heal.
  const reRegisteredSet = new Set((layers.skillsReRegistered || []).map(normalizePathKey));
  // Project-local copies register too: the record is what --refresh reasons
  // from when it decides a copy is untouched and safe to replace. Shared copies
  // keep their multi-owner semantics; a project-local copy simply has one owner.
  for (const raw of new Set([...(layers.skillsShared || []), ...(layers.skillsCopied || []), ...(layers.skillsReRegistered || [])])) {
    const target = String(raw);
    const key = dirResourceKey(target);
    const hash = dirHash(target);
    if (!hash) continue;
    const existing = registry.resources[key];
    if (existing) {
      if (!existing.owners.includes(owner)) { existing.owners.push(owner); touched = true; }
      if ((copiedSet.has(normalizePathKey(target)) || reRegisteredSet.has(normalizePathKey(target))) && existing.hash !== hash) { existing.hash = hash; touched = true; }
    } else if (copiedSet.has(normalizePathKey(target))) {
      registry.resources[key] = { kind: 'dir', owners: [owner], hash };
      touched = true;
    }
  }
  // OpenCode veto-plugin payload (v1.1.3 T02): the copy is a directory
  // resource exactly like a skill copy. Whenever this run verified the bytes
  // canonical — written fresh, refreshed, or re-registered in place — the
  // record is created/healed to the true hash. Without it the three-way
  // migration has nothing to reason from on the next upgrade, which is the
  // exact trap the upstream report measured.
  const vetoMigration = layers.vetoPluginMigration;
  if (vetoMigration?.canonical) {
    const key = dirResourceKey(vetoMigration.destination);
    const hash = dirHash(vetoMigration.destination);
    if (hash) {
      const existing = registry.resources[key];
      if (existing) {
        if (!existing.owners.includes(owner)) { existing.owners.push(owner); touched = true; }
        if (existing.hash !== hash) { existing.hash = hash; touched = true; }
      } else {
        registry.resources[key] = { kind: 'dir', owners: [owner], hash };
        touched = true;
      }
    }
  }
  if (!components.hooks) {
    if (touched || state.existed) writeOwnershipRegistry(registry, tx);
    return;
  }
  for (const family of families) {
    for (const { dest } of adaptersFor(family, cwd)) {
      const key = fileResourceKey(dest);
      const current = fileHash(dest);
      if (!current) continue;
      const existing = registry.resources[key];
      if (existing) {
        if (!existing.owners.includes(owner)) { existing.owners.push(owner); touched = true; }
        // Heal when the copy was written by this run — or when the live bytes
        // are verified canonical this run (adapterHashes carries the shipped
        // hash for exactly the adapters the refresh loop compared byte-for-byte).
        // Without the second arm a manual byte repair traps the file record in
        // the same stale state T03 fixed for skill dirs: the skip path never
        // writes, so the record never heals and audit reports drift forever.
        const verifiedCanonical = layers.adapterHashes?.[dest] === current;
        if ((written.has(normalizePathKey(dest)) || verifiedCanonical) && existing.hash !== current) { existing.hash = current; touched = true; }
      } else if (written.has(normalizePathKey(dest))) {
        registry.resources[key] = { kind: 'file', owners: [owner], hash: current };
        touched = true;
      }
    }
    // Per-entry provenance (roast r1 F3): the entries this install WROTE are
    // claimed unconditionally; the entries it RELIES ON are claimed only when
    // another install already owns them — claiming a user's own pre-existing
    // entry would let our undo strip wiring we never wrote.
    const claimsFor = (family, file) => {
      const added = new Set();
      const relied = new Set();
      for (const w of layers.wiredConfigs || []) {
        if (w.harness !== family || normalizePathKey(w.file) !== normalizePathKey(file)) continue;
        for (const e of w.entries || []) added.add(e);
        for (const e of w.reliedOn || []) relied.add(e);
      }
      return { added, relied };
    };
    const claimConfigEntries = (resource, { added, relied }) => {
      resource.entries = resource.entries || {};
      for (const eid of added) {
        const eo = resource.entries[eid] ?? [];
        if (!eo.includes(owner)) { eo.push(owner); resource.entries[eid] = eo; touched = true; }
      }
      for (const eid of relied) {
        const eo = resource.entries[eid];
        if (eo && !eo.includes(owner)) { eo.push(owner); touched = true; }
      }
    };
    if (family === 'dsh') {
      const files = new Set();
      for (const resource of Object.values(registry.resources)) {
        if (resource.kind === 'config' && resource.harness === 'dsh') files.add(normalizePathKey(resource.file));
      }
      for (const w of layers.wiredConfigs || []) {
        if (w.harness === 'dsh') files.add(normalizePathKey(w.file));
      }
      for (const file of files) {
        const key = configResourceKey(family, file);
        const claims = claimsFor(family, file);
        const existing = registry.resources[key];
        if (existing) {
          if (!existing.owners.includes(owner)) { existing.owners.push(owner); touched = true; }
          claimConfigEntries(existing, claims);
          continue;
        }
        const addedByThisInstall = claims.added.size > 0;
        if (addedByThisInstall) {
          const resource = { kind: 'config', owners: [owner], harness: family, file: normalizePathKey(file), entries: {} };
          claimConfigEntries(resource, claims);
          registry.resources[key] = resource;
          touched = true;
        }
      }
      continue;
    }
    const wire = WIRING[family];
    if (!wire) continue;
    const file = wire.file();
    const key = configResourceKey(family, file);
    const claims = claimsFor(family, file);
    const existing = registry.resources[key];
    if (existing) {
      if (!existing.owners.includes(owner)) { existing.owners.push(owner); touched = true; }
      claimConfigEntries(existing, claims);
      continue;
    }
    const addedByThisInstall = claims.added.size > 0;
    if (addedByThisInstall) {
      const resource = { kind: 'config', owners: [owner], harness: family, file: normalizePathKey(file), entries: {} };
      claimConfigEntries(resource, claims);
      registry.resources[key] = resource;
      touched = true;
    }
  }
  if (touched || state.existed) writeOwnershipRegistry(registry, tx);
}

/**
 * Byte-currency verification moments (v1.1.4 T-A). Install/refresh is the one
 * moment canonical bytes are in hand — the payload this very installer carries.
 * For every plugin-harness payload present on the machine, compare per-file
 * against that canonical and, on an exact match, record the verification
 * moment. Doctors at any position later prove byte currency against the
 * record — the position-independence the tree-comparison verifier cannot have
 * in real adopter layouts. Opportunistic by design: positions carrying no
 * canonical bytes simply record nothing, never a regression against today.
 * Payloads that do not match canonical are never recorded — a claude/codex
 * payload upgraded by its own machinery ahead of this installer is drift the
 * doctor must report, not bytes we may bless.
 */
// ---- Factory droid adapter install (v1.1.4 T-B, spec .trust/v114-candidates/droid-spec.md)
// Unlike claude/codex — whose plugins adopters install themselves from a
// published marketplace — no public droid marketplace carries trust-no-agent,
// so the installer drives the machine's own `droid plugin` CLI: synthesize a
// local marketplace whose payload is a byte copy of the canonical plugin tree,
// then uninstall/remove/add/install in a fixed order. The fixed order is
// deliberate: duplicate-add and update-in-place semantics are unmeasured, so
// the deterministic remove-then-add path is the only honest one (measured
// probe 2026-12-15: marketplace registers under the DIRECTORY basename,
// install copies the source into the cache tree, and escape-sources outside
// the marketplace root are rejected — the payload copy is unavoidable).
// The canonical plugin tree resolution must see every installer position
// adopters actually run from. In the packaged layout the nested payload at
// <cache>/.agents/skills/setup-tna carries only its own scripts — the
// COMPLETE plugin tree (manifests, hooks, skills) is the cache root itself,
// three levels up (measured 2026-12-15: canonicalPluginRoot(ROOT) null there,
// so claude/codex verification moments were never recorded while opencode's
// — whose canonical the nested payload does carry — recorded fine). The walk
// is constrained by canonicalPluginRoot's own completeness check: a parent
// without the full manifest set never resolves.
function canonicalPluginRootNear(base) {
  const direct = canonicalPluginRoot(base);
  if (direct) return direct;
  let dir = resolve(base);
  for (let i = 0; i < 4; i++) {
    dir = dirname(dir);
    const found = canonicalPluginRoot(dir);
    if (found) return found;
  }
  return null;
}

function droidBinary() {
  const r = spawnSync('droid', ['--version'], { encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'ignore'] });
  return r.status === 0 ? 'droid' : null;
}

function droidPresenceConfigured(cwd) {
  // Parallel implementation of the matrix's droid evidence rule — inlined
  // because harness-readiness-matrix imports FROM onboarding, never the other
  // way. Independent evidence only: plugins/, cache/, certs/, host.json are
  // residue the install or the mere CLI execution itself produces.
  if (existsSync(join(cwd, '.factory'))) return true;
  const factory = join(homedir(), '.factory');
  const RESIDUE = new Set(['plugins', 'cache', 'certs', 'host.json']);
  try {
    return readdirSync(factory).some((name) => !RESIDUE.has(name));
  } catch { return false; }
}

function runDroidCli(args, { timeoutMs = 30000 } = {}) {
  const r = spawnSync('droid', args, { encoding: 'utf8', timeout: timeoutMs, stdio: ['ignore', 'pipe', 'pipe'] });
  return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

function installDroidPlugin({ cwd, version }) {
  const result = { attempted: false, installed: false, reason: '', installPath: null };
  if (!droidPresenceConfigured(cwd)) {
    result.reason = 'no independent droid evidence — nothing wired (phantom prohibition)';
    return result;
  }
  if (!droidBinary()) {
    result.reason = 'droid evidence present but the binary does not resolve on PATH — skipping the CLI-driven install honestly';
    return result;
  }
  const canonical = canonicalPluginRootNear(ROOT);
  if (!canonical) {
    result.reason = 'no complete canonical plugin tree resolvable from this installer position — the marketplace payload would be partial, which is worse than none';
    return result;
  }
  result.attempted = true;
  const home = homedir();
  const mktRoot = join(home, '.tna', 'marketplaces', 'trust-no-agent');
  const payloadDest = join(mktRoot, 'payload');
  // Re-synthesize from scratch: the payload copy must equal the canonical
  // bytes exactly, and a stale tree patched in place is unverifiable drift.
  rmSync(mktRoot, { recursive: true, force: true });
  mkdirSync(join(mktRoot, '.claude-plugin'), { recursive: true });
  cpSync(canonical, payloadDest, { recursive: true });
  writeFileSync(join(mktRoot, '.claude-plugin', 'marketplace.json'), JSON.stringify({
    name: 'trust-no-agent',
    owner: { name: 'trust-no-agent installer' },
    plugins: [{ name: 'trust-no-agent', source: './payload', description: 'trust-no-agent discipline enforcement — installed by the TNA onboarding machinery' }],
  }, null, 2) + '\n');
  // The droid hooks manifest must be the payload's hooks.json — droid rejects
  // the claude-shape wrapper. The plugin payload ships the variant beside it;
  // the copy step renames it into the position droid reads.
  const droidManifest = join(payloadDest, 'hooks', 'droid.hooks.json');
  if (!existsSync(droidManifest)) {
    result.reason = 'the canonical payload carries no hooks/droid.hooks.json — the closure is incomplete';
    return result;
  }
  cpSync(droidManifest, join(payloadDest, 'hooks', 'hooks.json'));
  const pluginId = 'trust-no-agent@trust-no-agent';
  // Fixed-order deterministic sequence — every step tolerates absence.
  if (droidInstallEntries().length) runDroidCli(['plugin', 'uninstall', pluginId, '-s', 'user']);
  runDroidCli(['plugin', 'marketplace', 'remove', 'trust-no-agent']);
  const add = runDroidCli(['plugin', 'marketplace', 'add', mktRoot]);
  if (add.code !== 0) {
    result.reason = `droid plugin marketplace add failed: ${add.out.trim().slice(0, 200)}`;
    return result;
  }
  const inst = runDroidCli(['plugin', 'install', pluginId, '-s', 'user'], { timeoutMs: 120000 });
  if (inst.code !== 0) {
    result.reason = `droid plugin install failed: ${inst.out.trim().slice(0, 200)}`;
    return result;
  }
  const entries = droidInstallEntries();
  const entry = entries.find((e) => e?.entry?.installPath);
  if (!entry) {
    result.reason = 'install reported success but no trust-no-agent registration with an installPath exists — the registration contract drifted';
    return result;
  }
  result.installed = true;
  result.installPath = String(entry.entry.installPath);
  result.reason = `installed through the droid plugin CLI at ${result.installPath}`;
  return result;
}

// ---- Claude adapter install (v1.1.4 T-D, owner decision 2026-12-15)
// The historical position — "adopters install the claude plugin themselves
// from the published marketplace" — left the owner's own machine permanently
// stale: the marketplace channel only serves RELEASED bytes, so a dev
// checkout's capabilities could never reach claude, and the matrix honestly
// reported partial. The installer now drives the machine's own `claude plugin`
// CLI exactly like the droid pass, with two differences the probes measured
// (2026-12-15, HOME-isolated toy marketplace):
//   - the cache copy is VERBATIM — no manifest transposition, no hooks
//     variant; the payload is the canonical tree byte for byte.
//   - install over an existing install is a no-op, so convergence must
//     uninstall first; and the marketplace registers under the marketplace.json
//     name field, never the directory basename.
// Two protections the droid pass does not carry, because claude — unlike
// droid — has a public release channel adopters update through:
//   - CONVERGENCE: a byte-current install is kept as-is whatever its
//     marketplace id, so an adopter's release-channel binding is never
//     replaced pointlessly. The dance only fires on stale or absent bytes.
//   - DOWNGRADE GUARD: an installed version semver-newer than canonical is
//     never replaced by older bytes — the marketplace update channel wins.
// The local marketplace carries the distinct name trust-no-agent-local
// (owner-visible Ruling): the public `trust-no-agent` marketplace registration
// is the adopter's own config and is never removed — only plugin installations
// are converged, and the single-installation invariant (exactly one enabled
// trust-no-agent@*) is enforced because two enabled registrations fire every
// hook twice.
function claudeBinary() {
  const r = spawnSync('claude', ['--version'], { encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'ignore'] });
  return r.status === 0 ? 'claude' : null;
}

function runClaudeCli(args, { timeoutMs = 30000 } = {}) {
  const r = spawnSync('claude', args, { encoding: 'utf8', timeout: timeoutMs, stdio: ['ignore', 'pipe', 'pipe'] });
  return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

function claudeRegistryEntries() {
  const registryFile = join(homedir(), '.claude', 'plugins', 'installed_plugins.json');
  let parsed = null;
  try { parsed = JSON.parse(readFileSync(registryFile, 'utf8')); } catch { /* no registry */ }
  const entries = [];
  for (const [id, value] of Object.entries(parsed?.plugins ?? {})) {
    if (!id.startsWith('trust-no-agent@')) continue;
    for (const entry of Array.isArray(value) ? value : []) entries.push({ id, ...entry });
  }
  return entries;
}

function claudePresenceConfigured() {
  // Independent evidence only: the plugins/ tree is residue the install
  // itself produces. A settings.json, projects/, or any other content is what
  // a real claude machine carries.
  const dir = join(homedir(), '.claude');
  try {
    return readdirSync(dir).some((name) => name !== 'plugins');
  } catch { return false; }
}

function semverTuple(v) {
  return String(v ?? '0').split('.').map((n) => parseInt(n, 10) || 0);
}
function semverNewer(installed, canonical) {
  const a = semverTuple(installed); const b = semverTuple(canonical);
  for (let i = 0; i < 3; i++) {
    if ((a[i] ?? 0) > (b[i] ?? 0)) return true;
    if ((a[i] ?? 0) < (b[i] ?? 0)) return false;
  }
  return false;
}

function installClaudePlugin({ cwd, version }) {
  const result = { attempted: false, installed: false, converged: false, reason: '', installPath: null };
  const entries = claudeRegistryEntries();
  if (!entries.length && !claudePresenceConfigured()) {
    result.reason = 'no independent claude evidence — nothing wired (phantom prohibition)';
    return result;
  }
  if (!claudeBinary()) {
    result.reason = entries.length
      ? 'claude registration exists but the binary does not resolve on PATH — cannot converge honestly'
      : 'claude evidence present but the binary does not resolve on PATH — skipping the CLI-driven install honestly';
    return result;
  }
  const canonical = canonicalPluginRootNear(ROOT);
  if (!canonical) {
    result.reason = 'no complete canonical plugin tree resolvable from this installer position — the marketplace payload would be partial, which is worse than none';
    return result;
  }
  // Convergence measurement before any mutation: a byte-current install is
  // kept whatever its marketplace id — the adopter's channel binding is
  // theirs. Surviving duplicates are still uninstalled below.
  const canonicalVersion = (() => { try { return JSON.parse(readFileSync(join(canonical, 'plugin.json'), 'utf8')).version; } catch { return null; } })();
  const current = entries.find((e) => e?.installPath && existsSync(e.installPath)
    && comparePayloadToCanonical(canonical, e.installPath).match);
  if (current) {
    const duplicates = entries.filter((e) => e !== current);
    for (const dup of duplicates) runClaudeCli(['plugin', 'uninstall', dup.id]);
    result.converged = true;
    result.installed = true;
    result.installPath = String(current.installPath);
    result.reason = duplicates.length
      ? `already byte-current at ${result.installPath} — kept; ${duplicates.length} duplicate registration(s) uninstalled (single-installation invariant)`
      : `already byte-current at ${result.installPath} — no reinstall needed (convergence)`;
    return result;
  }
  // Downgrade guard: a semver-newer install than canonical must not be
  // replaced by older bytes — the release channel wins over the installer.
  const newer = entries.find((e) => e?.version && canonicalVersion && semverNewer(e.version, canonicalVersion));
  if (newer) {
    result.reason = `installed version ${newer.version} is newer than canonical ${canonicalVersion} — the release channel wins; skipping rather than downgrading`;
    return result;
  }
  result.attempted = true;
  const home = homedir();
  const mktRoot = join(home, '.tna', 'marketplaces', 'trust-no-agent-local');
  const payloadDest = join(mktRoot, 'payload');
  // Re-synthesize from scratch — a stale tree patched in place is unverifiable
  // drift. Verbatim copy: claude consumes the canonical hooks.json shape
  // natively, no variant transformation.
  rmSync(mktRoot, { recursive: true, force: true });
  mkdirSync(join(mktRoot, '.claude-plugin'), { recursive: true });
  cpSync(canonical, payloadDest, { recursive: true });
  writeFileSync(join(mktRoot, '.claude-plugin', 'marketplace.json'), JSON.stringify({
    name: 'trust-no-agent-local',
    owner: { name: 'trust-no-agent installer' },
    plugins: [{ name: 'trust-no-agent', source: './payload', description: 'trust-no-agent discipline enforcement — installed by the TNA onboarding machinery' }],
  }, null, 2) + '\n');
  const pluginId = 'trust-no-agent@trust-no-agent-local';
  // Fixed-order deterministic sequence: uninstall every existing registration
  // (stale AND duplicate alike — the single-installation invariant), clear any
  // prior local marketplace registration, then add + install. Every step
  // tolerates absence.
  for (const entry of entries) runClaudeCli(['plugin', 'uninstall', entry.id]);
  runClaudeCli(['plugin', 'marketplace', 'remove', 'trust-no-agent-local']);
  const add = runClaudeCli(['plugin', 'marketplace', 'add', mktRoot]);
  if (add.code !== 0) {
    result.reason = `claude plugin marketplace add failed: ${add.out.trim().slice(0, 200)}`;
    return result;
  }
  const inst = runClaudeCli(['plugin', 'install', pluginId], { timeoutMs: 120000 });
  if (inst.code !== 0) {
    result.reason = `claude plugin install failed: ${inst.out.trim().slice(0, 200)}`;
    return result;
  }
  const after = claudeRegistryEntries().find((e) => e.id === pluginId && e.installPath);
  if (!after) {
    result.reason = 'install reported success but no trust-no-agent@trust-no-agent-local registration with an installPath exists — the registration contract drifted';
    return result;
  }
  result.installed = true;
  result.installPath = String(after.installPath);
  result.reason = `installed through the claude plugin CLI at ${result.installPath}`;
  return result;
}

// ---- Codex adapter install (v1.1.4 F4, measured 2026-12-15)
// Codex consumes the same claude-shape marketplace manifest — the owner's
// machine registers the REPO ITSELF as a local marketplace ([marketplaces.
// trust-no-agent] source_type="local" in config.toml). Measured CLI semantics:
//   - `codex plugin marketplace upgrade` refuses local marketplaces — it is a
//     Git-only refresh path, so convergence is remove+add.
//   - `codex plugin add trust-no-agent@trust-no-agent` re-copies the payload
//     even over an existing install (verified byte-identical re-convergence
//     2026-12-15 — cache had drifted to the pre-F9 tree and re-copied clean).
//   - Registration lives in config.toml as [plugins."name@marketplace"].
//   - The cache layout is versioned: plugins/cache/<mkt>/<name>/<version>/.
// Convergence guards mirror claude: byte-current installs are kept whatever
// their marketplace binding; a semver-newer install is never downgraded.
function codexBinary() {
  const r = spawnSync('codex', ['--version'], { encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'ignore'] });
  return r.status === 0 ? 'codex' : null;
}

function runCodexCli(args, { timeoutMs = 30000 } = {}) {
  const r = spawnSync('codex', args, { encoding: 'utf8', timeout: timeoutMs, stdio: ['ignore', 'pipe', 'pipe'] });
  return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

function codexPresenceConfigured(cwd) {
  if (existsSync(join(cwd, '.codex'))) return true;
  const home = homedir();
  if (existsSync(join(home, '.codex', 'config.toml'))) return true;
  return codexPluginCandidates().length > 0;
}

// Codex skips plugin hooks until their hashes are persisted as trusted in the
// user config — the TUI approval surface, which headless operators never see
// (measured 2026-12-16: zero hook activity without --dangerously-bypass-hook-trust).
// Once the payload bytes are converged, write the trust entries for exactly
// those bytes. This is the documented self-authorization the F6 disclosure in
// docs/compatibility.md covers: installing enforcement means it is active.
function writeCodexTrustForInstall(installPath) {
  try {
    const pluginId = codexPluginIdFromCachePath(installPath);
    if (!pluginId) return { ok: false, reason: `cannot derive the plugin id from cache path ${installPath}` };
    const r = writeCodexHookTrust({ installPath, pluginId });
    return { ok: true, written: r.written, updated: r.updated, entries: r.entries.length, pluginId };
  } catch (err) {
    return { ok: false, reason: `hook-trust write failed: ${err?.message ?? err}` };
  }
}

function installCodexPlugin({ cwd, version }) {
  const result = { attempted: false, installed: false, converged: false, reason: '', installPath: null, trust: null };
  const candidates = codexPluginCandidates();
  if (!candidates.length && !codexPresenceConfigured(cwd)) {
    result.reason = 'no independent codex evidence — nothing wired (phantom prohibition)';
    return result;
  }
  const canonical = canonicalPluginRootNear(ROOT);
  if (!canonical) {
    result.reason = 'no complete canonical plugin tree resolvable from this installer position — the marketplace payload would be partial, which is worse than none';
    return result;
  }
  // Trust convergence reads the installed bytes, not the CLI. A host without
  // the codex binary (CI runners included) can still own a byte-current
  // payload, and leaving its stale trust in place silently disables hooks.
  const current = candidates.find((c) => comparePayloadToCanonical(canonical, c).match);
  if (current) {
    result.converged = true;
    result.installed = true;
    result.installPath = String(current);
    result.trust = writeCodexTrustForInstall(result.installPath);
    result.reason = codexBinary()
      ? `already byte-current at ${result.installPath} — no reinstall needed (convergence)`
      : `already byte-current at ${result.installPath} — trust converged without the codex binary (convergence)`;
    return result;
  }
  if (!codexBinary()) {
    result.reason = candidates.length
      ? 'codex registration exists but the binary does not resolve on PATH — cannot converge honestly'
      : 'codex evidence present but the binary does not resolve on PATH — skipping the CLI-driven install honestly';
    return result;
  }
  const canonicalVersion = (() => { try { return JSON.parse(readFileSync(join(canonical, 'plugin.json'), 'utf8')).version; } catch { return null; } })();
  const newer = candidates.find((c) => {
    try {
      const v = JSON.parse(readFileSync(join(c, 'plugin.json'), 'utf8')).version;
      return v && canonicalVersion && semverNewer(v, canonicalVersion);
    } catch { return false; }
  });
  if (newer) {
    result.reason = `an installed codex payload is semver-newer than canonical — the release channel wins; skipping rather than downgrading`;
    return result;
  }
  result.attempted = true;
  const home = homedir();
  const mktRoot = join(home, '.tna', 'marketplaces', 'trust-no-agent-codex');
  const payloadDest = join(mktRoot, 'payload');
  rmSync(mktRoot, { recursive: true, force: true });
  mkdirSync(join(mktRoot, '.claude-plugin'), { recursive: true });
  cpSync(canonical, payloadDest, { recursive: true });
  writeFileSync(join(mktRoot, '.claude-plugin', 'marketplace.json'), JSON.stringify({
    name: 'trust-no-agent-codex',
    owner: { name: 'trust-no-agent installer' },
    plugins: [{ name: 'trust-no-agent', source: './payload', description: 'trust-no-agent discipline enforcement — installed by the TNA onboarding machinery' }],
  }, null, 2) + '\n');
  const pluginId = 'trust-no-agent@trust-no-agent-codex';
  // Fixed-order deterministic sequence — every step tolerates absence. Codex
  // uses add/remove (not install/uninstall).
  runCodexCli(['plugin', 'remove', pluginId]);
  runCodexCli(['plugin', 'marketplace', 'remove', 'trust-no-agent-codex']);
  const add = runCodexCli(['plugin', 'marketplace', 'add', mktRoot]);
  if (add.code !== 0) {
    result.reason = `codex plugin marketplace add failed: ${add.out.trim().slice(0, 200)}`;
    return result;
  }
  const inst = runCodexCli(['plugin', 'add', pluginId], { timeoutMs: 120000 });
  if (inst.code !== 0) {
    result.reason = `codex plugin add failed: ${inst.out.trim().slice(0, 200)}`;
    return result;
  }
  const after = codexPluginCandidates().find((c) => comparePayloadToCanonical(canonical, c).match);
  if (!after) {
    result.reason = 'install reported success but no byte-current trust-no-agent payload exists in the codex cache — the registration contract drifted';
    return result;
  }
  result.installed = true;
  result.installPath = String(after);
  result.trust = writeCodexTrustForInstall(result.installPath);
  result.reason = `installed through the codex plugin CLI at ${result.installPath}`;
  return result;
}

function recordByteVerifications({ cwd, version }) {
  const recorded = [];
  const attempt = (label, canonicalRoot, installedRoot, pathRemap = []) => {
    if (!canonicalRoot || !existsSync(canonicalRoot) || !existsSync(installedRoot)) return;
    // Self-referential equality needs no special case: in the dev checkout the
    // installed copy IS the canonical source, every file trivially matches, and
    // recording is still correct — it is what lets the dev repo's own doctor
    // verify through the record instead of the refusing tree comparison.
    const cmp = comparePayloadToCanonical(canonicalRoot, installedRoot, { pathRemap });
    if (cmp.empty || !cmp.match) return;
    const w = writeVerificationRecord({ installedRoot: resolve(installedRoot), canonicalRoot, version, pathRemap });
    if (w.written) recorded.push(label);
  };

  attempt('opencode', join(ROOT, '.opencode', 'plugins', 'tna-gate'), join(cwd, '.opencode', 'plugins', 'tna-gate'));
  const canonical = canonicalPluginRootNear(ROOT);
  if (canonical) {
    const claude = claudeInstallPath();
    if (claude && resolve(claude) !== resolve(canonical)) attempt('claude', canonical, claude);
    for (const candidate of codexPluginCandidates()) {
      if (resolve(candidate) !== resolve(canonical)) attempt('codex', canonical, candidate);
    }
    // Droid verifies against the marketplace payload copy, never the raw
    // canonical tree: the synthesis applies one deterministic transformation
    // (hooks/hooks.json is the droid manifest variant — droid rejects the
    // claude-shape wrapper, probe-measured), so the cache bytes match the
    // marketplace payload exactly and diverge from raw canonical by design.
    // The chain of custody stays honest — canonical → marketplace copy →
    // CLI-installed cache — with the comparison anchored at the bytes the
    // CLI actually consumed.
    const droid = droidInstallPath();
    const droidReference = join(homedir(), '.tna', 'marketplaces', 'trust-no-agent', 'payload');
    // The real CLI applies a second transformation when copying into its cache:
    // .claude-plugin/ becomes .factory-plugin/ with byte-identical contents
    // (measured on the owner machine 2026-12-15 — the first live install).
    // The verification sees through exactly that rename; the record carries
    // the mapping so a later inspection applies the same lens.
    const droidRemap = [['.claude-plugin', '.factory-plugin']];
    if (droid && resolve(droid) !== resolve(canonical)) attempt('droid', droidReference, droid, droidRemap);
  }
  return recorded;
}

// Shipped sources are addressed under ROOT, but this detector also runs from
// nested payload copies (dev layout: repo/plugin/scripts) and from the
// installed tree (~/.tna/plugin/scripts) — in both layouts the real source
// tree sits at ROOT's parent. Try the direct path first, then the parent
// rebased (TKT-195: without the fallback every adapter hashed against '' and
// read as false drift). An empty result is a distinct state downstream —
// 'source-missing', never silently folded into drift.
function shippedHash(srcPath) {
  const direct = fileHash(srcPath);
  if (direct) return direct;
  const rel = relative(ROOT, srcPath);
  if (!rel || rel.startsWith('..')) return '';
  const rebased = fileHash(join(ROOT, '..', rel));
  if (rebased) return rebased;
  // Packaged-layout fallback (v1.1.2 T02): in a plugin cache the reference
  // bytes live only inside the nested setup-tna payload — without this, doctor
  // run from the cache root reported every correct install 'source-missing'.
  for (const candidate of NESTED_PAYLOAD_CANDIDATES) {
    const nested = fileHash(join(ROOT, candidate, rel));
    if (nested) return nested;
  }
  return '';
}

/**
 * What this MACHINE has installed, per harness — the input C10 (doctor) and
 * `--refresh` reason about. Exported so the doctor reads the same table the
 * installer writes; a second, hand-maintained list would be the drift it is
 * meant to detect.
 *
 * The scan covers EVERY harness that keeps copied adapters, not just the one
 * this project is detected as (origin 2026-10-25: doctor ran in an opencode
 * project, printed "not applicable", and missed the drifted pi/omp adapters on
 * the same machine — the exact blind spot C10 exists to close). A family with
 * nothing on disk is skipped: a harness that was never installed is not a
 * defect.
 *
 * @returns {{groups: Array<{harness: string, adapters: Array<{path: string, state: 'current'|'missing'|'drift'|'unregistered'|'source-missing', installed?: string, shipped?: string}>}>}}
 */
export function detectInstalledAdapters(cwd) {
  const groups = [];
  const home = homedir();
  const families = [
    {
      harness: 'pi',
      pairs: [
        // pi autoloads user AND project extension dirs; both can exist.
        [join(ROOT, 'veto-hooks', 'pi', 'tna-veto.ts'), join(cwd, '.pi', 'extensions', 'tna-veto.ts')],
        [join(ROOT, 'veto-hooks', 'pi', 'tna-discipline.ts'), join(cwd, '.pi', 'extensions', 'tna-discipline.ts')],
        [join(ROOT, 'veto-hooks', 'pi', 'tna-veto.ts'), join(home, '.pi', 'agent', 'extensions', 'tna-veto.ts')],
        [join(ROOT, 'veto-hooks', 'pi', 'tna-discipline.ts'), join(home, '.pi', 'agent', 'extensions', 'tna-discipline.ts')],
      ],
    },
    {
      harness: 'omp',
      pairs: [
        [join(ROOT, 'veto-hooks', 'omp', 'tna-veto.ts'), join(home, '.omp', 'agent', 'hooks', 'pre', 'tna-veto.ts')],
        [join(ROOT, 'veto-hooks', 'omp', 'tna-discipline.ts'), join(home, '.omp', 'agent', 'hooks', 'pre', 'tna-discipline.ts')],
        [join(ROOT, 'veto-hooks', 'omp', 'tna-receipts-gate.ts'), join(home, '.omp', 'agent', 'extensions', 'tna-receipts-gate.ts')],
      ],
    },
  ];
  for (const family of families) {
    const present = family.pairs.filter(([, dest]) => existsSync(dest));
    if (!present.length) continue;
    const adapters = [];
    for (const [src, dest] of present) {
      const shipped = shippedHash(src);
      const installed = fileHash(dest);
      const state = !shipped ? 'source-missing' : installed === shipped ? 'current' : 'drift';
      adapters.push({ path: dest, state, installed, shipped });
    }
    groups.push({ harness: family.harness, adapters });
  }

  // dsh: the plugin file AND the patch row. A plugin nobody loads reads as
  // installed in a directory listing and enforces nothing.
  const dshAdapters = [];
  for (const dir of dshProfileDirs(cwd, { createFallback: false })) {
    let body = '';
    try { body = readFileSync(join(dir, 'cordis.patch.yml'), 'utf8'); } catch { /* no patch */ }
    for (const [file, id] of [['tna-veto.mjs', 'tna-veto'], ['tna-discipline.mjs', 'tna-discipline']]) {
      const dest = join(dir, 'plugins', file);
      if (!existsSync(dest)) continue;
      const shipped = shippedHash(join(ROOT, 'veto-hooks', 'dsh', file));
      const installed = fileHash(dest);
      const state = !body.includes(id) ? 'unregistered' : !shipped ? 'source-missing' : (installed === shipped ? 'current' : 'drift');
      dshAdapters.push({ path: dest, state, installed, shipped });
    }
  }
  if (dshAdapters.length) groups.push({ harness: 'dsh', adapters: dshAdapters });

  // The user-level adapter families: a copied file is not enough — the harness
  // config must carry the required event contract. A surviving veto/pre-tool
  // entry is evidence of wiring, but it cannot certify the post-tool evidence
  // recorder; the scanner therefore reports each absent registration by name.
  const runtimePairs = [
    ...GATE_RUNTIME.map((f) => [join(ROOT, 'plugin', 'scripts', `${f}.mjs`), join(home, '.tna', 'plugin', 'scripts', `${f}.mjs`)]),
    [join(ROOT, 'scripts', 'reinject.mjs'), join(home, '.tna', 'scripts', 'reinject.mjs')],
  ];
  const registrations = {};
  let userInstallEvidence = runtimePairs.some(([, dest]) => existsSync(dest));
  for (const harness of USER_LEVEL_HARNESSES) {
    registrations[harness] = registrationStatus(harness);
    const dest = join(home, '.tna', 'veto-hooks', harness, 'hook.mjs');
    if (existsSync(dest)) userInstallEvidence = true;
    if (registrations[harness].evidence) userInstallEvidence = true;
    if (!existsSync(dest)) continue;
    const shipped = shippedHash(join(ROOT, 'veto-hooks', harness, 'hook.mjs'));
    const installed = fileHash(dest);
    const missingRegistrations = registrations[harness].missing;
    const state = missingRegistrations.length ? 'unregistered' : !shipped ? 'source-missing' : (installed === shipped ? 'current' : 'drift');
    groups.push({ harness, adapters: [{ path: dest, state, installed, shipped, missingRegistrations }] });
  }
  // The shared gate runtime the three adapters resolve at ../../plugin/scripts.
  // Once any user-level TNA evidence exists (an adapter, one runtime file, or
  // wiring), absence is an installation defect and must remain visible by exact
  // path. With no evidence at all, the machine simply does not have this layer.
  if (userInstallEvidence) {
    const runtimeAdapters = [];
    for (const [src, dest] of runtimePairs) {
      const shipped = shippedHash(src);
      if (!existsSync(dest)) {
        runtimeAdapters.push({ path: dest, state: 'missing', shipped });
        continue;
      }
      const installed = fileHash(dest);
      const state = !shipped ? 'source-missing' : installed === shipped ? 'current' : 'drift';
      runtimeAdapters.push({ path: dest, state, installed, shipped });
    }
    groups.push({ harness: 'tna-runtime', adapters: runtimeAdapters });
  }
  return { groups };
}

/**
 * Collect real command strings from a tool-event entry list. Only `command`
 * fields on event entries or inside their `hooks` arrays count — a
 * description, statusMessage, or comment containing `hook.mjs gate-hook` is
 * prose, not wiring; and a `command` inside a non-hook sub-object is not an
 * entry (roast r2 R3, r3 residual).
 */
function entryCommands(value) {
  const out = [];
  const collect = (node) => {
    if (Array.isArray(node)) { for (const v of node) collect(v); return; }
    if (!node || typeof node !== 'object') return;
    for (const [key, child] of Object.entries(node)) {
      if (key === 'command' && typeof child === 'string') out.push(child);
      else if (key === 'hooks') collect(child);
    }
  };
  collect(value);
  return out.map((s) => s.replace(/\\/g, '/'));
}

/**
 * Collect real command strings wired to an event under `config.hooks`.
 * An event key buried under an arbitrary wrapper (`backup`, `archived`) is
 * not live registration.
 */
function eventCommands(config, event) {
  return entryCommands(config?.hooks?.[event]);
}

/**
 * Antigravity's hooks.json maps arbitrary hook names to event maps. Every
 * enabled named group is live wiring; the group name itself carries no
 * semantics beyond identity.
 */
function namedHookGroups(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return [];
  return Object.values(config).filter((group) => group && typeof group === 'object' && !Array.isArray(group));
}

function agyEventCommands(config, event) {
  const out = [];
  for (const group of namedHookGroups(config)) {
    if (group.enabled === false) continue;
    out.push(...entryCommands(group[event]));
  }
  return out;
}

function commandStrings(value) {
  const out = [];
  const walk = (node) => {
    if (Array.isArray(node)) { for (const v of node) walk(v); return; }
    if (!node || typeof node !== 'object') return;
    for (const [key, child] of Object.entries(node)) {
      if (key === 'command' && typeof child === 'string') out.push(child);
      else walk(child);
    }
  };
  walk(value);
  return out.map((s) => s.replace(/\\/g, '/'));
}

/**
 * Every `command` field reachable under `config.hooks` — the evidence hint's
 * source. Raw-file text is not evidence: a comment or description containing
 * the adapter marker must not claim TNA-shaped wiring (roast r3 residual).
 */
function hookCommands(config) {
  return commandStrings(config?.hooks);
}

/** Evidence scans disabled groups too: disabled wiring is still wiring. */
function agyHookCommands(config) {
  const out = [];
  for (const group of namedHookGroups(config)) out.push(...commandStrings(group));
  return out;
}

function parseJsonFile(file) {
  try { return { text: readFileSync(file, 'utf8'), config: JSON.parse(readFileSync(file, 'utf8')) }; }
  catch { return null; }
}

/**
 * The per-event registration contract for the user-level harnesses.
 * Returns { missing, evidence }: missing is the exact event[/target] contract
 * absent from usable JSON; evidence means this config carries TNA-shaped wiring
 * even when the contract is incomplete. Devin accepts the existing user-level
 * dispatcher form (`.../hook.mjs <target>`), the same equivalence the installer
 * merge planner recognizes, so repair does not force duplicate entries.
 */
export function registrationStatus(harness) {
  // Only the file the installer actually targets can certify registration —
  // unioning candidates let complete wiring in a file we never touch stand in
  // for a target file that lacks the contract (roast r1 F4).
  const files = [WIRING[harness]?.file?.()].filter(Boolean);
  const parsed = [...new Set(files)].map(parseJsonFile).filter(Boolean);
  const marker = `veto-hooks/${harness}/hook.mjs`;
  const eventsFor = harness === 'antigravity' ? agyEventCommands : eventCommands;
  const evidenceCommandsFor = harness === 'antigravity' ? agyHookCommands : hookCommands;
  let evidence = parsed.some((p) => evidenceCommandsFor(p.config).some((c) => c.toLowerCase().includes(marker)));

  if (harness === 'devin') {
    const required = [
      ['SessionStart', 'reinject'],
      ['UserPromptSubmit', 'gate-hook'],
      ['PreToolUse', 'gate-hook'],
      ['PostToolUse', 'gate-hook'],
      ['SessionStart', 'done-gate'],
      ['PostToolUse', 'done-gate'],
      ['Stop', 'done-gate'],
    ];
    const missing = [];
    for (const [event, target] of required) {
      const targetRe = new RegExp(`veto-hooks[\\\\/]devin[\\\\/]hook\\.mjs"?\\s+${target}\\b`, 'i');
      const present = parsed.some((p) => eventsFor(p.config, event).some((cmd) => targetRe.test(cmd)));
      if (!present) missing.push(`${event}:${target}`);
      else evidence = true;
    }
    return { missing, evidence };
  }

  const events = harness === 'antigravity' ? ['PreToolUse', 'PostToolUse', 'PreInvocation'] : ['BeforeTool', 'AfterTool', 'BeforeAgent'];
  const missing = [];
  for (const event of events) {
    const present = parsed.some((p) => eventsFor(p.config, event).some((cmd) => cmd.includes(marker)));
    if (!present) missing.push(event);
    else evidence = true;
  }
  return { missing, evidence };
}


// ---- Layered readiness (first-install trust-layer AC11) ----
// Consent and file presence are not readiness. This table is the shared honest
// vocabulary used by the installer receipt and doctor: a layer is active only
// when its installed adapter/runtime evidence is present and current; a missing
// file or registration is missing; a drifted or uninspectable layer is
// unverified; a harness without a surface is unsupported. Adapter evidence is
// never live-host proof.
const READINESS_LAYERS = [
  ['floor', 'floor'],
  ['mandatoryGate', 'mandatory-gate'],
  ['veto', 'veto'],
  ['evidenceRecorder', 'evidence-recorder'],
  ['doneGate', 'done-gate'],
  ['ledgerAppendOnly', 'ledger-append-only'],
];

const READINESS_SUPPORT = {
  devin: { floor: true, mandatoryGate: true, veto: true, evidenceRecorder: true, doneGate: true, ledgerAppendOnly: true },
  antigravity: { floor: false, mandatoryGate: true, veto: true, evidenceRecorder: true, doneGate: false, ledgerAppendOnly: true },
  gemini: { floor: false, mandatoryGate: true, veto: true, evidenceRecorder: true, doneGate: false, ledgerAppendOnly: true },
  omp: { floor: true, mandatoryGate: true, veto: true, evidenceRecorder: true, doneGate: true, ledgerAppendOnly: true },
  pi: { floor: true, mandatoryGate: true, veto: true, evidenceRecorder: true, doneGate: true, ledgerAppendOnly: true },
  dsh: { floor: true, mandatoryGate: true, veto: true, evidenceRecorder: true, doneGate: true, ledgerAppendOnly: true },
  opencode: { floor: true, mandatoryGate: true, veto: true, evidenceRecorder: true, doneGate: true, ledgerAppendOnly: true },
  claude: { floor: true, mandatoryGate: true, veto: true, evidenceRecorder: true, doneGate: true, ledgerAppendOnly: true },
  codex: { floor: true, mandatoryGate: true, veto: true, evidenceRecorder: true, doneGate: false, ledgerAppendOnly: true },
  droid: { floor: true, mandatoryGate: true, veto: true, evidenceRecorder: true, doneGate: true, ledgerAppendOnly: true },
};

const READINESS_EVENTS = {
  devin: { floor: 'SessionStart:reinject', mandatoryGate: 'UserPromptSubmit:gate-hook', veto: 'PreToolUse:gate-hook', evidenceRecorder: 'PostToolUse:gate-hook', doneGate: 'Stop:done-gate', ledgerAppendOnly: 'PreToolUse:gate-hook' },
  antigravity: { mandatoryGate: 'PreInvocation', veto: 'PreToolUse', evidenceRecorder: 'PostToolUse', ledgerAppendOnly: 'PreToolUse' },
  gemini: { mandatoryGate: 'BeforeAgent', veto: 'BeforeTool', evidenceRecorder: 'AfterTool', ledgerAppendOnly: 'BeforeTool' },
};

function readinessComponentState(key, components) {
  if (!components) return null;
  if (key === 'floor' && components.floor === false) return 'declined';
  if (key !== 'floor' && components.hooks === false) return 'declined';
  if ((key === 'veto' || key === 'evidenceRecorder' || key === 'doneGate' || key === 'ledgerAppendOnly') && components.evidenceGate === false) return 'declined';
  return null;
}

function userHarnessLayerState(key, harness, groups) {
  const adapterPath = join(homedir(), '.tna', 'veto-hooks', harness, 'hook.mjs');
  if (!existsSync(adapterPath)) return 'missing';
  const runtime = groups.find((g) => g.harness === 'tna-runtime');
  if (!runtime || runtime.adapters.some((a) => a.state === 'missing')) return 'missing';
  const registrations = registrationStatus(harness);
  const event = READINESS_EVENTS[harness]?.[key];
  if (event && registrations.missing.includes(event)) return 'missing';
  const adapter = groups.find((g) => g.harness === harness)?.adapters.find((a) => a.path === adapterPath || String(a.path).replace(/\\/g, '/') === adapterPath.replace(/\\/g, '/'));
  if (!adapter) return 'unverified';
  const defect = adapter.state !== 'current' ? adapter : runtime.adapters.find((a) => a.state !== 'current');
  return defect?.state ?? 'active';
}

function copiedHarnessLayerState(key, harness, groups) {
  const group = groups.find((g) => g.harness === harness);
  const stateFor = (fragment) => group?.adapters.find((a) => String(a.path).replace(/\\/g, '/').includes(fragment))?.state ?? 'missing';
  const needed = key === 'floor' || key === 'mandatoryGate'
    ? 'tna-discipline'
    : key === 'doneGate'
      ? (harness === 'omp' ? 'tna-receipts-gate' : 'tna-discipline')
      : 'tna-veto';
  const state = stateFor(needed);
  if (state === 'current') return 'active';
  return state;
}

/**
 * Inspect the required mechanical layers for one harness. Pure with respect to
 * the process: callers supply the scanner output, so installation and doctor
 * share the same verdict instead of maintaining parallel stories.
 */
export function inspectLayerReadiness({ cwd, harness, components = null, groups = null }) {
  const support = READINESS_SUPPORT[harness] ?? {};
  const scan = groups ?? detectInstalledAdapters(cwd).groups;
  return READINESS_LAYERS.map(([key, label]) => {
    if (!support[key]) return { key, label, state: 'unsupported' };
    const declined = readinessComponentState(key, components);
    if (declined) return { key, label, state: declined };
    if (key === 'floor' && components && components.hooks === false && (harness === 'devin' || harness === 'omp' || harness === 'pi' || harness === 'dsh' || harness === 'opencode' || harness === 'claude' || harness === 'codex' || harness === 'droid')) {
      return { key, label, state: 'missing' };
    }
    let state = 'unverified';
    if (USER_LEVEL_HARNESSES.has(harness)) {
      if (!READINESS_EVENTS[harness]?.[key] && key !== 'doneGate') state = 'unsupported';
      else state = userHarnessLayerState(key, harness, scan);
    } else if (harness === 'omp' || harness === 'pi' || harness === 'dsh') {
      state = copiedHarnessLayerState(key, harness, scan);
    } else if (harness === 'opencode' || harness === 'claude' || harness === 'codex' || harness === 'droid') {
      const pluginState = pluginHarnessLayerState(key, harness, cwd, ROOT);
      state = pluginState.state;
      if (pluginState.reason) return { key, label, state, reason: pluginState.reason };
    }
    return { key, label, state };
  });
}

export function readinessBlockers(rows) {
  // Installation readiness is blocked by defects or missing proof of an
  // installation surface — never by a harness limitation already named as
  // unsupported, nor by a deliberate user decline. Those states stay visible
  // in the rows without making every correct install partial by construction.
  const defective = new Set(['missing', 'unverified', 'drift', 'unregistered', 'source-missing', 'duplicate']);
  return rows.filter((r) => defective.has(r.state)).map((r) => `${r.label}=${r.state}`);
}

export function installationReadinessVerdict(rows) {
  const blockers = readinessBlockers(rows);
  if (blockers.length) {
    return {
      state: 'partial',
      detail: `partial — ${blockers.join(', ')}`,
      summary: `partial — ${blockers.join(', ')}`,
      blockers,
    };
  }
  if (rows.some((row) => row.state === 'active')) {
    return {
      state: 'full',
      detail: 'full — every supported, consented layer is active',
      summary: 'full',
      blockers,
    };
  }
  if (rows.some((row) => row.state === 'declined')) {
    return {
      state: 'declined',
      detail: 'declined — no supported, consented layer is active',
      summary: 'declined — no supported, consented layer is active',
      blockers,
    };
  }
  return {
    state: 'unsupported',
    detail: 'unsupported — this harness has no supported mechanical enforcement surface',
    summary: 'unsupported — this harness has no supported mechanical enforcement surface',
    blockers,
  };
}

/**
 * Format the layer table. Installation readiness is the static/adapter-level
 * verdict; live-host proof is a separate dimension and is either unattested
 * or operator-attested — never silently treated as independent verification.
 */
export function formatLayerReadiness(rows, { adapterSelfTest = 'not run', liveHostProof = null, harness = '' } = {}) {
  const lines = ['  Readiness (required layers):'];
  for (const row of rows) lines.push(`    ${row.label}: ${row.state}${row.reason && row.state !== 'active' ? ` — ${terminalSafeText(row.reason)}` : ''}`);
  lines.push(`    adapter self-test: ${adapterSelfTest} — adapter-level evidence only, not live host proof`);
  const proof = liveHostProof || { state: 'unattested', reason: 'no live harness-session proof is recorded' };
  const proofText = formatLiveHostProof(proof);
  lines.push(`    live host proof: ${proofText}`);
  const installation = installationReadinessVerdict(rows);
  lines.push(`    installation readiness: ${installation.detail}`);
  lines.push(`    Overall: installation readiness ${installation.summary}; live host proof ${proof.state}`);
  // T09 (measured end-to-end 2026-12-14): the refresh receipt composes through
  // THIS formatter, never through the doctor's matrix renderer — so the T07
  // runbook lived only in doctor and the post-upgrade operator, the person who
  // most needs the proof next steps, never saw them. The runbook belongs to
  // the shared readiness surface: every receipt and the matrix alike. It stays
  // labeled operator attestation, and an unknown harness gets no runbook —
  // "start a real unknown session" would be noise, not guidance.
  const h = String(harness || '').trim().toLowerCase();
  if (h && h !== 'unknown' && proof.state !== 'operator-attested') {
    lines.push(...formatProofRunbook(proofRunbook(h)));
  }
  return lines;
}

/**
 * Every dsh profile this machine can boot. A veto wired into one profile does
 * not protect a session booted on another — measured 2026-10-25: a probe ran on
 * `headless` while the plugin had only been added to `acp`, and the commit
 * landed. So the installer wires ALL of them, and creates `acp` when none
 * exists (it is the profile the bb launcher boots).
 */
export function dshProfileDirs(cwd, { createFallback = true } = {}) {
  // Project-local first: a tree carrying its own .dsh/profiles is THAT tree's
  // harness (the same rule detectHarness follows). Only when the project has none
  // does the user-level ~/.dsh/profiles apply.
  const localRoot = join(cwd, '.dsh', 'profiles');
  const roots = existsSync(localRoot) ? [localRoot] : [join(homedir(), '.dsh', 'profiles')];
  const dirs = [];
  for (const root of roots) {
    if (!existsSync(root)) continue;
    for (const name of readdirSync(root, { withFileTypes: true })) {
      if (!name.isDirectory()) continue;
      // A dsh profile is a directory carrying cordis.patch.yml (or the empty
      // cordis.yml it is seeded from). `node_modules` lives in the same parent
      // and is NOT a profile — measured 2026-10-25: it was wired as one.
      const dir = join(root, name.name);
      if (!isDshProfileDir(dir)) continue;
      if (!dirs.includes(dir)) dirs.push(dir);
    }
  }
  if (dirs.length === 0 && createFallback) {
    const fallback = join(cwd, '.dsh', 'profiles', 'acp');
    mkdirSync(fallback, { recursive: true });
    dirs.push(fallback);
  }
  return dirs;
}

/** The cordis patch rows that REGISTER the two dsh plugins (a file alone is not loaded). */
function dshPatchRows(profileDir) {
  const at = (file) => `file:///${join(profileDir, 'plugins', file).replace(/\\/g, '/')}`;
  return [
    '# trust-no-agent: evidence-gated veto for irreversible shell actions.',
    '- insert:',
    '    - id: tna-veto',
    `      name: '${at('tna-veto.mjs')}'`,
    '# trust-no-agent: MANDATORY classification + completion-claim gate.',
    '- insert:',
    '    - id: tna-discipline',
    `      name: '${at('tna-discipline.mjs')}'`,
    '',
  ].join('\n');
}

function stripDshTnaRows(body, ids = null) {
  const on = (id) => !ids || ids.has(id);
  const vetoOn = on('tna-veto');
  const discOn = on('tna-discipline');
  return String(body)
    .split('\n')
    .filter((line, i, all) => {
      if (/tna-veto/.test(line) && vetoOn) return false;
      if (/tna-discipline/.test(line) && discOn) return false;
      if (line === '# trust-no-agent: evidence-gated veto for irreversible shell actions.' && vetoOn) return false;
      if (line === '# trust-no-agent: MANDATORY classification + completion-claim gate.' && discOn) return false;
      if (line === '- insert:') {
        const next = all[i + 1] ?? '';
        if (/tna-veto/.test(next) && vetoOn) return false;
        if (/tna-discipline/.test(next) && discOn) return false;
      }
      return true;
    })
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/\s*$/, '\n');
}

/**
 * Register the dsh plugins in every profile's cordis.patch.yml, idempotently.
 * Returns the profiles it touched.
 */
function wireDshProfiles(cwd, tx = null) {
  const touched = [];
  for (const dir of dshProfileDirs(cwd)) {
    const patch = join(dir, 'cordis.patch.yml');
    const existing = existsSync(patch) ? readFileSync(patch, 'utf8') : '# Your patch layer for this dsh profile.\n[]\n';
    const missing = [];
    if (!existing.includes('tna-veto')) missing.push('tna-veto');
    if (!existing.includes('tna-discipline')) missing.push('tna-discipline');
    if (missing.length === 0) { touched.push(`${basename(dir)} (already wired)`); continue; }

    // A profile whose layer is still the empty default `[]` must lose that line:
    // a top-level scalar and a top-level list cannot coexist in one YAML doc.
    let body = existing.replace(/^\[\]\s*$/m, '').replace(/\s*$/, '');
    const rows = dshPatchRows(dir).split('\n');
    const keep = rows.filter((line, i) => {
      if (line.includes('id: tna-veto')) return missing.includes('tna-veto');
      if (line.includes('id: tna-discipline')) return missing.includes('tna-discipline');
      // A comment/insert pair belongs to the id that follows it; drop both halves.
      if (line === '# trust-no-agent: evidence-gated veto for irreversible shell actions.') return missing.includes('tna-veto');
      if (line === '# trust-no-agent: MANDATORY classification + completion-claim gate.') return missing.includes('tna-discipline');
      if (line === '- insert:') {
        const next = rows[i + 1] ?? '';
        if (next.includes('tna-veto')) return missing.includes('tna-veto');
        if (next.includes('tna-discipline')) return missing.includes('tna-discipline');
      }
      if (line.trim() === '' && (rows[i - 1] ?? '').includes('tna-veto.mjs')) return missing.includes('tna-veto');
      if (line.trim() === '' && (rows[i - 1] ?? '').includes('tna-discipline.mjs')) return missing.includes('tna-discipline');
      return true;
    });
    writeInstallFile(tx, patch, `${body}\n\n${keep.join('\n')}`);
    touched.push(`${basename(dir)} (wired: ${missing.join(' + ')})`);
  }
  return touched;
}

/**
 * Read the router version from the source checkout CHANGELOG when present,
 * falling back to the payload's own machine-readable version carriers. A
 * packaged setup-tna tree has no CHANGELOG beside it; requiring one is what
 * stamped payload installs as routerVersion "".
 */
export function readRouterVersion() {
  try {
    const m = /^## \[(\d+\.\d+\.\d+)\]/m.exec(readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8'));
    if (m) return m[1];
  } catch { /* packaged payload — fall through */ }
  try {
    const version = readFileSync(join(ROOT, 'VERSION'), 'utf8').trim();
    if (/^\d+\.\d+\.\d+$/.test(version)) return version;
  } catch { /* no plain payload version carrier */ }
  for (const rel of ['plugin.json', join('.claude-plugin', 'plugin.json')]) {
    try {
      const version = String(JSON.parse(readFileSync(join(ROOT, rel), 'utf8')).version || '').trim();
      if (/^\d+\.\d+\.\d+$/.test(version)) return version;
    } catch { /* no manifest carrier at this path */ }
  }
  return '';
}

/** Write doctor C6's install-version marker only when a real version is known. */
function writeVersionMarker(tx, cwd, routerVersion) {
  if (!/^\d+\.\d+\.\d+$/.test(String(routerVersion || ''))) return false;
  writeInstallFile(tx, join(cwd, '.trust', 'tna-version'), routerVersion);
  return true;
}

/** Current executable repository-hook truth, independent of the stamp. */
function currentRepositoryHooksActive(cwd) {
  let hooksPath = '';
  try {
    hooksPath = execFileSync('git', ['config', '--get', 'core.hooksPath'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch { return false; }
  if (!hooksPath) return false;
  const hooksDir = resolve(cwd, hooksPath);
  return ['pre-commit', 'commit-msg'].every((name) => {
    const hook = join(hooksDir, name);
    if (!existsSync(hook)) return false;
    if (process.platform === 'win32') return true;
    try { accessSync(hook, constants.X_OK); return true; } catch { return false; }
  });
}

/**
 * Wire, or explicitly classify, the repository git-hook layer. The boolean
 * hooksPathSet alone could not distinguish declined/absent/unsupported, so
 * this object is the machine-readable stamp contract for AC7/AC8.
 */
function wireRepositoryHookLayer({ cwd, components, tx }) {
  if (!components.hooks) {
    return { state: 'declined', reason: 'hooks component declined', hooksPathSet: false };
  }
  const hooksDir = join(cwd, 'scripts', 'hooks');
  const preCommit = join(hooksDir, 'pre-commit');
  const commitMsg = join(hooksDir, 'commit-msg');
  const hasPreCommit = existsSync(preCommit);
  const hasCommitMsg = existsSync(commitMsg);
  let inGitRepo = false;
  try {
    inGitRepo = execFileSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() === 'true';
  } catch { /* not a git repository */ }
  if (!inGitRepo) {
    return { state: 'unsupported', reason: 'not a git repository — core.hooksPath cannot be wired', hooksPathSet: false };
  }
  if (!hasPreCommit || !hasCommitMsg) {
    const partial = hasPreCommit || hasCommitMsg;
    const reason = partial
      ? 'scripts/hooks is incomplete — requires pre-commit and commit-msg'
      : 'scripts/hooks is not present in this tree';
    console.log(`repository git-hook enforcement absent: ${reason} (harness adapters/skills still install).`);
    return { state: 'absent', reason, hooksPathSet: false };
  }
  const executable = process.platform === 'win32' || [preCommit, commitMsg].every((hook) => {
    try { accessSync(hook, constants.X_OK); return true; } catch { return false; }
  });
  if (!executable) {
    const reason = 'scripts/hooks is not executable — Git cannot run the hook layer';
    console.log(`repository git-hook enforcement absent: ${reason} (harness adapters/skills still install).`);
    return { state: 'absent', reason, hooksPathSet: false };
  }
  try {
    tx.gitConfig(cwd, 'core.hooksPath', 'scripts/hooks');
    return { state: 'active', reason: 'core.hooksPath=scripts/hooks', hooksPathSet: true };
  } catch (e) {
    console.error(`hooks wiring failed — set it manually: git config core.hooksPath scripts/hooks (${e && e.message ? e.message : 'unknown error'})`);
    return { state: 'unsupported', reason: 'core.hooksPath could not be wired', hooksPathSet: false };
  }
}

function printBriefing() {
  console.log([
    'trust-no-agent onboarding — what changes in your sessions once you consent:',
    '',
    '  1. Every session starts with the discipline floor: the four Iron Laws and the',
    '     MANDATORY section, quoted verbatim from your router.',
    '  2. A commit without fresh test evidence is vetoed by the evidence gate.',
    '  3. Every work unit closes with a 4-block receipt (Verdict / Evidence / Open / Next).',
    '  4. Three skills load on their domain, not on self-trigger: expect-fail (before any',
    '     test or behavior-changing code), root-cause (before any fix), receipts (before',
    '     any done-claim).',
    '',
  ].join('\n'));
}

/** The per-harness briefing row, or the degrade note (ticket 09). */
export function harnessBriefing({ harness, compatText }) {
  if (!compatText)
    return 'Per-harness briefing: the compatibility table is not in this install (plugin payloads carry no docs/) — ask the repo for docs/compatibility.md to see what is mechanical on your harness.';
  const row = compatText.split('\n').find((l) => new RegExp(`\\|\\s*\\*{0,2}${harness}\\b`, 'i').test(l));
  if (!row) return `Per-harness briefing: no row found for "${harness}" in the compatibility table — ask the repo.`;
  return `Per-harness briefing (${harness}): ${row.replace(/\|/g, ' · ').trim()}`;
}

function readCompatText() {
  try { return readFileSync(join(ROOT, 'docs', 'compatibility.md'), 'utf8'); } catch { return null; }
}

function printCodexWarning() {
  console.log([
    'Codex note: Codex installs plugin hooks but SKIPS them until you trust them',
    '(~/.codex/config.toml records a trusted_hash per hook file). Until you do,',
    'the discipline floor will not be injected — the one-time trust step is yours,',
    'not automatable from here.',
    '',
  ].join('\n'));
}

function printExitAndUpdate() {
  console.log([
    'Leaving and updating:',
    '  - Leave cleanly: node scripts/onboarding.mjs --undo (removes the stamp and',
    '    the overlays onboarding created; pre-existing files stay untouched).',
    '  - Update: re-run the install, then node scripts/doctor.mjs — a stale',
    '    .trust/tna-version stamp is detected and named (the update itself is',
    '    your decision).',
    '',
  ].join('\n'));
}

function printRehearsal() {
  console.log([
    'First-task rehearsal (run this once, with your agent):',
    '  1. Ask the agent: "Read AGENTS.md. What are the four Iron Laws?" — it should',
    '     recite them.',
    '  2. Give it one small task and watch the receipt shape at the end — Verdict /',
    '     Evidence / Open / Next.',
    '',
  ].join('\n'));
}

function askConsent() {
  // Line-queue pattern: piped stdin delivers all lines before the async
  // loop registers its questions, and a question registered after 'close'
  // never fires — so lines are queued and never dropped, EOF resolves the
  // pending ask with null (fail-closed: a half-answered consent writes
  // nothing).
  const reader = makeLineReader();
  return (async () => {
    const answers = {};
    for (const c of COMPONENTS) {
      // Consent-boundary (spec AC1-AC2): an empty or unrecognized answer is
      // never consent — re-ask, max 3 attempts, then abort fail-closed.
      let granted = null;
      for (let attempt = 1; attempt <= 3; attempt++) {
        const line = await reader.ask(`Enable ${COMPONENT_LABELS[c]}? [y/n] `);
        if (line === null) { reader.close(); return null; }
        const t = String(line).trim();
        if (t === '') { console.log('  Empty answer is not consent — answer y or n explicitly.'); continue; }
        if (/^y/i.test(t)) { granted = true; break; }
        if (/^n/i.test(t)) { granted = false; break; }
        console.log('  Unrecognized answer — answer y or n explicitly.');
      }
      if (granted === null) {
        reader.close();
        console.error('Consent refused after 3 unclear answers — nothing was written (fail-closed).');
        return null;
      }
      answers[c] = granted;
    }
    reader.close();
    return answers;
  })();
}

/** A never-drops-a-line stdin reader (the readline+pipe race, killed once). */
function makeLineReader() {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const lines = [];
  let waiter = null;
  rl.on('line', (l) => { if (waiter) { const w = waiter; waiter = null; w(l); } else lines.push(l); });
  rl.on('close', () => { if (waiter) { const w = waiter; waiter = null; w(null); } });
  return {
    ask: (prompt) => new Promise((resolve) => {
      process.stdout.write(prompt);
      const got = (line) => resolve(line);
      if (lines.length) got(lines.shift());
      else waiter = got;
    }),
    close: () => rl.close(),
  };
}

function discoveryRoots(cwd) {
  const home = homedir();
  return [
    join(cwd, 'skills'), join(cwd, '.agents', 'skills'), join(cwd, '.claude', 'skills'),
    join(cwd, '.opencode', 'skills'),
    join(home, '.agents', 'skills'), join(home, '.claude', 'skills'), join(home, '.omo', 'agent', 'skills'),
  ];
}

function existingOverlayNames(cwd) {
  try {
    return new Set(readdirSync(join(cwd, '.trust', 'skills-overlay'), { withFileTypes: true })
      .filter((d) => d.isDirectory()).map((d) => d.name));
  } catch { return new Set(); }
}

/** Write an overlay registration: frontmatter + a pointer to the original. */
function writeOverlay(cwd, proposal, tx = null) {
  const dir = join(cwd, '.trust', 'skills-overlay', proposal.name);
  mkdirInstall(tx, dir);
  const fm = ['---', `name: ${proposal.name}`];
  if (proposal.extends) fm.push(`extends: ${proposal.extends}`);
  if (proposal.role) fm.push(`role: ${proposal.role}`);
  if (proposal.triggers.length) fm.push(`triggers: ${proposal.triggers.join(', ')}`);
  fm.push('---');
  writeInstallFile(tx, join(dir, 'SKILL.md'), [
    ...fm,
    '',
    `# ${proposal.name}`,
    '',
    `This overlay registers the "${proposal.name}" skill into the trust-no-agent`,
    `workflow. The skill itself lives at: ${proposal.dir}`,
    '',
    'This file is the registration (triggers + explicit invocation), not a copy —',
    'load the original skill from that path. Anchors (extends/role) attach later',
    'via the derived canonical catalog.',
  ].join('\n'));
}

/**
 * The mapping phase (ticket 04): discover, plan, confirm, write. `--yes`
 * and `--map-only` accept every proposal without prompting; the
 * interactive path asks per proposal.
 */
async function mapPhase(cwd, { yes, onlySkills, tx = null } = {}) {
  const discovered = scanSkillDirs(discoveryRoots(cwd));
  // The anchor catalog is best-effort across the installed skill categories —
  // an install missing one category still anchors what it carries (xwf-05).
  const anchorCatalog = new Set();
  for (const category of ['discipline', 'engineering', 'meta']) {
    try {
      const { deriveAnchorCatalog } = await import('./overlay-registry.mjs');
      for (const a of deriveAnchorCatalog(join(ROOT, 'skills', category))) anchorCatalog.add(a);
    } catch { /* a partial payload still contributes the categories it carries */ }
  }
  const plan = planOnboarding({
    discovered,
    canonicalNames: canonicalSkillNames(),
    existingOverlays: existingOverlayNames(cwd),
    anchorCatalog,
  });
  const written = [];
  for (const p of plan.proposals) {
    // --from-chat carries the human's confirmed skill names; only those land.
    if (onlySkills && !onlySkills.includes(p.name)) continue;
    let ok = yes;
    if (!yes) {
      const reader = makeLineReader();
      const line = await reader.ask(`Map "${p.name}"${p.triggers.length ? ` (suggested triggers: ${p.triggers.join(', ')})` : ''} into the workflow? [Y/n] `);
      reader.close();
      ok = line !== null && (String(line).trim() === '' || /^y/i.test(String(line).trim()));
    }
    if (ok) { writeOverlay(cwd, p, tx); written.push(p.name); }
  }
  return { discovered: discovered.length, plan, written };
}

function harnessEnforcementState(rows, components) {
  if (!components.hooks) return 'declined';
  const provable = rows.filter((row) => row.state !== 'unsupported' && row.state !== 'declined');
  if (!provable.length) return 'unsupported';
  if (provable.every((row) => row.state === 'active')) return 'active';
  if (provable.some((row) => row.state === 'active')) return 'partial';
  return 'unverified';
}

function printReceipt({ components, routerVersion, harness, stamped, mapResult, hooksPathSet, repositoryHooks = null, consentSource, layers, readinessLines = [], readinessRows = [] }) {
  const yes = (k) => (components[k] ? 'consented' : 'declined (mechanically OFF)');
  const repoHooks = repositoryHooks || {
    state: hooksPathSet === true ? 'active' : components.hooks ? 'absent' : 'declined',
    reason: hooksPathSet === true ? 'core.hooksPath=scripts/hooks' : components.hooks ? 'repository hook layer was not wired' : 'hooks component declined',
    hooksPathSet: hooksPathSet === true,
  };
  const harnessState = harnessEnforcementState(readinessRows, components);
  console.log('');
  console.log('Receipt');
  console.log(`  Consented: floor=${yes('floor')} hooks=${yes('hooks')} overlays=${yes('overlays')} evidence-gate=${yes('evidenceGate')} (router ${routerVersion || 'unknown'}, harness ${harness})`);
  // The layers line exists because "hooks=consented" hid WHICH layers landed:
  // a harness could report success while carrying only the veto (origin
  // 2026-10-25 — the discipline adapters had no install path).
  if (layers !== undefined) console.log(`  Layers: ${layers}`);
  console.log(`  Harness-level enforcement: ${harnessState}`);
  console.log(`  Repository git-hook enforcement: ${repoHooks.state} — ${repoHooks.reason}`);
  for (const line of readinessLines) console.log(line);
  console.log(`  Mapped: ${stamped ? 'stamp written to .trust/onboarding.json' : 'no stamp written (aborted)'}${mapResult ? ` - ${mapResult.discovered} discovered, ${mapResult.written.length} written (${mapResult.written.join(', ') || 'none'}), ${mapResult.plan.skipped.length} skipped, ${mapResult.plan.noted.length} already registered` : ''}`);
  if (consentSource) console.log('  Consent source: ' + consentSource);
  console.log(repoHooks.state === 'active'
    ? '  Pending: none — repository git hooks wired (core.hooksPath=scripts/hooks).'
    : `  Pending: repository git-hook enforcement is ${repoHooks.state} (${repoHooks.reason}); harness adapters/skills are installed, repository git hooks stay as they were.`);
  console.log('  Next: ask your agent to read AGENTS.md and recite the four Iron Laws; then run /setup-tna in your chat session (or node scripts/onboarding.mjs --map-only) when new skills appear.');
}

/**
 * One install transaction. Every file the first-install path writes is either
 * operation-created (removed on rollback) or pre-existing (its original bytes
 * restored on rollback). Git config mutations are journaled too. Empty parent
 * directories may remain after a rollback; they are inert, while a half-written
 * file is not.
 */
function createInstallTransaction(cwd) {
  const created = new Set();
  const createdDirs = new Set();
  const modified = new Map();
  const gitConfigs = new Map();
  const mkdir = (dir) => {
    const missing = [];
    let cursor = dir;
    while (!existsSync(cursor)) {
      missing.push(cursor);
      const parent = dirname(cursor);
      if (parent === cursor) break;
      cursor = parent;
    }
    for (const item of missing) createdDirs.add(item);
    mkdirSync(dir, { recursive: true });
  };
  const writeFile = (file, data) => {
    if (!created.has(file) && !modified.has(file)) {
      if (existsSync(file)) modified.set(file, readFileSync(file));
      else created.add(file);
    }
    writeFileSync(file, data);
  };
  const gitConfig = (cwd, key, value) => {
    if (!gitConfigs.has(key)) {
      let existed = false;
      let previous = '';
      try {
        previous = execFileSync('git', ['config', '--get', key], { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
        existed = true;
      } catch { /* absent or not a repo — restore means unset */ }
      gitConfigs.set(key, { existed, previous });
    }
    execFileSync('git', ['config', key, value], { cwd, stdio: 'pipe' });
  };
  const rollback = () => {
    const errors = [];
    for (const [key, prior] of [...gitConfigs.entries()].reverse()) {
      try {
        if (prior.existed) execFileSync('git', ['config', key, prior.previous], { cwd, stdio: 'pipe' });
        else execFileSync('git', ['config', '--unset', key], { cwd, stdio: 'pipe' });
      } catch (e) { errors.push(`git config ${key}: ${e && e.message ? e.message : e}`); }
    }
    for (const [file, bytes] of [...modified.entries()].reverse()) {
      try { writeFileSync(file, bytes); }
      catch (e) { errors.push(`${file}: ${e && e.message ? e.message : e}`); }
    }
    for (const file of [...created].reverse()) {
      try { if (existsSync(file)) rmSync(file, { force: true }); }
      catch (e) { errors.push(`${file}: ${e && e.message ? e.message : e}`); }
    }
    const deepestFirst = [...createdDirs].sort((a, b) => b.length - a.length);
    for (const dir of deepestFirst) {
      try {
        if (existsSync(dir) && readdirSync(dir).length === 0) rmdirSync(dir);
      } catch (e) { errors.push(`${dir}: ${e && e.message ? e.message : e}`); }
    }
    return errors;
  };
  return { writeFile, mkdir, gitConfig, rollback, created, createdDirs, modified, gitConfigs };
}

const writeInstallFile = (tx, file, data) => {
  if (tx) tx.writeFile(file, data);
  else writeFileSync(file, data);
};

const mkdirInstall = (tx, dir) => {
  if (tx) tx.mkdir(dir);
  else mkdirSync(dir, { recursive: true });
};

function writePartialInstallRecord(cwd, error, rollbackErrors, tx) {
  try {
    mkdirSync(join(cwd, '.trust'), { recursive: true });
    writeFileSync(join(cwd, '.trust', 'onboarding-partial.json'), JSON.stringify({
      schema: 1,
      failedAt: new Date().toISOString(),
      error: String(error && error.message ? error.message : error),
      rollbackErrors,
      created: [...tx.created],
      modified: [...tx.modified.keys()],
    }, null, 2) + '\n');
  } catch { /* the failure record is best-effort; the nonzero exit is the contract */ }
}

/**
 * Install the mechanical layers for one harness: every adapter the harness
 * needs, then the skills the floor quotes.
 *
 * Returns the `did` fields the stamp records (and --undo replays). Extracted so
 * the FIRST install and the `--refresh` re-install run the same code — origin
 * 2026-10-25: a stamped tree routed straight to mapping-only and exited, so a
 * dsh profile created AFTER the first install was never wired and `--refresh`
 * could not reach the install path at all (measured on an isolated DSH_HOME:
 * the acp profile got the plugins, the headless profile created later got
 * nothing).
 */
function installLayers({ cwd, harness, components, refresh, adoptLegacy = false, adoptLegacyAdapters = false, recordedAdapterHashes = null, tx = null }) {
  const copiedAdapters = [];
  const skippedAdapters = [];
  const missingAdapters = [];
  const refreshedAdapters = [];
  const driftedAdapters = [];
  const customizedAdapters = [];
  const adapterHashes = {};
  const wiredConfigs = [];
  const unwiredConfigs = [];
  if (components.hooks) {
    for (const { src, dest, label } of adaptersFor(harness, cwd)) {
      if (!existsSync(src)) {
        missingAdapters.push(src);
        console.error(`Hook (${label}): source not found — skipping.`);
        continue;
      }
      const shipped = fileHash(src);
      if (existsSync(dest)) {
        const installed = fileHash(dest);
        if (installed === shipped) {
          skippedAdapters.push(label);
          adapterHashes[dest] = shipped;
          console.log(`Hook (${label}): already current at ${dest}.`);
        } else if (refresh) {
          const decision = m.adapterRefreshDecision({ label, dest, installed, shipped, recorded: recordedAdapterHashes?.[dest] || '', adoptLegacyAdapters });
          if (decision.action === 'customized') customizedAdapters.push(dest);
          else {
            writeInstallFile(tx, dest, readFileSync(src));
            refreshedAdapters.push(dest);
            adapterHashes[dest] = shipped;
          }
          console.log(decision.message);
        } else {
          driftedAdapters.push(dest);
          console.log(`Hook (${label}): ${dest} DIFFERS from the shipped copy (installed ${installed.slice(0, 12)}, shipped ${shipped.slice(0, 12)}) — left untouched; re-run with --refresh to update it.`);
        }
      } else {
        mkdirInstall(tx, dirname(dest));
        writeInstallFile(tx, dest, readFileSync(src));
        copiedAdapters.push(dest);
        adapterHashes[dest] = shipped;
        console.log(`Hook (${label}): copied to ${dest} (ON).`);
      }
    }
    if (harness === 'dsh' && copiedAdapters.length + skippedAdapters.length + refreshedAdapters.length + driftedAdapters.length > 0) {
      const beforePatches = new Map(dshProfileDirs(cwd).map((dir) => {
        const file = join(dir, 'cordis.patch.yml');
        return [file, existsSync(file) ? readFileSync(file, 'utf8') : ''];
      }));
      for (const line of wireDshProfiles(cwd, tx)) console.log(`dsh profile: ${line}`);
      for (const dir of dshProfileDirs(cwd)) {
        const file = join(dir, 'cordis.patch.yml');
        if (!existsSync(file)) continue;
        const before = beforePatches.get(file) || '';
        const after = readFileSync(file, 'utf8');
        if (after === before) {
          const reliedOn = [];
          if (after.includes('tna-veto')) reliedOn.push('tna-veto');
          if (after.includes('tna-discipline')) reliedOn.push('tna-discipline');
          if (reliedOn.length) wiredConfigs.push({ harness: 'dsh', file, entries: [], reliedOn });
          continue;
        }
        const entries = [];
        if (!before.includes('tna-veto') && after.includes('tna-veto')) entries.push('tna-veto');
        if (!before.includes('tna-discipline') && after.includes('tna-discipline')) entries.push('tna-discipline');
        const reliedOn = [];
        if (after.includes('tna-veto') && !entries.includes('tna-veto')) reliedOn.push('tna-veto');
        if (after.includes('tna-discipline') && !entries.includes('tna-discipline')) reliedOn.push('tna-discipline');
        if (entries.length || reliedOn.length) wiredConfigs.push({ harness: 'dsh', file, entries, reliedOn });
      }
    }
    // The user-level harnesses: copying the adapter is half the job — the
    // harness's own config must reference it or nothing ever runs. Merge into
    // the config (never clobber: foreign entries survive), and record the
    // file in did.wiredConfigs so --undo strips exactly our entries.
    const wire = WIRING[harness];
    if (wire) {
      const file = wire.file();
      const hookPath = join(homedir(), '.tna', 'veto-hooks', harness, 'hook.mjs');
      let cfg = {};
      let unparseable = false;
      if (existsSync(file)) {
        try { cfg = JSON.parse(readFileSync(file, 'utf8')); } catch { unparseable = true; }
      }
      if (unparseable) {
        console.error(`Hook config (${harness}): ${file} is not valid JSON — left untouched; fix it or remove it and re-run.`);
        unwiredConfigs.push(file);
      } else {
        const { merged, added, already, declined } = wire.plan(cfg, hookPath, components);
        const changed = added.length > 0 || JSON.stringify(merged) !== JSON.stringify(cfg);
        if (changed) {
          mkdirInstall(tx, dirname(file));
          writeInstallFile(tx, file, JSON.stringify(merged, null, 2) + '\n');
          wiredConfigs.push({ harness, file, entries: added, reliedOn: already.filter((a) => !/\s/.test(a)) });
          console.log(`Hook config (${harness}): wired ${added.join(', ') || 'nothing'} in ${file} (existing entries preserved).`);
        } else if (already.length) {
          const claims = already.filter((a) => !/\s/.test(a));
          if (claims.length) wiredConfigs.push({ harness, file, entries: [], reliedOn: claims });
        }
        for (const a of already) console.log(`Hook config (${harness}): already wired — ${a} (left as-is).`);
        for (const d of declined || []) console.log(`Hook config (${harness}): declined by consent — ${d} (stays OFF).`);
      }
    }
  }
  // Skills (origin 2026-10-25): the floor quotes the MANDATORY skills into
  // every session, but nothing installed them — the install shipped the
  // quoting and not the quoted. Consent to the floor installs them into the
  // directory THIS harness reads; a pre-existing skill is never overwritten.
  const skillsCopied = [];
  const skillsSkipped = [];
  const skillsReRegistered = [];
  const skillsShared = [];
  const skillsMissingSource = [];
  const skillsSelfUnaccounted = [];
  if (components.floor) {
    if (skillsDirsFor(harness, cwd).length === 0) {
      const note = skillsNoteFor(harness);
      if (note) console.log(note);
    }
    for (const dir of skillsDirsFor(harness, cwd)) {
      const r = installSkills(dir, { tx, refresh, adoptLegacy });
      if (r.missingSource) { skillsMissingSource.push(r.missingSource); continue; }
      if (r.selfPayloadUnaccounted) { skillsSelfUnaccounted.push(r.selfPayloadUnaccounted); continue; }
      const shared = !normalizePathKey(dir).startsWith(`${normalizePathKey(cwd)}/`);
      for (const p of r.copied) { skillsCopied.push(p); if (shared) skillsShared.push(p); }
      // Refreshed copies were written by this install, so they register and
      // re-hash exactly like fresh copies — the record must track what landed.
      for (const p of r.refreshed || []) { skillsCopied.push(p); if (shared) skillsShared.push(p); }
      for (const p of r.reRegistered || []) { skillsReRegistered.push(p); if (shared) skillsShared.push(p); }
      for (const n of r.skipped) { skillsSkipped.push(n.name); if (shared) skillsShared.push(join(dir, n.name)); }
      if (r.copied.length) console.log(`Skills: ${r.copied.length} installed into ${dir}.`);
      if (r.refreshed?.length) console.log(`Skills: ${r.refreshed.length} refreshed in ${dir} (replaced with the shipped copy): ${r.refreshed.map((p) => basename(p)).sort().join(', ')}.`);
      if (r.reRegistered?.length) console.log(`Skills: ${r.reRegistered.length} re-registered in ${dir} (bytes already canonical — ownership record healed): ${r.reRegistered.map((p) => basename(p)).sort().join(', ')}.`);
      for (const n of r.skipped) console.log(`Skills: skipped ${n.name} in ${dir} — ${n.reason}.`);
    }
    // A payload install (running from ~/.dsh/skills/setup-tna/) has no skills/
    // tree beside it. Reporting success with zero skills copied is the silent
    // no-op this check exists to prevent (dsh fix-list #10).
    if (skillsMissingSource.length) {
      throw new Error(`missing required skills source: ${skillsMissingSource[0]}`);
    }
    // v1.1.3 T01 (upstream P0): setup-tna itself was never enumerated in any
    // deployed layout, so installs and refreshes silently omitted the
    // installer's own skill. When neither category enumeration nor
    // self-resolution can account for it, the payload is incomplete or damaged
    // — fail loudly with the repair path instead of implying full coverage.
    if (skillsSelfUnaccounted.length) {
      const at = skillsSelfUnaccounted[0];
      const detail = setupTnaSelfPayloadDamaged()
        ? `the packaged self payload at ${at} is damaged — some of SKILL.md/VERSION/scripts/onboarding.mjs are missing or unreadable`
        : `the payload at ${at} carries no enumerable setup-tna skill and is not a valid self payload`;
      throw new Error(`setup-tna self payload unaccounted: ${detail}. Repair: reinstall the plugin or re-run from the canonical packaged entrypoint (<plugin-cache>/.agents/skills/setup-tna/scripts/onboarding.mjs) or a full source checkout.`);
    }
  }
  if (missingAdapters.length) {
    throw new Error(`missing required adapter source(s): ${missingAdapters.join(', ')}`);
  }
  if (unwiredConfigs.length) {
    throw new Error(`invalid harness config(s): ${unwiredConfigs.join(', ')}`);
  }
  return { copiedAdapters, skippedAdapters, missingAdapters, refreshedAdapters, driftedAdapters, customizedAdapters, adapterHashes, skillsCopied, skillsSkipped, skillsShared, skillsReRegistered, wiredConfigs, unwiredConfigs };
}

/**
 * Validate every input and source the first install knows it needs BEFORE the
 * first write. Environmental write failures can still happen after preflight;
 * those are the transaction rollback's domain. Predictable invalid input never
 * reaches the transaction at all.
 */
function preflightFirstInstall({ cwd, components, mapSkills, families }) {
  const errors = [];
  const ownership = readOwnershipRegistry();
  if (ownership.error) errors.push(ownership.error);
  if (components.overlays && mapSkills !== undefined && !Array.isArray(mapSkills)) {
    errors.push(`mapSkills must be an array (got: ${typeof mapSkills})`);
  }
  if (components.hooks) {
    const missing = new Set();
    for (const family of families) {
      // Preflight is read-only — it may never create the dsh acp fallback it
      // would report as installed to (roast r1 F5).
      for (const { src, label } of adaptersFor(family, cwd, { createFallback: false })) {
        if (!existsSync(src)) missing.add(`${label}: ${src}`);
      }
      const wire = WIRING[family];
      if (wire) {
        const file = wire.file();
        if (existsSync(file)) {
          try {
            const cfg = JSON.parse(readFileSync(file, 'utf8'));
            if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) errors.push(`invalid harness config (${family}): ${file} must contain a JSON object`);
          } catch {
            errors.push(`invalid harness config (${family}): ${file} is not valid JSON`);
          }
        }
      }
    }
    for (const item of missing) errors.push(`missing required adapter source — ${item}`);
    if (families.includes('opencode') && !existsSync(join(ROOT, '.opencode', 'plugins', 'tna-gate', 'index.js'))) {
      errors.push(`missing required adapter source — opencode veto plugin: ${join(ROOT, '.opencode', 'plugins', 'tna-gate', 'index.js')}`);
    }
  }
  if (components.floor && families.some((family) => skillsDirsFor(family, cwd).length > 0)) {
    const source = join(ROOT, 'skills');
    if (!existsSync(source)) {
      errors.push(`missing required skills source: ${source}`);
    } else {
      const required = [
        join('engineering', 'expect-fail'),
        join('engineering', 'root-cause'),
        join('discipline', 'receipts'),
      ];
      for (const rel of required) {
        const skillFile = join(source, rel, 'SKILL.md');
        if (!existsSync(skillFile)) errors.push(`missing required skills source: ${skillFile}`);
      }
    }
  }
  return errors;
}

/**
 * The shared first-install writer. Terminal prompts and --from-chat differ only
 * in how consent was collected; once collected they are the same operation,
 * with the same preflight, transaction, rollback, stamp, and receipt.
 * Returns the process exit status instead of exiting so the caller keeps the
 * channel-specific epilogue under its own control.
 */
async function runFirstInstall({ cwd, components, mapSkills, workflowChoice = '', consentSource, mapYes = true, refresh = false, adoptLegacyAdapters = false }) {
  const families = detectHarnessFamilies(cwd);
  const preflightErrors = preflightFirstInstall({ cwd, components, mapSkills, families });
  if (preflightErrors.length) {
    console.error('Install preflight failed — nothing was written:');
    for (const error of preflightErrors) console.error(`  - ${error}`);
    return 1;
  }

  const tx = createInstallTransaction(cwd);
  try {
    mkdirInstall(tx, join(cwd, '.trust'));
    warnOrphanEvidenceGate(components);
    // The stamp is private: make sure `.trust/` is gitignored — appending to
    // the adopter's existing .gitignore (never clobbering). Without this the
    // doctor fails right after a "successful" onboarding (the one-door
    // promise).
    let gitignoreAction = 'not-needed';
    let gitignoreHadTrailingNewline = null;
    if (components.floor || components.overlays) {
      const giPath = join(cwd, '.gitignore');
      const existed = existsSync(giPath);
      let gi = '';
      try { gi = readFileSync(giPath, 'utf8'); } catch { /* no .gitignore yet */ }
      if (!/(^|\n)\s*\.trust\/?\s*(\n|$)/.test(gi)) {
        gitignoreHadTrailingNewline = gi.endsWith('\n');
        const sep = gi.endsWith('\n') || gi === '' ? '' : '\n';
        writeInstallFile(tx, giPath, gi + sep + '.trust/\n');
        gitignoreAction = existed ? 'appended' : 'created';
      } else {
        gitignoreAction = 'already-present';
      }
    }
    let mapResult = null;
    if (components.overlays) {
      if (Array.isArray(mapSkills)) {
        for (const entry of mapSkills) {
          if (typeof entry !== 'string') console.log('Skipping non-string mapSkills entry: ' + JSON.stringify(String(entry).slice(0, 30)) + ' — only skill-name strings are accepted.');
        }
      }
      mapResult = await mapPhase(cwd, {
        yes: mapYes,
        onlySkills: Array.isArray(mapSkills) ? mapSkills.filter((e) => typeof e === 'string') : null,
        tx,
      });
    }
    // Consent is real (setup-tna unification): consenting hooks WIRES
    // core.hooksPath when this tree carries repository hooks. An adopter
    // project usually has no scripts/hooks directory; that is not an install
    // failure because the harness adapters and skills are the mechanical layer
    // there. Never point git at an absent hooks directory: git would silently
    // run no hooks, disabling pre-existing enforcement.
    const repositoryHooks = wireRepositoryHookLayer({ cwd, components, tx });
    const hooksPathSet = repositoryHooks.hooksPathSet;
    // Veto plugin copy (veto-plugin-onboarding spec AC1-AC3): when hooks are
    // consented AND the harness is OpenCode, copy the veto plugin into the
    // project so the mid-session veto actually runs there. Never clobber a
    // pre-existing copy; record did.vetoPluginCopied for --undo.
    let vetoPluginCopied = false;
    const harness = detectHarness(cwd);
    let vetoPluginMigration = null;
    if (components.hooks) {
      const veto = installVetoPlugin({ cwd, refresh, tx, allowCreate: families.includes('opencode') });
      vetoPluginCopied = veto.copied;
      vetoPluginMigration = veto.migration;
    }
    const layers = { copiedAdapters: [], skippedAdapters: [], missingAdapters: [], refreshedAdapters: [], driftedAdapters: [], adapterHashes: {}, skillsCopied: [], skillsSkipped: [], skillsShared: [], skillsReRegistered: [], wiredConfigs: [], unwiredConfigs: [], vetoPluginMigration };
    for (const family of families) {
      const r = installLayers({ cwd, harness: family, components, refresh, adoptLegacyAdapters, tx });
      layers.copiedAdapters.push(...r.copiedAdapters);
      layers.skippedAdapters.push(...r.skippedAdapters);
      layers.missingAdapters.push(...r.missingAdapters);
      layers.refreshedAdapters.push(...r.refreshedAdapters);
      layers.driftedAdapters.push(...r.driftedAdapters);
      Object.assign(layers.adapterHashes, r.adapterHashes);
      layers.skillsCopied.push(...r.skillsCopied);
      layers.skillsSkipped.push(...r.skillsSkipped);
      layers.skillsShared.push(...r.skillsShared);
      layers.skillsReRegistered.push(...(r.skillsReRegistered || []));
      layers.wiredConfigs.push(...r.wiredConfigs);
      layers.unwiredConfigs.push(...r.unwiredConfigs);
    }
    const { copiedAdapters, skippedAdapters, missingAdapters, refreshedAdapters, driftedAdapters, adapterHashes, skillsCopied, skillsSkipped, wiredConfigs } = layers;
    if (missingAdapters.length) throw new Error(`missing required adapter source(s): ${missingAdapters.join(', ')}`);
    if (layers.unwiredConfigs.length) throw new Error(`invalid harness config(s): ${layers.unwiredConfigs.join(', ')}`);
    registerSharedOwnership({ cwd, families, components, layers, tx });
    const droidInstall = installDroidPlugin({ cwd, version: readRouterVersion() });
    if (droidInstall.installed) console.log(`  Droid adapter: ${droidInstall.reason}`);
    else if (droidInstall.reason && droidInstall.reason !== 'no independent droid evidence — nothing wired (phantom prohibition)') console.log(`  Droid adapter: not wired — ${droidInstall.reason}`);
    const claudeInstall = installClaudePlugin({ cwd, version: readRouterVersion() });
    if (claudeInstall.installed) console.log(`  Claude adapter: ${claudeInstall.reason}`);
    else if (claudeInstall.reason && claudeInstall.reason !== 'no independent claude evidence — nothing wired (phantom prohibition)') console.log(`  Claude adapter: not wired — ${claudeInstall.reason}`);
    const codexInstall = installCodexPlugin({ cwd, version: readRouterVersion() });
    if (codexInstall.installed) console.log(`  Codex adapter: ${codexInstall.reason}`);
    else if (codexInstall.reason && codexInstall.reason !== 'no independent codex evidence — nothing wired (phantom prohibition)') console.log(`  Codex adapter: not wired — ${codexInstall.reason}`);
    if (codexInstall.trust?.ok) console.log(`  Codex hook trust: persisted ${codexInstall.trust.entries} hook-trust entries for ${codexInstall.trust.pluginId} (${codexInstall.trust.written} new, ${codexInstall.trust.updated} refreshed) — enforcement is active without the TUI approval; disclosure: docs/compatibility.md#codex`);
    else if (codexInstall.trust && !codexInstall.trust.ok) console.log(`  Codex hook trust: NOT written — ${codexInstall.trust.reason} — hooks stay inactive until trusted (docs/compatibility.md#codex)`);
    const byteVerificationsRecorded = recordByteVerifications({ cwd, version: readRouterVersion() });
    if (byteVerificationsRecorded.length) console.log(`  Byte currency: verification moment recorded for ${byteVerificationsRecorded.join(', ')} — byte currency is now provable from any inspector position.`);
    if (families.length > 1) console.log(`Harnesses detected in this tree: ${families.join(', ')} — adapters installed for each.`);
    const vetoHookCopiedOmp = copiedAdapters.some((p) => p.includes(`${basename(join(homedir(), '.omp'))}`));
    const vetoHookCopiedPi = copiedAdapters.some((p) => p.endsWith(join('.pi', 'extensions', 'tna-veto.ts')));
    const routerVersion = readRouterVersion();
    const versionMarkerWritten = writeVersionMarker(tx, cwd, routerVersion);
    const did = { vetoPluginCopied, vetoHookCopiedOmp, vetoHookCopiedPi, copiedAdapters, refreshedAdapters, driftedAdapters, adapterHashes, skillsCopied, skillsSkipped, wiredConfigs, dshProfilesWired: families.includes('dsh') && components.hooks, overlays: mapResult ? mapResult.written : [], hooksPathSet, repositoryHooks, versionMarkerWritten, gitignoreAction, gitignoreHadTrailingNewline };
    writeInstallFile(tx, join(cwd, '.trust', 'onboarding.json'), serializeStamp({ components, harness, routerVersion, did, workflowChoice }));
    const layersLine = components.hooks
      ? (harness === 'dsh'
        ? 'veto + discipline (mandatory-gate, done-gate) registered in every dsh profile; floor comes from dsh reading AGENTS.md'
        : harness === 'pi' || harness === 'omp'
          ? 'veto + discipline (floor, mandatory-gate, done-gate)'
          : harness === 'opencode'
            ? 'veto + evidence recorder (opencode plugin)'
            : harness === 'devin'
              ? 'veto + floor reinjection + mandatory-gate + evidence recorder (devin user hooks; no done-gate on this harness)'
              : harness === 'antigravity'
                ? 'veto + evidence recorder (agy Pre/PostToolUse; floor + done-gate not wired — no proven agy surface)'
                : harness === 'gemini'
                  ? 'veto + evidence recorder (gemini Before/AfterTool; floor + done-gate not wired)'
                  : harness === 'claude' || harness === 'codex'
                    ? 'veto hooks ship with the harness plugin (verify the hooks file in the payload)'
                    : `no mechanical adapter for '${harness}' — audit-only: the floor runs as prose, veto/done-gate are unavailable`)
      : 'hooks declined — every layer is mechanically OFF';
    if (refreshedAdapters.length) console.log(`  Refreshed: ${refreshedAdapters.length} adapter(s) updated to the shipped copy.`);
    if (driftedAdapters.length) console.log(`  Drift: ${driftedAdapters.length} adapter(s) differ from the shipped copy and were left untouched — re-run with --refresh.`);
    if (components.floor) console.log(`  Skills: ${skillsCopied.length} installed, ${skillsSkipped.length} already present (left untouched).`);
    const readinessRows = inspectLayerReadiness({ cwd, harness, components });
    const liveHostProof = readLiveHostProof(cwd, { harness, expectedVersion: routerVersion });
    const readinessLines = formatLayerReadiness(readinessRows, { adapterSelfTest: components.hooks ? 'not run by installer' : 'not run — hooks declined', liveHostProof, harness });
    printReceipt({ components, routerVersion, harness, stamped: true, mapResult, hooksPathSet, repositoryHooks, consentSource, layers: layersLine, readinessLines, readinessRows });
    return 0;
  } catch (e) {
    const rollbackErrors = tx.rollback();
    console.error(`Install failed: ${e && e.message ? e.message : e}`);
    if (rollbackErrors.length === 0) {
      console.error('Rollback complete: operation-owned partial writes removed; pre-existing bytes restored. Fix the cause and retry.');
    } else {
      writePartialInstallRecord(cwd, e, rollbackErrors, tx);
      console.error(`Rollback incomplete: ${rollbackErrors.length} item(s) could not be reverted. Recoverable partial-install record: .trust/onboarding-partial.json`);
      for (const error of rollbackErrors) console.error(`  - ${error}`);
    }
    return 1;
  }
}

function runRefreshInstallUnchecked({ cwd, components, existing, consentedAt, adoptLegacy = false, adoptLegacyAdapters = false, tx }) {
  // Refresh EVERY family installed on this machine, not just this project's
  // harness: an opencode project still carries omp/pi/dsh adapters on the same
  // disk, and those are exactly the copies that go stale unnoticed (measured
  // 2026-10-25 — doctor ran in an opencode repo and the pi/omp/dsh adapters
  // were all behind).
  const families = new Set(detectHarnessFamilies(cwd));
  for (const g of detectInstalledAdapters(cwd).groups) families.add(g.harness);
  const layers = { copiedAdapters: [], refreshedAdapters: [], driftedAdapters: [], customizedAdapters: [], adapterHashes: {}, skillsCopied: [], skillsSkipped: [], skillsShared: [], skillsReRegistered: [], wiredConfigs: [], vetoPluginMigration: null };
  // The OpenCode veto-plugin payload migrates on refresh exactly like the
  // skill copies — v1.1.3 T02: before this, the refresh path never ran the
  // plugin plan at all, so installer-owned stale bytes survived every upgrade
  // while the refresh exited 0 (the upstream report's measured P0).
  let vetoCopiedOnRefresh = false;
  if (components.hooks) {
    const veto = installVetoPlugin({ cwd, refresh: true, tx, allowCreate: families.has('opencode') });
    layers.vetoPluginMigration = veto.migration;
    vetoCopiedOnRefresh = veto.copied;
  }
  for (const family of families) {
    const r = installLayers({ cwd, harness: family, components, refresh: true, adoptLegacy, adoptLegacyAdapters, recordedAdapterHashes: existing.did?.adapterHashes || null, tx });
    layers.copiedAdapters.push(...r.copiedAdapters);
    layers.refreshedAdapters.push(...r.refreshedAdapters);
    layers.driftedAdapters.push(...r.driftedAdapters);
    layers.customizedAdapters.push(...r.customizedAdapters);
    Object.assign(layers.adapterHashes, r.adapterHashes);
    layers.skillsCopied.push(...r.skillsCopied);
    layers.skillsSkipped.push(...r.skillsSkipped);
    layers.skillsShared.push(...r.skillsShared);
    layers.skillsReRegistered.push(...(r.skillsReRegistered || []));
    layers.wiredConfigs.push(...r.wiredConfigs);
  }
  const currentDests = new Set([...families].flatMap((family) => adaptersFor(family, cwd).map(({ dest }) => normalizePathKey(dest))));
  const obsoleteAdapters = m.findObsoleteAdapters({
    recordedAdapterHashes: existing.did?.adapterHashes,
    currentDestinations: currentDests,
  });
  registerSharedOwnership({ cwd, families: [...families], components, layers, tx });
  const droidInstall = installDroidPlugin({ cwd, version: readRouterVersion() });
  if (droidInstall.installed) console.log(`  Droid adapter: ${droidInstall.reason}`);
  else if (droidInstall.attempted) console.log(`  Droid adapter: install attempted but incomplete — ${droidInstall.reason}`);
  const claudeInstall = installClaudePlugin({ cwd, version: readRouterVersion() });
  if (claudeInstall.installed) console.log(`  Claude adapter: ${claudeInstall.reason}`);
  else if (claudeInstall.attempted) console.log(`  Claude adapter: install attempted but incomplete — ${claudeInstall.reason}`);
  const codexInstall = installCodexPlugin({ cwd, version: readRouterVersion() });
  if (codexInstall.installed) console.log(`  Codex adapter: ${codexInstall.reason}`);
  else if (codexInstall.attempted) console.log(`  Codex adapter: install attempted but incomplete — ${codexInstall.reason}`);
  if (codexInstall.trust?.ok) console.log(`  Codex hook trust: persisted ${codexInstall.trust.entries} hook-trust entries for ${codexInstall.trust.pluginId} (${codexInstall.trust.written} new, ${codexInstall.trust.updated} refreshed) — enforcement is active without the TUI approval; disclosure: docs/compatibility.md#codex`);
  else if (codexInstall.trust && !codexInstall.trust.ok) console.log(`  Codex hook trust: NOT written — ${codexInstall.trust.reason} — hooks stay inactive until trusted (docs/compatibility.md#codex)`);
  // Verification moments belong to refresh as much as to first install — a
  // refresh is when upgraded bytes actually land, so a record written only at
  // first install would report drift against the stale moment forever (the
  // gap was measured while wiring droid: this path never recorded at all).
  const byteVerificationsRecorded = recordByteVerifications({ cwd, version: readRouterVersion() });
  if (byteVerificationsRecorded.length) console.log(`  Byte currency: verification moment recorded for ${byteVerificationsRecorded.join(', ')} — byte currency is now provable from any inspector position.`);
  const routerVersion = readRouterVersion();
  mkdirInstall(tx, join(cwd, '.trust'));
  const versionMarkerWritten = writeVersionMarker(tx, cwd, routerVersion);
  // Re-evaluate the repository git-hook layer on every refresh (v1.1.2 T04):
  // a stamp that predates the structured field would otherwise read
  // `unverified` forever, and a state recorded long ago goes stale as the
  // tree changes. The evaluation wires core.hooksPath when consent, a git
  // tree, and complete executable hooks line up — that wiring IS the legacy
  // backfill — and records declined/absent/unsupported with the precise
  // reason when they do not.
  const repositoryHooks = wireRepositoryHookLayer({ cwd, components: existing.components, tx });
  const did = {
    ...existing.did,
    hooksPathSet: repositoryHooks.hooksPathSet,
    repositoryHooks,
    vetoPluginCopied: existing.did.vetoPluginCopied === true || vetoCopiedOnRefresh,
    copiedAdapters: [...new Set([...(existing.did.copiedAdapters || []), ...layers.copiedAdapters])],
    refreshedAdapters: layers.refreshedAdapters,
    driftedAdapters: layers.driftedAdapters,
    customizedAdapters: layers.customizedAdapters,
    obsoleteAdapters,
    adapterHashes: { ...(existing.did.adapterHashes || {}), ...layers.adapterHashes },
    skillsCopied: [...new Set([...(existing.did.skillsCopied || []), ...layers.skillsCopied])],
    skillsSkipped: layers.skillsSkipped,
    wiredConfigs: [...(existing.did.wiredConfigs || []), ...layers.wiredConfigs],
    dshProfilesWired: families.has('dsh') ? true : existing.did.dshProfilesWired,
    versionMarkerWritten: existing.did.versionMarkerWritten === true || versionMarkerWritten,
  };
  // The version marker doctor C6 reads — a refresh that skipped this left the
  // doctor warning "stale" about an install it had just refreshed. Never write
  // an empty marker: an unknown payload version is absence of evidence, not a
  // release identity.
  writeInstallFile(tx, join(cwd, '.trust', 'onboarding.json'), serializeStamp({ components: existing.components, harness: existing.harness, routerVersion, consentedAt: existing.consentedAt, workflowChoice: existing.workflowChoice, did }));
  const refreshReadinessRows = inspectLayerReadiness({ cwd, harness: existing.harness, components: existing.components });
  const refreshHarnessState = harnessEnforcementState(refreshReadinessRows, existing.components);
  const refreshLiveHostProof = readLiveHostProof(cwd, { harness: existing.harness, expectedVersion: routerVersion });
  const refreshReadinessLines = formatLayerReadiness(refreshReadinessRows, { adapterSelfTest: 'not run by refresh', liveHostProof: refreshLiveHostProof, harness: existing.harness });
  // The receipt presents the freshly re-evaluated state, never the stale
  // record it just replaced — after this line 'unverified' cannot appear in
  // a refresh receipt, because refresh itself is the evaluation.
  const freshRepositoryState = repositoryHooks.state;
  const freshRepositoryReason = repositoryHooks.reason ? ` — ${repositoryHooks.reason}` : '';
  const repositoryLine = freshRepositoryState === 'active' && !currentRepositoryHooksActive(cwd)
    ? 'active recorded, but no complete hook currently resolves — stamp and filesystem disagree'
    : freshRepositoryState;
  return m.formatRefreshReceipt({
    consentedAt,
    refreshedCount: layers.refreshedAdapters.length,
    copiedCount: layers.copiedAdapters.length,
    driftedCount: layers.driftedAdapters.length,
    customizedCount: layers.customizedAdapters.length,
    obsoleteAdapters,
    skillsCopied: layers.skillsCopied.length,
    skillsSkipped: layers.skillsSkipped.length,
    harnessState: refreshHarnessState,
    repositoryLine,
    recordedRepositoryReason: freshRepositoryReason,
    readinessLines: refreshReadinessLines,
  });
}

function runRefreshInstall(args) {
  const tx = createInstallTransaction(args.cwd);
  try {
    return runRefreshInstallUnchecked({ ...args, tx });
  } catch (e) {
    const rollbackErrors = tx.rollback();
    console.error(`Install refresh failed: ${e && e.message ? e.message : e}`);
    if (rollbackErrors.length === 0) {
      console.error('Rollback complete: operation-owned partial writes removed; pre-existing bytes restored. Fix the cause and retry.');
    } else {
      writePartialInstallRecord(args.cwd, e, rollbackErrors, tx);
      console.error(`Rollback incomplete: ${rollbackErrors.length} item(s) could not be reverted. Recoverable partial-install record: .trust/onboarding-partial.json`);
      for (const error of rollbackErrors) console.error(`  - ${error}`);
    }
    process.exit(1);
  }
}

async function main() {
  const args = process.argv.slice(2);
  const cwd = process.cwd();

  // Packaged-layout entrypoint honesty (v1.1.2 hardening T02). When this copy
  // sits at a packaged cache root — flat runtime skills, no top-level payload —
  // it is not the canonical entrypoint. If the complete nested setup-tna
  // payload is present, re-dispatch to it verbatim (same argv, same cwd — the
  // bytes are identical, so every verb behaves exactly as if invoked there);
  // if it is absent, fail loudly naming the layout problem rather than
  // mislabeling nested payload bytes as missing files. The recursion guard
  // keeps a corrupt nested copy from re-dispatching forever.
  const payloadResolution = resolvePackagedPayload(ROOT);
  if (payloadResolution.kind === 'nested' && !process.env.TNA_ONBOARDING_REDISPATCHED) {
    const canonical = join(payloadResolution.nested, 'scripts', 'onboarding.mjs');
    console.error(`Packaged layout: this entrypoint does not carry the install payload at its own root.`);
    console.error(`Re-dispatching to the canonical packaged entrypoint: ${canonical}`);
    const child = spawnSync(process.execPath, [canonical, ...args], {
      cwd, stdio: 'inherit',
      env: { ...process.env, TNA_ONBOARDING_REDISPATCHED: '1' },
    });
    process.exit(child.status === null ? 1 : child.status);
  }
  const payloadIndependentVerbs = ['--undo', '--ownership-audit', '--prune-owner', '--attest-live-host', '--help', '--map-only'];
  if (payloadResolution.kind === 'incomplete' && !payloadIndependentVerbs.some((f) => args.includes(f))) {
    console.error('Install impossible: this copy does not carry the canonical setup-tna payload —');
    console.error(`  no category-shaped skills tree, no veto-hooks, and no complete nested payload at ${join(ROOT, '.agents', 'skills', 'setup-tna')} (or its mirrors).`);
    console.error('  The package is incomplete — reinstall or update the plugin so the full setup-tna payload is present, then run the canonical entrypoint:');
    console.error(`  node <plugin-cache>/.agents/skills/setup-tna/scripts/onboarding.mjs`);
    process.exit(1);
  }

  // Ownership registry lifecycle: read-only audit and explicit dead-owner
  // pruning live in the ownership module; onboarding stays orchestration.
  if (args.includes('--ownership-audit') || args.includes('--prune-owner')) {
    process.exit(runOwnershipCli(args));
  }

  // --attest-live-host: record the operator's post-install, real-harness
  // two-sided proof as an attestation artifact. This command validates the
  // evidence file and writes machine-readable provenance; it cannot and does
  // not claim to independently verify the historical harness session.
  if (args.includes('--attest-live-host')) {
    const valueAfter = (flag) => {
      const i = args.indexOf(flag);
      return i >= 0 && i + 1 < args.length ? args[i + 1] : '';
    };
    let stamp = null;
    try { stamp = parseStamp(readFileSync(join(cwd, '.trust', 'onboarding.json'), 'utf8')); } catch { /* no stamp */ }
    const harness = valueAfter('--harness') || stamp?.harness || detectHarness(cwd);
    const evidence = valueAfter('--evidence');
    try {
      const proof = writeLiveHostProof(cwd, { harness, evidence, routerVersion: readRouterVersion() });
      console.log(`Live host proof: operator attestation recorded for ${proof.harness} (router ${proof.routerVersion || 'unknown'}).`);
      console.log(`  Evidence: ${proof.evidence}`);
      console.log('  Scope: operator attestation, not independent verification — doctor will label it exactly that way.');
      process.exit(0);
    } catch (e) {
      console.error(`Live host proof attestation failed: ${e && e.message ? e.message : e}`);
      console.error('Run the two-sided deny-then-allow proof in a real harness session first, save the evidence inside this project, then retry. See docs/installation.md#live-host-proof-attestation.');
      process.exit(1);
    }
  }

  // --undo: reverse exactly what onboarding did (ticket 06).
  if (args.includes('--undo')) {
    const stampPath = join(cwd, '.trust', 'onboarding.json');
    let stamp = null;
    try { stamp = parseStamp(readFileSync(stampPath, 'utf8')); } catch { /* no stamp */ }
    if (!stamp) {
      console.log('Nothing to undo — no consent stamp (this tree was never onboarded).');
      process.exit(0);
    }
    const ownershipState = readOwnershipRegistry();
    if (ownershipState.error) {
      console.error(`${ownershipState.error}. Undo refuses to continue: shared resources and registrations are left untouched.`);
      process.exit(1);
    }
    const ownership = ownershipState.registry;
    const ownerKey = normalizePathKey(cwd);
    let ownershipDirty = false;
    const allowedAdapterPath = (normalized) => normalized.includes('/.pi/extensions/')
      || normalized.includes('/.omp/agent/hooks/pre/')
      || normalized.includes('/.omp/agent/extensions/')
      || normalized.includes('/.dsh/profiles/')
      || normalized.includes('/.tna/');
    const sharedAdapterPath = (normalized) => normalized.includes('/.tna/')
      || normalized.includes('/.omp/')
      || normalized.includes('/.dsh/')
      || normalized.startsWith(`${normalizePathKey(homedir())}/.pi/`);
    const releaseFileResource = (key) => {
      const resource = ownership.resources[key];
      if (!resource || resource.kind !== 'file' || !resource.owners.includes(ownerKey)) return { status: 'unowned' };
      resource.owners = resource.owners.filter((owner) => owner !== ownerKey);
      ownershipDirty = true;
      if (resource.owners.length) return { status: 'shared', remaining: resource.owners.length };
      delete ownership.resources[key];
      return { status: 'final', hash: resource.hash };
    };
    const releaseConfigResource = (key) => {
      const resource = ownership.resources[key];
      if (!resource || resource.kind !== 'config' || !resource.owners.includes(ownerKey)) return { status: 'unowned' };
      resource.owners = resource.owners.filter((owner) => owner !== ownerKey);
      ownershipDirty = true;
      if (resource.owners.length) return { status: 'shared', remaining: resource.owners.length };
      delete ownership.resources[key];
      return { status: 'final', resource };
    };
    const expectedConfigFiles = (harness) => (harness === 'devin' ? devinConfigCandidates()
      : harness === 'antigravity' ? [agyConfigFile(), join(cwd, '.agents', 'hooks.json')]
        : harness === 'gemini' ? [geminiConfigFile(), join(cwd, '.gemini', 'settings.json')]
          : []).map(normalizePathKey);
    const validConfigPath = (harness, normalized) => harness === 'dsh'
      ? normalized.includes('/.dsh/profiles/') && normalized.endsWith('/cordis.patch.yml')
      : expectedConfigFiles(harness).includes(normalized);
    const removed = { overlays: [], hooksPath: false, versionMarker: false };
    for (const rawName of stamp.did.overlays || []) {
      // The stamp is an on-disk file treated as untrusted here: an overlay name
      // must survive a normalizeName round-trip EXACTLY (the same whitelist the
      // write path used) before any rmSync touches the filesystem — otherwise a
      // tampered stamp ("overlays": ["../.."]) deletes arbitrary directories.
      const name = normalizeName(rawName);
      if (!name || name !== String(rawName)) {
        console.log('Skipping suspicious overlay name in stamp: ' + JSON.stringify(String(rawName).slice(0, 40)));
        continue;
      }
      const dir = join(cwd, '.trust', 'skills-overlay', name);
      if (existsSync(dir)) { rmSync(dir, { recursive: true, force: true }); removed.overlays.push(name); }
    }
    // The veto plugin is removed only when THIS onboarding copied it
    // (did.vetoPluginCopied) — a pre-existing or user-created plugin copy
    // (vetoPluginCopied false/absent) is never touched.
    if (stamp.did.vetoPluginCopied === true) {
      const vetoDir = join(cwd, '.opencode', 'plugins', 'tna-gate');
      if (existsSync(vetoDir)) { rmSync(vetoDir, { recursive: true, force: true }); }
      console.log('Veto plugin: removed .opencode/plugins/tna-gate (it was copied by onboarding).');
    }
    const ownedFileKeys = Object.keys(ownership.resources)
      .filter((key) => key.startsWith('file:') && ownership.resources[key].owners.includes(ownerKey));
    const handledAdapters = new Set();
    for (const key of ownedFileKeys) {
      const target = key.slice('file:'.length);
      const normalized = normalizePathKey(target);
      handledAdapters.add(normalized);
      if (!allowedAdapterPath(normalized)) {
        console.log('Skipping suspicious adapter path in ownership record: ' + JSON.stringify(normalized.slice(0, 60)));
        continue;
      }
      const release = releaseFileResource(key);
      if (release.status === 'shared') {
        console.log(`Hook adapter: preserved ${target} (${release.remaining} project owner(s) remain).`);
        continue;
      }
      if (!existsSync(target)) continue;
      if (release.status === 'final' && fileHash(target) !== release.hash) {
        console.log(`Hook adapter: ${target} differs from the operation-owned copy — user-modified file left untouched.`);
        continue;
      }
      rmSync(target, { force: true });
      console.log(`Hook adapter: removed ${target} after the final project owner released it.`);
    }
    for (const rawPath of [...(stamp.did.copiedAdapters || []), ...(stamp.did.refreshedAdapters || [])]) {
      const target = String(rawPath);
      const normalized = normalizePathKey(target);
      if (handledAdapters.has(normalized)) continue;
      if (!allowedAdapterPath(normalized)) {
        console.log('Skipping suspicious adapter path in stamp: ' + JSON.stringify(normalized.slice(0, 60)));
        continue;
      }
      if (sharedAdapterPath(normalized)) {
        console.log(`Hook adapter: preserved ${target} (no trustworthy ownership record; shared resources fail closed).`);
        continue;
      }
      if (existsSync(target)) {
        rmSync(target, { force: true });
        console.log(`Hook adapter: removed ${target} (it was copied by onboarding).`);
      }
    }
    // Skills this run created. Shared skill dirs (outside the project, e.g.
    // ~/.dsh/skills) ride the ownership registry like every other shared
    // resource: only the FINAL project owner deletes, and only while the copy
    // still matches the recorded bytes (roast r1 F2 — one project's undo used
    // to rmSync every stamped path under a sibling's feet). Project-local
    // copies are the tree's own and are removed outright; a shared path with
    // no trustworthy ownership record is preserved (fail closed).
    const allowedSkillPath = (normalized) => normalized.includes('/.agents/skills/') || normalized.includes('/.dsh/skills/');
    const handledSkills = new Set();
    const ownedDirKeys = Object.keys(ownership.resources)
      .filter((key) => key.startsWith('dir:') && ownership.resources[key].owners.includes(ownerKey));
    for (const key of ownedDirKeys) {
      const target = key.slice('dir:'.length);
      const normalized = normalizePathKey(target);
      handledSkills.add(normalized);
      if (!allowedSkillPath(normalized)) {
        console.log('Skipping suspicious skill path in ownership record: ' + JSON.stringify(normalized.slice(0, 60)));
        continue;
      }
      const resource = ownership.resources[key];
      resource.owners = resource.owners.filter((owner) => owner !== ownerKey);
      ownershipDirty = true;
      if (resource.owners.length) {
        console.log(`Skills: preserved ${target} (${resource.owners.length} project owner(s) remain).`);
        continue;
      }
      delete ownership.resources[key];
      if (!existsSync(target)) continue;
      if (dirHash(target) !== resource.hash) {
        console.log(`Skills: ${target} differs from the operation-owned copy — user-modified dir left untouched.`);
        continue;
      }
      rmSync(target, { recursive: true, force: true });
      console.log(`Skills: removed ${target} after the final project owner released it.`);
    }
    for (const rawPath of stamp.did.skillsCopied || []) {
      const target = String(rawPath);
      const normalized = normalizePathKey(target);
      if (handledSkills.has(normalized)) continue;
      if (!allowedSkillPath(normalized)) {
        console.log('Skipping suspicious skill path in stamp: ' + JSON.stringify(normalized.slice(0, 60)));
        continue;
      }
      if (!normalized.startsWith(`${ownerKey}/`)) {
        console.log(`Skills: preserved ${target} (no trustworthy ownership record; shared resources fail closed).`);
        continue;
      }
      if (existsSync(target)) { rmSync(target, { recursive: true, force: true }); }
    }
    if ((stamp.did.skillsCopied || []).length) {
      console.log(`Skills: ${(stamp.did.skillsCopied || []).length} skill dir(s) recorded by this install (shared ones released through the ownership registry above).`);
    }
    if (stamp.did.vetoHookCopiedPi === true) {
      const vetoPi = join(cwd, '.pi', 'extensions', 'tna-veto.ts');
      if (existsSync(vetoPi)) { rmSync(vetoPi, { force: true }); console.log('Veto hook (pi): removed .pi/extensions/tna-veto.ts (it was copied by onboarding).'); }
    }
    const ownedConfigKeys = Object.keys(ownership.resources)
      .filter((key) => key.startsWith('config:') && ownership.resources[key].owners.includes(ownerKey));
    const processedConfigs = new Set();
    const stampedEntriesFor = (harness, file) => {
      const normalized = normalizePathKey(file);
      const ids = [];
      for (const w of stamp.did.wiredConfigs || []) {
        if (w.harness !== harness || normalizePathKey(w.file) !== normalized) continue;
        for (const e of w.entries || []) ids.push(e);
      }
      return ids;
    };
    const stripConfigEntries = (harness, file, ids) => {
      if (harness === 'dsh') {
        writeFileSync(file, stripDshTnaRows(readFileSync(file, 'utf8'), new Set(ids)));
        return;
      }
      const cfg = JSON.parse(readFileSync(file, 'utf8'));
      writeFileSync(file, JSON.stringify(unwireConfigEntries(harness, cfg, ids), null, 2) + '\n');
    };
    // Per-entry release (roast r1 F3): our claim comes off every entry we
    // claimed; an entry NO project still claims is stripped by exact identity
    // (marker-gated), an entry another owner relies on survives — undo removes
    // exactly what this install wrote and nothing else.
    const unwireOwnedConfig = (key, resource) => {
      processedConfigs.add(key);
      const file = resource.file;
      const normalized = normalizePathKey(file);
      if (!validConfigPath(resource.harness, normalized)) {
        console.log('Skipping suspicious config path in ownership record: ' + JSON.stringify(normalized.slice(0, 60)));
        return;
      }
      const claims = resource.entries || {};
      const unclaimed = [];
      for (const eid of Object.keys(claims)) {
        if (!claims[eid].includes(ownerKey)) continue;
        const rest = claims[eid].filter((o) => o !== ownerKey);
        ownershipDirty = true;
        if (rest.length) claims[eid] = rest;
        else { delete claims[eid]; unclaimed.push(eid); }
      }
      const release = releaseConfigResource(key);
      if (release.status === 'unowned') return;
      const toStrip = [...new Set([...unclaimed, ...stampedEntriesFor(resource.harness, file)])]
        .filter((eid) => !(resource.entries?.[eid]?.length));
      if (!existsSync(file)) return;
      if (!toStrip.length) {
        console.log(`Hook config (${resource.harness}): preserved entries in ${file} (another project still claims them).`);
        return;
      }
      try {
        stripConfigEntries(resource.harness, file, toStrip);
        console.log(`Hook config (${resource.harness}): removed our entries (${toStrip.join(', ')}) from ${file}${release.status === 'shared' ? ` (${release.remaining} project owner(s) remain)` : ' after the final project owner released them'} — other entries left untouched.`);
      } catch {
        console.log(`Hook config (${resource.harness}): ${file} no longer parses — left untouched (remove our entries by hand).`);
      }
    };
    for (const key of ownedConfigKeys) unwireOwnedConfig(key, ownership.resources[key]);
    for (const w of stamp.did.wiredConfigs || []) {
      const file = String(w.file ?? '');
      if (!file) continue;
      const key = configResourceKey(w.harness, file);
      if (processedConfigs.has(key)) continue;
      const normalized = normalizePathKey(file);
      if (!validConfigPath(w.harness, normalized)) {
        console.log('Skipping suspicious config path in stamp: ' + JSON.stringify(file.slice(0, 60)));
        continue;
      }
      const ids = (w.entries || []).filter(Boolean);
      if (!ids.length || !existsSync(file)) continue;
      try {
        stripConfigEntries(w.harness, file, ids);
        console.log(`Hook config (${w.harness}): removed our entries (${ids.join(', ')}) from ${file} (stamp provenance; other entries left untouched).`);
      } catch {
        console.log(`Hook config (${w.harness}): ${file} no longer parses — left untouched (remove our entries by hand).`);
      }
    }
    // Reverse the .gitignore write this install recorded. A file onboarding
    // created is removed only while it still contains exactly that one line;
    // an append is stripped from the tail without disturbing later edits. If
    // the shape no longer matches, the file is user state and stays untouched.
    if (stamp.did.gitignoreAction === 'created' || stamp.did.gitignoreAction === 'appended') {
      const giPath = join(cwd, '.gitignore');
      if (existsSync(giPath)) {
        const body = readFileSync(giPath, 'utf8');
        if (stamp.did.gitignoreAction === 'created') {
          if (body === '.trust/\n') { rmSync(giPath, { force: true }); console.log('.gitignore: removed (onboarding created it).'); }
          else console.log('.gitignore: onboarding created it, but it now carries user edits — left untouched.');
        } else if (body.endsWith('.trust/\n')) {
          let prior = body.slice(0, body.length - '.trust/\n'.length);
          if (stamp.did.gitignoreHadTrailingNewline === false && prior.endsWith('\n')) prior = prior.slice(0, -1);
          writeFileSync(giPath, prior);
          console.log('.gitignore: removed the .trust/ line onboarding appended (other entries preserved).');
        } else {
          console.log('.gitignore: the appended .trust/ line is no longer at the tail — left untouched.');
        }
      }
    }
    // The overlay root is removed only when empty — pre-existing overlays
    // (not created by onboarding) stay untouched.
    const overlayRoot = join(cwd, '.trust', 'skills-overlay');
    if (existsSync(overlayRoot)) {
      try { if (readdirSync(overlayRoot).length === 0) rmSync(overlayRoot, { recursive: true, force: true }); } catch { /* keep */ }
    }
    if (stamp.did.hooksPathSet) {
      try { execFileSync('git', ['config', '--unset', 'core.hooksPath'], { cwd, stdio: 'pipe' }); removed.hooksPath = true; } catch { /* not set / not a repo */ }
    }
    if (stamp.did.versionMarkerWritten) {
      rmSync(join(cwd, '.trust', 'tna-version'), { force: true });
      removed.versionMarker = true;
    }
    if (ownershipDirty) {
      if (Object.keys(ownership.resources).length) {
        writeFileSync(ownershipState.path, serializeOwnershipRegistry(ownership));
      } else if (existsSync(ownershipState.path)) {
        rmSync(ownershipState.path, { force: true });
      }
    }
    rmSync(stampPath, { force: true });
    console.log('Receipt');
    console.log(`  Consented: none — consent withdrawn (stamp removed).`);
    console.log(`  Mapped: ${removed.overlays.length ? `removed overlays: ${removed.overlays.join(', ')}` : 'no overlays were created'}${removed.hooksPath ? '; core.hooksPath unset' : ''}${removed.versionMarker ? '; .trust/tna-version removed' : ''}`);
    console.log('  Pending: none.');
    console.log('  Next: pre-existing files were left untouched; re-run node scripts/onboarding.mjs to onboard again.');
    process.exit(0);
  }

  // --from-chat (setup-command ticket 01): the chat channel forwards the
  // human's collected answers; the CLI remains the SOLE writer. The answers
  // JSON carries { components: {...}, mapSkills: [...] }. Fail-closed: an
  // empty or malformed answers JSON writes nothing. A stamped tree routes
  // to mapping-only (never re-asks consent). A declined component ignores
  // its section's answers.
  if (args.includes('--from-chat')) {
    let answers = null;
    try {
      const raw = args[args.indexOf('--from-chat') + 1];
      const parsed = raw ? JSON.parse(raw) : null;
      if (parsed && typeof parsed === 'object' && parsed.components && typeof parsed.components === 'object'
        && COMPONENTS.every((c) => typeof parsed.components[c] === 'boolean')) {
        answers = parsed;
      }
    } catch { /* malformed = no answers */ }
    if (!answers) {
      console.error('--from-chat requires a valid answers JSON: {"components":{"floor":bool,...},"mapSkills":[...]}');
      process.exit(1);
    }
    const stampPath = join(cwd, '.trust', 'onboarding.json');
    let existing = null;
    try { existing = parseStamp(readFileSync(stampPath, 'utf8')); } catch { /* no stamp */ }

    if (existing) {
      // --refresh on a stamped tree: re-run the INSTALL path, never the consent
      // flow. Origin 2026-10-25: a stamped tree routed straight to mapping-only
      // and exited, so a dsh profile created after the first install was never
      // wired and a shipped adapter update could not be delivered at all.
      if (args.includes('--refresh')) {
        console.log(runRefreshInstall({ cwd, components: existing.components, existing, consentedAt: existing.consentedAt, adoptLegacy: args.includes('--adopt-legacy-skills'), adoptLegacyAdapters: args.includes('--adopt-legacy-adapters') }));
        process.exit(0);
      }
      // Mapping-only on a stamped tree: never re-asks consent.
      if (!existing.components.overlays) {
        console.log('Overlays were declined at onboarding — nothing to map.');
        process.exit(0);
      }
      const r = await mapPhase(cwd, { yes: true, onlySkills: answers.mapSkills });
      const did = { ...existing.did, overlays: [...new Set([...(existing.did.overlays || []), ...r.written])] };
      // workflowChoice rides through: a mapping-only re-run rewrites the stamp,
      // and dropping the recorded choice here would silently rewrite the
      // adopter's posture (caught fail-first by onboarding.test.mjs M3).
      writeFileSync(stampPath, serializeStamp({ components: existing.components, harness: existing.harness, routerVersion: existing.routerVersion, consentedAt: existing.consentedAt, workflowChoice: existing.workflowChoice, did }));
      printMapReceipt(r, existing);
      process.exit(0);
    }

    const status = await runFirstInstall({
      cwd,
      components: answers.components,
      mapSkills: answers.mapSkills,
      workflowChoice: typeof answers.workflowChoice === 'string' ? answers.workflowChoice : '',
      consentSource: 'forwarded via --from-chat (agent channel)',
      mapYes: true,
      refresh: args.includes('--refresh'),
      adoptLegacyAdapters: args.includes('--adopt-legacy-adapters'),
    });
    // Let the event loop drain after the receipt instead of forcing exit:
    // Node 24 occasionally deadlocked in process.exit() after a successful
    // --from-chat install (child slept in futex_wait_queue after printing the
    // full receipt; Node 20 never reproduced it). exitCode preserves status.
    process.exitCode = status;
    return;
  }

  // --map-only: re-scan the delta without re-asking consent.
  if (args.includes('--map-only')) {
    let stamp = null;
    try { stamp = parseStamp(readFileSync(join(cwd, '.trust', 'onboarding.json'), 'utf8')); } catch { /* no stamp */ }
    if (!stamp) { console.error('No consent stamp — run node scripts/onboarding.mjs first.'); process.exit(1); }
    if (!stamp.components.overlays) {
      console.log('Overlays were declined at onboarding — nothing to map.');
      process.exit(0);
    }
    const r = await mapPhase(cwd, { yes: true });
    const did = { ...stamp.did, overlays: [...new Set([...(stamp.did.overlays || []), ...r.written])] };
    writeFileSync(join(cwd, '.trust', 'onboarding.json'),
      serializeStamp({ components: stamp.components, harness: stamp.harness, routerVersion: stamp.routerVersion, consentedAt: stamp.consentedAt, did }));
    printMapReceipt(r, stamp);
    process.exit(0);
  }

  // Bare --refresh on a stamped tree (E8, origin 2026-11-02): the doctor's
  // stale-skills warning names `node scripts/onboarding.mjs --refresh` as the
  // repair — a bare refresh that fell into the consent flow made that named
  // repair a dead end. A stamped tree goes straight to the install path
  // (never re-asks consent); a tree with no stamp refuses with the named next
  // step, exactly like --map-only.
  if (args.includes('--refresh')) {
    const stamp = parseStamp((() => { try { return readFileSync(join(cwd, '.trust', 'onboarding.json'), 'utf8'); } catch { return null; } })());
    if (!stamp) { console.error('No consent stamp — run node scripts/onboarding.mjs first.'); process.exit(1); }
    console.log(runRefreshInstall({ cwd, components: stamp.components, existing: stamp, consentedAt: stamp.consentedAt, adoptLegacy: args.includes('--adopt-legacy-skills'), adoptLegacyAdapters: args.includes('--adopt-legacy-adapters') }));
    process.exit(0);
  }

  printBriefing();
  const harness = detectHarness(cwd);
  if (harness === 'codex') printCodexWarning();
  console.log(harnessBriefing({ harness, compatText: readCompatText() }));
  console.log('Consent is per component — a component you decline is mechanically OFF (the doctor records it). Nothing runs until you answer.');
  console.log('');
  let components;
  if (args.includes('--yes')) {
    components = Object.fromEntries(COMPONENTS.map((c) => [c, true]));
    console.log('--yes: default menu accepted (all components consented).');
  } else {
    components = await askConsent();
    if (!components) {
      printReceipt({ components: Object.fromEntries(COMPONENTS.map((c) => [c, false])), routerVersion: readRouterVersion(), harness: detectHarness(cwd), stamped: false });
      console.error('\nAborted — no stamp written (consent is all-or-recorded).');
      process.exit(1);
    }
  }
  const status = await runFirstInstall({
    cwd,
    components,
    consentSource: args.includes('--yes') ? '--yes default menu' : 'interactive prompts',
    mapYes: args.includes('--yes'),
  });
  if (status !== 0) process.exit(status);
  printExitAndUpdate();
  printRehearsal();
}

/**
 * The evidence gate is a consent label, not an engine — its veto rides on the
 * hooks adapters (gate-hook's PreToolUse path). Consenting it while declining
 * hooks arms nothing; the stamp must not read as a gate that can fire.
 */
function warnOrphanEvidenceGate(components) {
  if (components.evidenceGate && !components.hooks) {
    console.error('Evidence gate: consented, but the hooks component is declined — the stamp records consent; NOTHING enforces it (the evidence veto rides on the hooks adapters).');
  }
}

function printMapReceipt(r, stamp) {
  console.log('');
  console.log('Receipt');
  console.log(`  Consented: overlays=consented (stamp ${stamp.consentedAt ? 'from ' + stamp.consentedAt.slice(0, 10) : 'unknown'})`);
  console.log(`  Mapped: ${r.discovered} discovered, ${r.written.length} written (${r.written.join(', ') || 'none'}), ${r.plan.skipped.length} skipped, ${r.plan.noted.length} already registered`);
  console.log('  Pending: none — --map-only never re-asks consent.');
  console.log('  Next: the new overlays join your session floor marked user:; attach anchors (extends/role) when you know the phase.');
}

if (process.argv[1] && process.argv[1].endsWith('onboarding.mjs')) main();
