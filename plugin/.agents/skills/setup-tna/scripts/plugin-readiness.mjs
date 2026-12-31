#!/usr/bin/env node
/**
 * Plugin-style install readiness for OpenCode, Claude, and Codex.
 *
 * This module is deliberately dependency-free and rides beside onboarding.mjs
 * in installer payloads together with its Codex boundary module. It inspects only
 * installation evidence: payload bytes, harness registration/enablement, and
 * Codex's normalized hook-trust identity. It never treats presence alone as a
 * live-host proof.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { codexHome, codexHookStates, codexHookTrustRequirements, codexPluginEnablement, codexPluginIdFromCachePath } from './codex-readiness.mjs';
import { comparePayloadToCanonical, verifyAgainstRecord } from './byte-verification.mjs';
import { inspectOpenCodeWiring } from './opencode-wiring.mjs';

function fileHash(path) {
  try { return createHash('sha256').update(readFileSync(path)).digest('hex'); } catch { return ''; }
}

// ---- Plugin-style install surfaces (v1.1.x readiness hardening) ----
// Copied adapters are only half of the supported matrix. OpenCode installs a
// project-local plugin tree; Claude and Codex install a self-contained plugin
// payload through their own plugin machinery. Those surfaces are mechanically
// inspectable too: required installer-owned bytes must match the shipped
// payload, and the harness-specific registration/trust record must exist.
function walkShippedFiles(root, prefix = '') {
  const out = [];
  let entries = [];
  try { entries = readdirSync(root, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)); } catch { return out; }
  for (const entry of entries) {
    const p = join(root, entry.name);
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...walkShippedFiles(p, rel));
    else if (entry.isFile()) out.push(rel);
  }
  return out;
}

function firstFew(items) {
  return `${items.slice(0, 3).join(', ')}${items.length > 3 ? ', …' : ''}`;
}

function shippedTreeState(shippedRoot, installedRoot) {
  if (!existsSync(installedRoot)) {
    return { state: 'missing', reason: `installed payload is absent at ${installedRoot}` };
  }
  if (!shippedRoot || !existsSync(shippedRoot)) {
    return { state: 'unverified', reason: 'the canonical plugin payload is not present beside this inspector, so byte currency cannot be proven' };
  }
  if (resolve(shippedRoot) === resolve(installedRoot)) {
    return { state: 'unverified', reason: 'byte-currency proof is self-referential — the inspector and the installed payload are the same tree, so drift cannot be independently proven' };
  }
  const missing = [];
  const drifted = [];
  for (const rel of walkShippedFiles(shippedRoot)) {
    const installedFile = join(installedRoot, ...rel.split('/'));
    if (!existsSync(installedFile)) { missing.push(rel); continue; }
    if (fileHash(installedFile) !== fileHash(join(shippedRoot, ...rel.split('/')))) drifted.push(rel);
  }
  if (missing.length) return { state: 'missing', reason: `installed payload is incomplete — missing ${firstFew(missing)}` };
  if (drifted.length) return { state: 'drift', reason: `installed payload differs from the shipped bytes — ${firstFew(drifted)}` };
  return { state: 'current', reason: 'installed payload matches the shipped bytes' };
}


/**
 * Byte-currency verification with a chain of custody (v1.1.4 T-A). Direct tree
 * comparison is the strongest proof and wins whenever it can run. When it
 * cannot — no canonical payload beside this inspector, or the inspector IS the
 * installed tree (self-referential guard) — the verdict falls back to the
 * recorded verification moment: installer machinery compared these exact bytes
 * against canonical ones it held in hand and recorded the manifest. A match
 * proves byte currency from any position; the reason always names the proof
 * source, never a bare claim.
 */
function byteCurrencyState(shippedRoot, installedRoot) {
  const tree = shippedTreeState(shippedRoot, installedRoot);
  if (tree.state !== 'unverified') return tree;
  const rec = verifyAgainstRecord(installedRoot);
  // When neither proof exists the reason must carry BOTH facts: why the direct
  // comparison cannot run here (canonical absent beside the inspector, or the
  // circular self-reference) AND that no verification moment is recorded — one
  // without the other is half the truth, and the self-reference naming is what
  // separates an honest impossibility from a missing readiness branch (RV7c).
  if (rec.state === 'unverified') {
    return { state: 'unverified', reason: `${tree.reason} — and no verification moment is recorded either; run the installer refresh so byte currency is measured with canonical bytes in hand` };
  }
  return rec;
}

export function canonicalPluginRoot(root) {
  const required = [
    'plugin.json',
    join('.claude-plugin', 'plugin.json'),
    join('.codex-plugin', 'plugin.json'),
    join('hooks', 'hooks.json'),
    join('hooks', 'codex.hooks.json'),
    join('scripts', 'gate-hook.mjs'),
  ];
  const complete = (root) => required.every((rel) => existsSync(join(root, rel)));
  // In a source checkout (or a self-contained setup-tna payload) the canonical
  // plugin tree is <ROOT>/plugin. When this very script is running from
  // <plugin>/scripts, ROOT already IS the plugin payload — looking for
  // <ROOT>/plugin there would invent a nested path and make every correct
  // plugin install unverifiable from its own payload.
  const nested = join(root, 'plugin');
  if (complete(nested)) return nested;
  return complete(root) ? root : null;
}

function opencodePluginState(root, cwd) {
  return byteCurrencyState(join(root, '.opencode', 'plugins', 'tna-gate'), join(cwd, '.opencode', 'plugins', 'tna-gate'));
}

export function claudeInstallPath() {
  const registry = join(homedir(), '.claude', 'plugins', 'installed_plugins.json');
  let parsed = null;
  try { parsed = JSON.parse(readFileSync(registry, 'utf8')); } catch { /* no registry */ }
  const entries = [];
  for (const [key, value] of Object.entries(parsed?.plugins ?? {})) {
    if (!key.startsWith('trust-no-agent@')) continue;
    for (const entry of Array.isArray(value) ? value : []) entries.push(entry);
  }
  if (!entries.length) return null;
  const entry = entries.find((e) => e?.installPath) ?? entries[0];
  return entry?.installPath ? String(entry.installPath) : null;
}

function claudePluginState(root) {
  const registry = join(homedir(), '.claude', 'plugins', 'installed_plugins.json');
  const located = claudeInstallPath();
  if (!located) {
    let parsed = null;
    try { parsed = JSON.parse(readFileSync(registry, 'utf8')); } catch { /* no registry */ }
    const entries = [];
    for (const [key, value] of Object.entries(parsed?.plugins ?? {})) {
      if (!key.startsWith('trust-no-agent@')) continue;
      for (const entry of Array.isArray(value) ? value : []) entries.push(entry);
    }
    if (!entries.length) {
      return { state: 'missing', reason: `no trust-no-agent entry is registered in ${registry}` };
    }
    return { state: 'unverified', reason: 'the Claude plugin registry entry carries no installPath' };
  }
  const entry = { installPath: located };
  return { ...byteCurrencyState(canonicalPluginRoot(root), String(entry.installPath)), installPath: String(entry.installPath) };
}

// ---- Factory droid (v1.1.4 T-B). Enablement evidence measured against the
// real binary 2026-12-15: installation writes one JSON file per plugin into
// ~/.factory/plugins/installed_plugins/ shaped
//   { pluginId: "trust-no-agent@<marketplace>", entry: { scope, installPath, ... } }
// and the payload lands in the cache tree the installPath names verbatim.
// The registry FILENAME carries a per-install hash, never stable — detection
// scans the directory, it never guesses names.
export function droidInstallEntries() {
  const dir = join(homedir(), '.factory', 'plugins', 'installed_plugins');
  let names = [];
  try { names = readdirSync(dir); } catch { return []; }
  const entries = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    let parsed = null;
    try { parsed = JSON.parse(readFileSync(join(dir, name), 'utf8')); } catch { continue; }
    if (typeof parsed?.pluginId === 'string' && parsed.pluginId.startsWith('trust-no-agent@')) entries.push(parsed);
  }
  return entries;
}

export function droidInstallPath() {
  const entries = droidInstallEntries();
  const entry = entries.find((e) => e?.entry?.installPath) ?? entries[0];
  return entry?.entry?.installPath ? String(entry.entry.installPath) : null;
}

// Droid byte-currency NEVER anchors at raw canonical — the cache bytes diverge
// from it by design through two measured deterministic transformations: the
// marketplace synthesis swaps the hooks manifest for the droid variant (droid
// rejects the claude-shape wrapper, probe-measured), and the CLI transposes
// .claude-plugin to .factory-plugin inside its cache (measured live on the
// first real install 2026-12-15). The honest anchor is the marketplace payload
// copy — the bytes the CLI actually consumed — compared through exactly the
// rename the CLI applies. Anything else reads the by-design divergence as
// drift, and because the byteCurrencyState short-circuit only falls through on
// 'unverified', the verification record would never be consulted in precisely
// the positions with the most information (measured: the owner machine's dev
// checkout read every droid layer missing while the record said current).
const DROID_PATH_REMAP = [['.claude-plugin', '.factory-plugin']];

function droidMarketplacePayload(home = homedir()) {
  return join(home, '.tna', 'marketplaces', 'trust-no-agent', 'payload');
}

function droidPluginState(root) {
  const located = droidInstallPath();
  if (!located) {
    const entries = droidInstallEntries();
    if (!entries.length) {
      return { state: 'missing', reason: `no trust-no-agent entry is registered in ${join(homedir(), '.factory', 'plugins', 'installed_plugins')}` };
    }
    return { state: 'unverified', reason: 'the droid plugin registration carries no installPath' };
  }
  // Direct measurement first: the marketplace payload and the cache both sit
  // on this machine, so the comparison needs no record at all — the strongest
  // proof form. The remap makes the comparison see through exactly the CLI's
  // install-time transposition, nothing else.
  const marketplace = droidMarketplacePayload();
  if (existsSync(marketplace)) {
    const cmp = comparePayloadToCanonical(marketplace, located, { pathRemap: DROID_PATH_REMAP });
    if (cmp.empty) return { state: 'unverified', reason: `the marketplace payload at ${marketplace} carries no files — the chain of custody is broken at the synthesis step`, installPath: located };
    if (cmp.match) return { state: 'current', reason: 'cache bytes match the marketplace payload the CLI consumed, compared through the measured install-time transposition', installPath: located };
    const driftNotes = [...cmp.missing.map((f) => `missing ${f}`), ...cmp.drifted.map((f) => `drifted ${f}`)].slice(0, 3).join(', ');
    return { state: 'drift', reason: `cache bytes diverge from the marketplace payload the CLI consumed — ${driftNotes} — re-run the installer refresh`, installPath: located };
  }
  // No marketplace copy beside us (a machine where the plugin was installed
  // elsewhere, or the synthesis was cleaned) — the verification record is the
  // only proof, and it carries the remap in its own data.
  const rec = verifyAgainstRecord(located);
  return { ...rec, installPath: located };
}

// Droid enablement: the probe measured no separate enable/disable registry —
// installation IS the enablement (user-scope plugins load in every project).
// The enablement check therefore reads the same registration the payload
// resolution does, but independently of byte currency: a registered plugin is
// enabled, its absence is missing. A disable surface, if droid grows one,
// belongs here the day it is measured — never invented ahead of the binary.
function droidPluginEnablement() {
  const entries = droidInstallEntries();
  if (!entries.length) return { state: 'missing', reason: 'no trust-no-agent registration exists in the droid installed_plugins registry' };
  return { state: 'enabled' };
}

function defaultClaudeManagedSettingsFile() {
  if (process.platform === 'darwin') return join('/Library/Application Support', 'ClaudeCode', 'managed-settings.json');
  if (process.platform === 'win32') return join('C:\\Program Files', 'ClaudeCode', 'managed-settings.json');
  return join('/etc', 'claude-code', 'managed-settings.json');
}

export function claudePluginEnablement(cwd, { managedFile = defaultClaudeManagedSettingsFile() } = {}) {
  const sources = [
    { scope: 'user', file: join(homedir(), '.claude', 'settings.json') },
    { scope: 'project', file: join(cwd, '.claude', 'settings.json') },
    { scope: 'local', file: join(cwd, '.claude', 'settings.local.json') },
    // Highest precedence. Server-managed and MDM sources are not reliably
    // visible to a static inspector; the file-based source is.
    { scope: 'managed', file: managedFile },
  ];
  let effective = null;
  for (const source of sources) {
    let parsed = null;
    try { parsed = JSON.parse(readFileSync(source.file, 'utf8')); } catch { continue; }
    // The plugin identity is the plugin NAME — the marketplace suffix is only
    // the delivery channel: the public marketplace registers
    // trust-no-agent@trust-no-agent while the installer-driven local channel
    // (v1.1.4 T-D) registers trust-no-agent@trust-no-agent-local. Keying the
    // literal public id reads the installer-converged machine as missing even
    // though it is enabled (measured in the T-D fixture). Scan by prefix; the
    // single-installation invariant keeps at most one match in practice.
    for (const [key, value] of Object.entries(parsed?.enabledPlugins ?? {})) {
      if (!key.startsWith('trust-no-agent@')) continue;
      if (typeof value === 'boolean') effective = { value, ...source };
    }
  }
  if (effective?.value === true) return { state: 'enabled', file: effective.file, scope: effective.scope };
  if (effective?.value === false) return { state: 'disabled', reason: `trust-no-agent is explicitly disabled by ${effective.scope} settings at ${effective.file}`, file: effective.file };
  return { state: 'missing', reason: 'trust-no-agent is installed but has no effective enabledPlugins=true registration in user, project, or local Claude settings', file: sources[0].file };
}

export function codexPluginCandidates() {
  const root = codexHome();
  const out = [];
  const cache = join(root, 'plugins', 'cache');
  const pushIfPlugin = (candidate) => {
    if (existsSync(join(candidate, '.codex-plugin', 'plugin.json')) && existsSync(join(candidate, 'plugin.json'))) out.push(candidate);
  };
  try {
    for (const marketplace of readdirSync(cache, { withFileTypes: true })) {
      if (!marketplace.isDirectory()) continue;
      const mroot = join(cache, marketplace.name);
      for (const plugin of readdirSync(mroot, { withFileTypes: true })) {
        if (!plugin.isDirectory()) continue;
        const proot = join(mroot, plugin.name);
        for (const version of readdirSync(proot, { withFileTypes: true })) {
          if (version.isDirectory()) pushIfPlugin(join(proot, version.name));
        }
      }
    }
  } catch { /* no cache layout */ }
  try {
    const marketplaces = join(root, '.tmp', 'marketplaces');
    for (const marketplace of readdirSync(marketplaces, { withFileTypes: true })) {
      if (marketplace.isDirectory()) pushIfPlugin(join(marketplaces, marketplace.name, 'plugin'));
    }
  } catch { /* no marketplace checkout layout */ }
  return out.filter((candidate) => {
    try { return JSON.parse(readFileSync(join(candidate, 'plugin.json'), 'utf8')).name === 'trust-no-agent'; }
    catch { return false; }
  });
}

function codexPluginState(root) {
  const candidates = codexPluginCandidates();
  if (!candidates.length) {
    return { state: 'missing', reason: `no installed trust-no-agent Codex plugin payload found under ${codexHome()}/plugins/cache or ${codexHome()}/.tmp/marketplaces` };
  }
  const states = candidates.map((candidate) => ({ candidate, ...byteCurrencyState(canonicalPluginRoot(root), candidate) }));
  const current = states.find((s) => s.state === 'current');
  if (current) return { ...current, installPath: current.candidate };
  const first = states[0];
  return { state: first.state, reason: first.reason, installPath: first.candidate };
}

function treeLayerState(tree) {
  return { state: tree.state === 'current' ? 'active' : tree.state, reason: tree.reason };
}

const PLUGIN_OUTPUT_TRIM = {
  claude: { event: 'PostToolUse', label: 'Claude', root: 'hooks' },
  droid: { event: 'PreToolUse', label: 'droid', root: 'top' },
  codex: { event: 'pre_tool_use', label: 'Codex', marker: 'scripts/output-trim.mjs', handler: 'output-trim' },
};

/** One manifest seam for plugin-style harnesses: event groups differ only by shape. */
function outputTrimManifestWired(installPath, { event, label, root }) {
  if (!installPath) return { wired: false, reason: `the ${label} plugin install path is unknown` };
  const hooksFile = join(String(installPath), 'hooks', 'hooks.json');
  let doc;
  try { doc = JSON.parse(readFileSync(hooksFile, 'utf8')); }
  catch { return { wired: false, reason: `the installed ${label} hook manifest is missing or unreadable at ${hooksFile}` }; }
  const groups = root === 'hooks' ? doc?.hooks?.[event] : doc?.[event];
  const wired = (Array.isArray(groups) ? groups : []).some((group) =>
    (group?.hooks ?? []).some((h) => /scripts[\\/]output-trim\.mjs"?$/.test(String(h?.command ?? ''))));
  if (!wired) return { wired: false, reason: `the installed ${label} hook manifest declares no ${event} output-trim handler` };
  return { wired: true };
}

function opencodeOutputTrimDisabled() {
  const env = process.env;
  const home = homedir();
  const configRoot = env.OPENCODE_CONFIG_DIR
    ? env.OPENCODE_CONFIG_DIR
    : join(env.XDG_CONFIG_HOME || join(home, '.config'), 'opencode');
  const flagPath = env.OUTPUT_TRIM_FLAG_PATH || join(configRoot, '.output-trim-active');
  try {
    if (readFileSync(flagPath, 'utf8').trim() === 'off') return `disabled by the OpenCode flag ${flagPath}`;
  } catch { /* no flag file */ }
  try {
    const cfgRoot = env.XDG_CONFIG_HOME ? join(env.XDG_CONFIG_HOME, 'output-trim') : join(home, '.config', 'output-trim');
    const cfg = JSON.parse(readFileSync(join(cfgRoot, 'config.json'), 'utf8'));
    if (cfg && String(cfg.defaultMode ?? '').toLowerCase() === 'off') return `disabled by defaultMode=off in ${join(cfgRoot, 'config.json')}`;
  } catch { /* default mode on */ }
  return '';
}

export function pluginHarnessLayerState(key, harness, cwd, root) {
  if (harness === 'opencode') {
    const wiring = inspectOpenCodeWiring(cwd);
    if (wiring.state === 'duplicate') return { state: 'duplicate', reason: wiring.reason };
    if (wiring.state === 'unverified') return { state: 'unverified', reason: wiring.reason };
    if (wiring.state === 'inert') return { state: 'missing', reason: wiring.reason };
    if (wiring.state === 'declined') return { state: 'declined', reason: wiring.reason };
    let base;
    if (wiring.state === 'explicit') {
      const registration = wiring.registration;
      if (!registration.target) return { state: 'unverified', reason: `explicit OpenCode registration ${registration.specifier} is not a local plugin directory, so byte currency cannot be inspected statically` };
      if (!existsSync(registration.target)) return { state: 'missing', reason: `explicit OpenCode plugin target is absent at ${registration.target}` };
      if (!registration.targetIsDirectory) return { state: 'unregistered', reason: `explicit OpenCode plugin target ${registration.target} is not a directory; OpenCode loads configured local plugin directories, so this registration is skipped` };
      base = treeLayerState(byteCurrencyState(join(root, '.opencode', 'plugins', 'tna-gate'), registration.target));
    } else {
      base = treeLayerState(opencodePluginState(root, cwd));
    }
    if (key === 'outputTrim' && base.state === 'active') {
      const off = opencodeOutputTrimDisabled();
      if (off) return { state: 'missing', reason: off };
      return { state: 'active', reason: `${base.reason}; OpenCode execute.after compressor is wired` };
    }
    return base;
  }
  if (harness === 'claude') {
    const payload = claudePluginState(root);
    const base = treeLayerState(payload);
    if (base.state !== 'active') return base;
    const enablement = claudePluginEnablement(cwd);
    if (enablement.state === 'disabled') return { state: 'declined', reason: enablement.reason };
    if (enablement.state !== 'enabled') return { state: 'missing', reason: enablement.reason };
    if (key === 'outputTrim') {
      const wired = outputTrimManifestWired(payload.installPath, PLUGIN_OUTPUT_TRIM.claude);
      if (!wired.wired) return { state: 'missing', reason: wired.reason };
      return { state: 'active', reason: `${payload.reason}; Claude enabledPlugins registration is present; PostToolUse output-trim handler is declared` };
    }
    return { state: 'active', reason: `${payload.reason}; Claude enabledPlugins registration is present` };
  }
  if (harness === 'droid') {
    const payload = droidPluginState(root);
    const base = treeLayerState(payload);
    if (base.state !== 'active') return base;
    const enablement = droidPluginEnablement();
    if (enablement.state !== 'enabled') return { state: 'missing', reason: enablement.reason };
    if (key === 'outputTrim') {
      const wired = outputTrimManifestWired(payload.installPath, PLUGIN_OUTPUT_TRIM.droid);
      if (!wired.wired) return { state: 'missing', reason: wired.reason };
      return { state: 'active', reason: `${payload.reason}; droid installed_plugins registration is present; PreToolUse output-trim handler is declared` };
    }
    return { state: 'active', reason: `${payload.reason}; droid installed_plugins registration is present` };
  }
  if (harness === 'codex') {
    const payload = codexPluginState(root);
    const base = treeLayerState(payload);
    if (base.state !== 'active') return base;
    const pluginId = codexPluginIdFromCachePath(payload.installPath) || 'trust-no-agent@trust-no-agent';
    const enablement = codexPluginEnablement(cwd, pluginId);
    if (enablement.state === 'disabled') return { state: 'declined', reason: enablement.reason };
    if (enablement.state !== 'enabled') return { state: 'unverified', reason: enablement.reason };
    const trimSpec = PLUGIN_OUTPUT_TRIM.codex;
    const layer = {
      floor: { event: 'session_start', marker: 'scripts/gate-hook.mjs', handler: 'gate-hook' },
      mandatoryGate: { event: 'user_prompt_submit', marker: 'scripts/gate-hook.mjs', handler: 'gate-hook' },
      veto: { event: 'pre_tool_use', marker: 'scripts/gate-hook.mjs', handler: 'gate-hook' },
      evidenceRecorder: { event: 'post_tool_use', marker: 'scripts/gate-hook.mjs', handler: 'gate-hook' },
      ledgerAppendOnly: { event: 'pre_tool_use', marker: 'scripts/gate-hook.mjs', handler: 'gate-hook' },
      outputTrim: trimSpec,
    }[key];
    if (!layer) return { state: 'unsupported' };
    const requirements = codexHookTrustRequirements(payload.installPath, pluginId);
    const requirement = requirements.find((r) => r.event === layer.event && r.command.includes(layer.marker));
    if (!requirement) {
      return { state: 'missing', reason: `the installed Codex hook manifest declares no ${layer.handler} handler for ${layer.event}` };
    }
    const trust = codexHookStates();
    if (trust.malformed || trust.conflict || trust.unsupported?.length) {
      return { state: 'unverified', reason: `Codex hook trust cannot be proven because ${trust.file} contains malformed, duplicate, conflicting, or unsupported TOML evidence` };
    }
    const trusted = trust.states.get(requirement.key);
    if (!trusted?.trustedHash) {
      return { state: 'missing', reason: `Codex trusted-hook registration for ${requirement.key} is absent in ${trust.file}` };
    }
    if (trusted.enabled === false) {
      return { state: 'missing', reason: `Codex hook ${requirement.key} is explicitly disabled in ${trust.file}` };
    }
    if (trusted.trustedHash !== requirement.currentHash) {
      return { state: 'missing', reason: `Codex trusted_hash for ${requirement.key} is stale — it does not match the current normalized hook definition` };
    }
    return { state: 'active', reason: `${payload.reason}; Codex hook trust matches the current normalized definition` };
  }
  return { state: 'unverified', reason: `no plugin-style readiness model for ${harness}` };
}
