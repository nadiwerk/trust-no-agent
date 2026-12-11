#!/usr/bin/env node
/**
 * Plugin-style install readiness for OpenCode, Claude, and Codex.
 *
 * This module is deliberately dependency-free and self-contained because it is
 * mirrored into installer payloads beside onboarding.mjs. It inspects only
 * installation evidence: payload bytes, harness registration/enablement, and
 * Codex's normalized hook-trust identity. It never treats presence alone as a
 * live-host proof.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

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
  if (drifted.length) return { state: 'unverified', reason: `installed payload differs from the shipped bytes — ${firstFew(drifted)}` };
  return { state: 'current', reason: 'installed payload matches the shipped bytes' };
}

function canonicalPluginRoot(root) {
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
  return shippedTreeState(join(root, '.opencode', 'plugins', 'tna-gate'), join(cwd, '.opencode', 'plugins', 'tna-gate'));
}

function claudePluginState(root) {
  const registry = join(homedir(), '.claude', 'plugins', 'installed_plugins.json');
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
  const entry = entries.find((e) => e?.installPath) ?? entries[0];
  if (!entry?.installPath) {
    return { state: 'unverified', reason: 'the Claude plugin registry entry carries no installPath' };
  }
  return { ...shippedTreeState(canonicalPluginRoot(root), String(entry.installPath)), installPath: String(entry.installPath) };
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
    const value = parsed?.enabledPlugins?.['trust-no-agent@trust-no-agent'];
    if (typeof value === 'boolean') effective = { value, ...source };
  }
  if (effective?.value === true) return { state: 'enabled', file: effective.file, scope: effective.scope };
  if (effective?.value === false) return { state: 'disabled', reason: `trust-no-agent is explicitly disabled by ${effective.scope} settings at ${effective.file}`, file: effective.file };
  return { state: 'missing', reason: 'trust-no-agent is installed but has no effective enabledPlugins=true registration in user, project, or local Claude settings', file: sources[0].file };
}

function codexPluginCandidates() {
  const home = homedir();
  const out = [];
  const cache = join(home, '.codex', 'plugins', 'cache');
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
    const marketplaces = join(home, '.codex', '.tmp', 'marketplaces');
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
    return { state: 'missing', reason: 'no installed trust-no-agent Codex plugin payload found under ~/.codex/plugins/cache or ~/.codex/.tmp/marketplaces' };
  }
  const states = candidates.map((candidate) => ({ candidate, ...shippedTreeState(canonicalPluginRoot(root), candidate) }));
  const current = states.find((s) => s.state === 'current');
  if (current) return { ...current, installPath: current.candidate };
  const first = states[0];
  return { state: first.state, reason: first.reason, installPath: first.candidate };
}

const CODEX_PLUGIN_ID = 'trust-no-agent@trust-no-agent';
const CODEX_HOOK_SOURCE = 'hooks/codex.hooks.json';
const CODEX_EVENT_LABELS = {
  SessionStart: 'session_start',
  UserPromptSubmit: 'user_prompt_submit',
  PreToolUse: 'pre_tool_use',
  PostToolUse: 'post_tool_use',
};

function canonicalJson(value) {
  if (Array.isArray(value)) return value.map(canonicalJson);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalJson(value[key])]));
  }
  return value;
}

/** Codex hashes the normalized handler identity, not the hook file bytes. */
export function codexCommandHookHash(eventLabel, group, handler) {
  if (handler?.type !== 'command' || typeof handler.command !== 'string' || !handler.command.trim()) return null;
  const timeout = Math.max(1, Number.isFinite(handler.timeout) ? handler.timeout : 600);
  const normalized = {
    type: 'command',
    command: handler.command,
    timeout,
    async: handler.async === true,
    ...(typeof handler.statusMessage === 'string' ? { statusMessage: handler.statusMessage } : {}),
  };
  const contextEvents = new Set(['pre_tool_use', 'post_tool_use', 'session_start', 'user_prompt_submit', 'subagent_start']);
  if (contextEvents.has(eventLabel) && Number.isInteger(handler.additionalContextLimit) && handler.additionalContextLimit !== 2500) {
    normalized.additionalContextLimit = handler.additionalContextLimit;
  }
  const identity = {
    event_name: eventLabel,
    ...(typeof group?.matcher === 'string' ? { matcher: group.matcher } : {}),
    hooks: [normalized],
  };
  return `sha256:${createHash('sha256').update(JSON.stringify(canonicalJson(identity))).digest('hex')}`;
}

function codexHookTrustRequirements(installPath) {
  let parsed = null;
  try { parsed = JSON.parse(readFileSync(join(installPath, 'hooks', 'codex.hooks.json'), 'utf8')); } catch { return []; }
  const out = [];
  for (const [eventName, eventLabel] of Object.entries(CODEX_EVENT_LABELS)) {
    const groups = Array.isArray(parsed?.hooks?.[eventName]) ? parsed.hooks[eventName] : [];
    groups.forEach((group, groupIndex) => {
      const handlers = Array.isArray(group?.hooks) ? group.hooks : [];
      handlers.forEach((handler, handlerIndex) => {
        const currentHash = codexCommandHookHash(eventLabel, group, handler);
        if (!currentHash) return;
        out.push({
          event: eventLabel,
          groupIndex,
          handlerIndex,
          command: handler.command,
          key: `${CODEX_PLUGIN_ID}:${CODEX_HOOK_SOURCE}:${eventLabel}:${groupIndex}:${handlerIndex}`,
          currentHash,
        });
      });
    });
  }
  return out;
}

function codexHookStates() {
  const file = join(homedir(), '.codex', 'config.toml');
  let text = '';
  try { text = readFileSync(file, 'utf8'); } catch { return { states: new Map(), file, text: '' }; }
  const states = new Map();
  const re = /\[hooks\.state\."([^"]+)"\]([^\[]*)/g;
  for (const match of text.matchAll(re)) {
    const key = match[1];
    if (!key.startsWith(`${CODEX_PLUGIN_ID}:${CODEX_HOOK_SOURCE}:`)) continue;
    const trusted = /trusted_hash\s*=\s*"([^"]+)"/.exec(match[2]);
    const enabled = /^\s*enabled\s*=\s*(true|false)\s*$/m.exec(match[2]);
    states.set(key, {
      trustedHash: trusted ? trusted[1] : '',
      enabled: enabled ? enabled[1] === 'true' : null,
    });
  }
  return { states, file, text };
}

function codexPluginEnablement() {
  const file = join(homedir(), '.codex', 'config.toml');
  let text = '';
  try { text = readFileSync(file, 'utf8'); } catch { return { state: 'unverified', reason: `Codex plugin enablement cannot be proven because ${file} is absent`, file }; }
  const feature = /\[features\]([^\[]*)/.exec(text);
  if (feature && /^\s*(hooks|plugins)\s*=\s*false\s*$/m.test(feature[1])) {
    return { state: 'disabled', reason: `Codex hooks/plugins are disabled in the [features] table of ${file}`, file };
  }
  const table = /\[plugins\."trust-no-agent@trust-no-agent"\]([^\[]*)/.exec(text);
  if (table) {
    const enabled = /^\s*enabled\s*=\s*(true|false)\s*$/m.exec(table[1]);
    if (enabled?.[1] === 'true') return { state: 'enabled', file };
    if (enabled?.[1] === 'false') return { state: 'disabled', reason: `trust-no-agent is explicitly disabled in ${file}`, file };
  }
  const fallback = /\[plugins\._default\]([^\[]*)/.exec(text);
  if (fallback && /^\s*enabled\s*=\s*false\s*$/m.test(fallback[1])) {
    return { state: 'disabled', reason: `Codex plugins default to disabled in ${file} and trust-no-agent has no explicit enablement override`, file };
  }
  return { state: 'unverified', reason: `Codex plugin enablement is implicit or missing in ${file}; effective enablement cannot be proven`, file };
}

function treeLayerState(tree) {
  return { state: tree.state === 'current' ? 'active' : tree.state, reason: tree.reason };
}

export function pluginHarnessLayerState(key, harness, cwd, root) {
  if (harness === 'opencode') return treeLayerState(opencodePluginState(root, cwd));
  if (harness === 'claude') {
    const payload = claudePluginState(root);
    const base = treeLayerState(payload);
    if (base.state !== 'active') return base;
    const enablement = claudePluginEnablement(cwd);
    if (enablement.state !== 'enabled') return { state: 'missing', reason: enablement.reason };
    return { state: 'active', reason: `${payload.reason}; Claude enabledPlugins registration is present` };
  }
  if (harness === 'codex') {
    const payload = codexPluginState(root);
    const base = treeLayerState(payload);
    if (base.state !== 'active') return base;
    const enablement = codexPluginEnablement();
    if (enablement.state === 'disabled') return { state: 'missing', reason: enablement.reason };
    if (enablement.state !== 'enabled') return { state: 'unverified', reason: enablement.reason };
    const event = {
      floor: 'session_start',
      mandatoryGate: 'user_prompt_submit',
      veto: 'pre_tool_use',
      evidenceRecorder: 'post_tool_use',
      ledgerAppendOnly: 'pre_tool_use',
    }[key];
    if (!event) return { state: 'unsupported' };
    const requirements = codexHookTrustRequirements(payload.installPath);
    const requirement = requirements.find((r) => r.event === event && r.command.includes('scripts/gate-hook.mjs'));
    if (!requirement) {
      return { state: 'missing', reason: `the installed Codex hook manifest declares no gate-hook handler for ${event}` };
    }
    const trust = codexHookStates();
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
