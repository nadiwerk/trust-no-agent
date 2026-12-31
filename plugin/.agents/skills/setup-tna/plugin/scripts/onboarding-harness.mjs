/**
 * onboarding-harness.mjs — harness detection and config-wiring plans.
 *
 * Extracted from onboarding.mjs (audit-gabungan item 19: split the onboarding
 * front door by responsibility). Pure detection/plan helpers plus config
 * files for the user-level harnesses; onboarding.mjs imports and re-exports
 * the public ones so consumers keep one contract.
 */
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { codexHome } from './codex-readiness.mjs';

// Harnesses whose install lives at user level (~/.tna runtime + home config
// files), versus harnesses whose payload is copied into the project tree.
// One set — a new user-level harness joins here, not in six places (roast r2
// standards #4).
export const USER_LEVEL_HARNESSES = new Set(['devin', 'antigravity', 'gemini']);
// Harnesses whose skills install copies into the project's .agents/skills.
export const PROJECT_SKILL_HARNESSES = new Set(['pi', 'omp', 'opencode', ...USER_LEVEL_HARNESSES]);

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
export function isDshProfileDir(dir) {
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
  if (existsSync(join(codexHome(), 'config.toml'))) out.push('codex');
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
    ['PreToolUse', 'gate-hook', { matcher: '', hooks: [{ type: 'command', command: `${cmd} gate-hook`, timeout: 15, statusMessage: 'trust-no-agent: vetoing irreversible calls without fresh evidence' }] }, 'evidenceGate'],
    ['PostToolUse', 'gate-hook', { matcher: '', hooks: [{ type: 'command', command: `${cmd} gate-hook`, timeout: 15, statusMessage: 'trust-no-agent: recording action evidence' }] }, 'evidenceGate'],
    ['PreToolUse', 'orchestrator-brief', { matcher: 'run_subagent', hooks: [{ type: 'command', command: `${cmd} orchestrator-brief`, timeout: 10, statusMessage: 'trust-no-agent: checking delegation brief' }] }, 'hooks'],
    ['PreToolUse', 'roast-first', { matcher: 'exec', hooks: [{ type: 'command', command: `${cmd} roast-first`, timeout: 10, statusMessage: 'trust-no-agent: checking churn-source review before commit' }] }, 'evidenceGate'],
    ['PreToolUse', 'output-trim', { matcher: 'exec', hooks: [{ type: 'command', command: `${cmd} output-trim`, timeout: 15, statusMessage: 'trust-no-agent: wrapping shell output for trimming at the source' }] }, 'hooks'],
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
    return { merged: unwireConfig('antigravity', merged), added: [], already: [], declined: ['PreToolUse', 'PostToolUse', 'PreInvocation', 'Stop'] };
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
  // PreInvocation is agy's prompt + floor seam and Stop is its done-gate seam:
  // both are lifecycle events with the FLAT handler shape (no matcher/hooks
  // wrapper — measured live on agy 1.5.16, 2026-12-10; a nested entry fails
  // parse with "command hook must specify 'command'"). PreInvocation delivers
  // the floor plus prompt advisory on invocationNum 0; Stop accepts
  // {"decision":"continue"} to re-enter the loop, which is what makes a
  // closing claim without evidence enforceable here.
  for (const ev of ['PreInvocation', 'Stop']) {
    const flat = Array.isArray(g[ev]) ? g[ev] : (g[ev] = []);
    if (flat.some((e) => marker.test(JSON.stringify(e)))) continue;
    flat.push({ type: 'command', command: hookCmd(hookPath), timeout: 20 });
    added.push(ev);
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

export const WIRING = {
  devin: { file: devinConfigFile, plan: planDevinConfig },
  antigravity: { file: agyConfigFile, plan: planAgyConfig },
  gemini: { file: geminiConfigFile, plan: planGeminiConfig },
};
