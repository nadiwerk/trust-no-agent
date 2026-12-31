#!/usr/bin/env node
/**
 * Codex plugin readiness: normalized hook identity, trusted-project-aware
 * enablement, and conservative TOML evidence parsing. Separated from the
 * cross-plugin readiness aggregator because this boundary parser has one
 * coherent owner and is independently auditable. Zero dependencies.
 */
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const CODEX_PLUGIN_ID = 'trust-no-agent@trust-no-agent';
const CODEX_INSTALLER_PLUGIN_ID = 'trust-no-agent@trust-no-agent-codex';
const CODEX_PLUGIN_IDS = [CODEX_PLUGIN_ID, CODEX_INSTALLER_PLUGIN_ID];
const CODEX_HOOK_SOURCE = 'hooks/codex.hooks.json';
const CODEX_EVENT_LABELS = {
  SessionStart: 'session_start',
  UserPromptSubmit: 'user_prompt_submit',
  PreToolUse: 'pre_tool_use',
  PostToolUse: 'post_tool_use',
};

/** Codex resolves its config, cache and skills from CODEX_HOME when set. */
export function codexHome(env = process.env) {
  const override = typeof env.CODEX_HOME === 'string' ? env.CODEX_HOME.trim() : '';
  return override || join(homedir(), '.codex');
}

export function codexConfigPath(env = process.env) {
  return join(codexHome(env), 'config.toml');
}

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

export function codexHookTrustRequirements(installPath, pluginId = CODEX_PLUGIN_ID) {
  let parsed = null;
  try { parsed = JSON.parse(readFileSync(join(installPath, 'hooks', 'codex.hooks.json'), 'utf8')); } catch { return []; }
  const effectivePluginId = pluginId || CODEX_PLUGIN_ID;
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
          key: `${effectivePluginId}:${CODEX_HOOK_SOURCE}:${eventLabel}:${groupIndex}:${handlerIndex}`,
          currentHash,
        });
      });
    });
  }
  return out;
}

// The write side lives in ./codex-hook-trust.mjs — re-exported here so the
// codex-config boundary keeps one import surface for consumers that predate
// the split.
export { codexPluginContentHash, codexTrustEntries, codexPluginIdFromCachePath, writeCodexHookTrust } from './codex-hook-trust.mjs';

// Codex config is trust-boundary input. Regexing raw TOML lets multiline
// strings forge table headers or boolean assignments, so structure extraction
// first strips comments and multiline-string bodies while preserving the
// single-line quoted strings used by table keys. This is a conservative
// structural subset: malformed/unterminated input is treated as unprovable,
// never as valid enablement or hook-trust evidence.
function multilineEndIndex(line, start, delimiter) {
  if (delimiter === "'''") return line.indexOf(delimiter, start);
  let index = start;
  while ((index = line.indexOf(delimiter, index)) !== -1) {
    let backslashes = 0;
    for (let i = index - 1; i >= 0 && line[i] === '\\'; i--) backslashes++;
    if (backslashes % 2 === 0) return index;
    index++;
  }
  return -1;
}

function sanitizeTomlStructure(text) {
  const outLines = [];
  let multiline = null;
  let malformed = false;
  for (const sourceLine of String(text).split(/\r?\n/)) {
    const tableHeaderLine = /^\s*\[/.test(sourceLine);
    let out = '';
    let i = 0;
    while (i < sourceLine.length) {
      if (multiline) {
        const end = multilineEndIndex(sourceLine, i, multiline);
        if (end === -1) { i = sourceLine.length; continue; }
        multiline = null;
        i = end + 3;
        continue;
      }
      const ch = sourceLine[i];
      if (ch === '#') break;
      if (sourceLine.startsWith('"""', i)) { multiline = '"""'; i += 3; continue; }
      if (sourceLine.startsWith("'''", i)) { multiline = "'''"; i += 3; continue; }
      if (ch === '"' || ch === "'") {
        const quote = ch;
        // Quoted table keys are structure and must survive; string VALUES are
        // data, so their brackets/comment characters must never truncate or
        // invent TOML structure for the conservative key parser below.
        out += ch;
        i++;
        let closed = false;
        while (i < sourceLine.length) {
          const c = sourceLine[i];
          if (tableHeaderLine || (c !== '[' && c !== ']')) out += c;
          if (quote === '"' && c === '\\') {
            if (i + 1 < sourceLine.length && (tableHeaderLine || (sourceLine[i + 1] !== '[' && sourceLine[i + 1] !== ']'))) out += sourceLine[i + 1];
            i += 2;
            continue;
          }
          i++;
          if (c === quote) { closed = true; break; }
        }
        if (!closed) malformed = true;
        continue;
      }
      out += ch;
      i++;
    }
    outLines.push(out);
  }
  if (multiline) malformed = true;
  return { text: outLines.join('\n'), malformed };
}

function splitTomlDottedKey(text) {
  const parts = [];
  let current = '';
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      current += ch;
      if (quote === '"' && ch === '\\' && i + 1 < text.length) current += text[++i];
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; current += ch; continue; }
    if (ch === '.') { parts.push(current.trim()); current = ''; continue; }
    current += ch;
  }
  parts.push(current.trim());
  return parts.filter(Boolean);
}

function normalizedTomlTableName(name) {
  return splitTomlDottedKey(name).join('.');
}

function unquoteTomlKey(part) {
  const text = String(part ?? '').trim();
  if (text.length >= 2 && ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'")))) return text.slice(1, -1);
  return text;
}

function splitTomlAssignment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (quote === '"' && ch === '\\') i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '=') return { key: line.slice(0, i).trim(), value: line.slice(i + 1).trim() };
  }
  return null;
}

function relevantStructuralAssignment(currentTable, keyParts) {
  const first = unquoteTomlKey(keyParts[0]);
  if (!currentTable) return ['plugins', 'features', 'hooks', 'projects'].includes(first);
  const currentParts = splitTomlDottedKey(currentTable).map(unquoteTomlKey);
  if (currentParts.length !== 1) return false;
  if (currentParts[0] === 'plugins') return keyParts.length === 1 && [...CODEX_PLUGIN_IDS, '_default'].includes(first);
  if (currentParts[0] === 'hooks') return first === 'state';
  if (currentParts[0] === 'projects') return keyParts.length === 1;
  return false;
}

function relevantDottedStructuralAssignment(currentTable, keyParts) {
  const first = unquoteTomlKey(keyParts[0]);
  if (!currentTable) return keyParts.length === 2 && ['plugins', 'hooks', 'projects'].includes(first);
  const currentParts = splitTomlDottedKey(currentTable).map(unquoteTomlKey);
  return currentParts.length === 1 && currentParts[0] === 'hooks' && first === 'state' && keyParts.length === 2;
}

function analyzeToml(text) {
  const tables = [];
  const byName = new Map();
  const unsupported = [];
  const ensureTable = (name, physical = false) => {
    let table = byName.get(name);
    if (!table) {
      table = { name, body: '', physical: 0 };
      byName.set(name, table);
      tables.push(table);
    }
    if (physical) table.physical++;
    return table;
  };
  let current = null;
  let arrayDepth = 0;
  for (const line of String(text).split('\n')) {
    const doubleHeader = arrayDepth === 0 && /^\s*\[\[[^\]]+\]\]\s*$/.test(line);
    if (doubleHeader) { current = null; continue; }
    const header = arrayDepth === 0 ? /^\s*\[\s*([^\]]+?)\s*\]\s*$/.exec(line) : null;
    if (header) {
      current = ensureTable(normalizedTomlTableName(header[1]), true);
      continue;
    }

    const assignment = arrayDepth === 0 ? splitTomlAssignment(line) : null;
    if (assignment?.key) {
      const keyParts = splitTomlDottedKey(assignment.key);
      if (keyParts.length > 1) {
        if (relevantDottedStructuralAssignment(current?.name ?? null, keyParts) && /^[[{]/.test(assignment.value)) {
          unsupported.push(`${current ? `${current.name}.` : ''}${keyParts.join('.')}`);
        }
        const relativeTable = keyParts.slice(0, -1).join('.');
        const logicalName = current ? `${current.name}.${relativeTable}` : relativeTable;
        ensureTable(logicalName).body += `${keyParts[keyParts.length - 1]} = ${assignment.value}\n`;
      } else {
        if (relevantStructuralAssignment(current?.name ?? null, keyParts) && /^[[{]/.test(assignment.value)) {
          unsupported.push(`${current ? `${current.name}.` : ''}${keyParts.join('.')}`);
        }
        if (current) current.body += `${line}\n`;
      }
    } else if (current) current.body += `${line}\n`;

    for (const ch of line) {
      if (ch === '[') arrayDepth++;
      else if (ch === ']') arrayDepth = Math.max(0, arrayDepth - 1);
    }
  }
  return { tables, unsupported };
}

function tomlTables(text) {
  return analyzeToml(text).tables;
}

function namedTomlTables(text, name) {
  const analysis = analyzeToml(text);
  const matches = analysis.tables.filter((table) => table.name === name);
  return { tables: matches, conflict: matches.some((table) => table.physical > 1), unsupported: analysis.unsupported };
}

export function codexHookStates() {
  const file = codexConfigPath();
  let rawText = '';
  try { rawText = readFileSync(file, 'utf8'); } catch { return { states: new Map(), file, text: '', malformed: false, conflict: false }; }
  const structure = sanitizeTomlStructure(rawText);
  const text = structure.text;
  const states = new Map();
  const analysis = analyzeToml(text);
  let conflict = false;
  for (const table of analysis.tables) {
    const header = /^hooks\.state\."([^"]+)"$/.exec(table.name);
    if (!header) continue;
    const key = header[1];
    if (!CODEX_PLUGIN_IDS.some((id) => key.startsWith(`${id}:${CODEX_HOOK_SOURCE}:`))) continue;
    if (table.physical > 1 || states.has(key)) conflict = true;
    const trustedMatches = [...table.body.matchAll(/^\s*trusted_hash\s*=\s*"([^"]+)"\s*$/gm)];
    const enabledMatches = [...table.body.matchAll(/^\s*enabled\s*=\s*(true|false)\s*$/gm)];
    if (trustedMatches.length > 1 || enabledMatches.length > 1) conflict = true;
    states.set(key, {
      trustedHash: trustedMatches[0]?.[1] ?? '',
      enabled: enabledMatches[0] ? enabledMatches[0][1] === 'true' : null,
    });
  }
  return { states, file, text, malformed: structure.malformed, conflict, unsupported: analysis.unsupported };
}

function boolFieldInfo(section, key) {
  const assignments = [...String(section ?? '').matchAll(new RegExp(`^\\s*${key}\\s*=`, 'gm'))];
  const matches = [...String(section ?? '').matchAll(new RegExp(`^\\s*${key}\\s*=\\s*(true|false)\\s*$`, 'gm'))];
  return {
    value: matches.length === 1 && assignments.length === 1 ? matches[0][1] === 'true' : null,
    conflict: assignments.length > 1 || assignments.length !== matches.length,
  };
}

function codexFeatureSettings(text) {
  const featureTables = namedTomlTables(text, 'features');
  const feature = featureTables.tables[0]?.body ?? '';
  const hooks = boolFieldInfo(feature, 'hooks');
  const legacyHooks = boolFieldInfo(feature, 'codex_hooks');
  const plugins = boolFieldInfo(feature, 'plugins');
  return {
    hooks: hooks.value ?? legacyHooks.value,
    plugins: plugins.value,
    conflict: featureTables.conflict || hooks.conflict || legacyHooks.conflict || plugins.conflict,
  };
}

function codexPluginSettings(text, pluginId = CODEX_PLUGIN_ID) {
  const explicitTables = namedTomlTables(text, `plugins."${pluginId || CODEX_PLUGIN_ID}"`);
  const fallbackTables = namedTomlTables(text, 'plugins._default');
  const explicit = boolFieldInfo(explicitTables.tables[0]?.body ?? '', 'enabled');
  const fallbackInfo = boolFieldInfo(fallbackTables.tables[0]?.body ?? '', 'enabled');
  return {
    explicit: explicit.value,
    fallback: fallbackInfo.value,
    conflict: explicitTables.conflict || fallbackTables.conflict || explicit.conflict || fallbackInfo.conflict,
  };
}

function firstDefined(...values) {
  return values.find((value) => value !== null && value !== undefined);
}

function codexTrustedProjectConfig(cwd, userText) {
  const projectConfig = join(cwd, '.codex', 'config.toml');
  if (!existsSync(projectConfig)) return null;
  let conflict = false;
  let matched = false;
  const seen = new Set();
  for (const table of tomlTables(userText)) {
    const header = /^projects\."([^"]+)"$/.exec(table.name);
    if (!header) continue;
    const projectPath = header[1];
    if (table.physical > 1 || seen.has(projectPath)) conflict = true;
    seen.add(projectPath);
    const trustMatches = [...table.body.matchAll(/^\s*trust_level\s*=\s*"([^"]+)"\s*$/gm)];
    if (trustMatches.length > 1) conflict = true;
    if (trustMatches[0]?.[1] !== 'trusted') continue;
    if (resolve(projectPath) === resolve(cwd)) matched = true;
  }
  if (!matched) return null;
  return { path: projectConfig, conflict };
}

export function codexPluginEnablement(cwd, pluginId = CODEX_PLUGIN_ID) {
  const file = codexConfigPath();
  let rawText = '';
  try { rawText = readFileSync(file, 'utf8'); } catch { return { state: 'unverified', reason: `Codex plugin enablement cannot be proven because ${file} is absent`, file }; }
  const userStructure = sanitizeTomlStructure(rawText);
  if (userStructure.malformed) return { state: 'unverified', reason: `Codex plugin enablement cannot be proven because ${file} contains malformed or unterminated TOML string structure`, file };
  const text = userStructure.text;
  if (analyzeToml(text).unsupported.length) return { state: 'unverified', reason: `Codex config ${file} uses inline-table or non-canonical structural syntax outside the supported static subset; effective enablement cannot be proven`, file };
  const projectTrust = codexTrustedProjectConfig(cwd, text);
  if (projectTrust?.conflict) return { state: 'unverified', reason: `Codex trusted-project entries in ${file} are duplicate or conflicting; effective project enablement cannot be proven`, file };
  const projectConfig = projectTrust?.path ?? null;
  let projectText = '';
  if (projectConfig) {
    try {
      const projectStructure = sanitizeTomlStructure(readFileSync(projectConfig, 'utf8'));
      if (projectStructure.malformed) return { state: 'unverified', reason: `trusted project Codex config ${projectConfig} contains malformed or unterminated TOML string structure`, file: projectConfig };
      if (analyzeToml(projectStructure.text).unsupported.length) return { state: 'unverified', reason: `trusted project Codex config ${projectConfig} uses inline-table or non-canonical structural syntax outside the supported static subset`, file: projectConfig };
      projectText = projectStructure.text;
    } catch { projectText = ''; }
  }
  const userFeatures = codexFeatureSettings(text);
  const projectFeatures = codexFeatureSettings(projectText);
  if (userFeatures.conflict) return { state: 'unverified', reason: `Codex feature gates in ${file} contain duplicate or invalid keys; effective enablement cannot be proven`, file };
  if (projectFeatures.conflict) return { state: 'unverified', reason: `trusted project Codex config ${projectConfig} contains duplicate or invalid feature keys; effective enablement cannot be proven`, file: projectConfig };
  // Config layers merge key-by-key: a trusted project may override the same
  // feature key, but a plugin enablement flag never erases an unrelated global
  // hooks/plugins feature gate left in force by the user layer.
  const effectiveHooks = firstDefined(projectFeatures.hooks, userFeatures.hooks, true);
  const effectivePlugins = firstDefined(projectFeatures.plugins, userFeatures.plugins, true);
  if (!effectiveHooks || !effectivePlugins) {
    const disabledKey = !effectiveHooks ? 'hooks' : 'plugins';
    const source = projectFeatures[disabledKey] === false ? projectConfig : file;
    return { state: 'disabled', reason: `Codex feature ${disabledKey} is disabled in the effective configuration (${source})`, file: source };
  }
  const userPlugin = codexPluginSettings(text, pluginId);
  const projectPlugin = codexPluginSettings(projectText, pluginId);
  if (userPlugin.conflict) return { state: 'unverified', reason: `Codex plugin enablement in ${file} contains duplicate keys; effective enablement cannot be proven`, file };
  if (projectPlugin.conflict) return { state: 'unverified', reason: `trusted project Codex config ${projectConfig} contains duplicate or invalid plugin enablement keys; effective enablement cannot be proven`, file: projectConfig };
  // Explicit per-plugin settings outrank `_default` policy across the merged
  // effective config; within the same specificity, trusted project config is
  // the higher-precedence layer.
  const effectivePlugin = firstDefined(projectPlugin.explicit, userPlugin.explicit, projectPlugin.fallback, userPlugin.fallback);
  const source = projectPlugin.explicit !== null || (projectPlugin.explicit === null && userPlugin.explicit === null && projectPlugin.fallback !== null) ? projectConfig : file;
  if (effectivePlugin === true) return { state: 'enabled', file: source, scope: source === projectConfig ? 'project' : 'user' };
  if (effectivePlugin === false) return { state: 'disabled', reason: `trust-no-agent is disabled by the effective Codex plugin configuration (${source})`, file: source };
  return { state: 'unverified', reason: `Codex plugin enablement is implicit or missing in ${file}; effective enablement cannot be proven`, file };
}
