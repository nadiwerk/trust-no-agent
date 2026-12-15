#!/usr/bin/env node
/**
 * OpenCode wiring boundary for trust-no-agent readiness.
 *
 * Data-only inspection of auto-discovery and explicit plugin registration.
 * Project-controlled files are read as bytes/text only, never executed. This
 * module rides beside onboarding/plugin-readiness in installer payloads.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirHash, dirResourceKey } from './ownership-registry.mjs';

// ---- OpenCode wiring boundary ----
// TNA's installer owns the project auto-discovery copy at
// .opencode/plugins/tna-gate. OpenCode can ALSO load the same plugin through
// explicit `plugin`/`plugins` entries in JSON(C) config. Upstream deduplication
// is version- and name-dependent, so simultaneous registrations are defects
// rather than assumed to collapse safely.
function stripJsonc(text) {
  let out = '';
  let quote = '';
  let escaped = false;
  let lineComment = false;
  let blockComment = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (lineComment) {
      if (ch === '\n') { lineComment = false; out += ch; }
      continue;
    }
    if (blockComment) {
      if (ch === '*' && next === '/') { blockComment = false; i++; }
      continue;
    }
    if (quote) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; out += ch; continue; }
    if (ch === '/' && next === '/') { lineComment = true; i++; continue; }
    if (ch === '/' && next === '*') { blockComment = true; i++; continue; }
    out += ch;
  }
  // JSONC permits trailing commas. Remove only commas outside strings whose
  // next significant character closes an object/array.
  let clean = '';
  quote = ''; escaped = false;
  for (let i = 0; i < out.length; i++) {
    const ch = out[i];
    if (quote) {
      clean += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; clean += ch; continue; }
    if (ch === ',') {
      let j = i + 1;
      while (/\s/.test(out[j] ?? '')) j++;
      if (out[j] === '}' || out[j] === ']') continue;
    }
    clean += ch;
  }
  return clean;
}

function parseJsoncConfig(file) {
  try { return { parsed: JSON.parse(stripJsonc(readFileSync(file, 'utf8'))) }; }
  catch (err) { return { error: err?.message ?? String(err) }; }
}

function ancestorChain(cwd) {
  const nearestFirst = [];
  let current = resolve(cwd);
  while (true) {
    nearestFirst.push(current);
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return nearestFirst.reverse();
}

function openCodeConfigFiles(cwd, home) {
  const files = [];
  const seen = new Set();
  const addConfigs = (base, scope, names = ['opencode.json', 'opencode.jsonc']) => {
    for (const name of names) {
      const file = join(base, name);
      const key = resolve(file);
      if (seen.has(key)) continue;
      seen.add(key);
      files.push({ file, scope });
    }
  };
  const xdgConfig = process.env.XDG_CONFIG_HOME || join(home, '.config');
  addConfigs(join(xdgConfig, 'opencode'), 'global-xdg', ['config.json', 'opencode.json', 'opencode.jsonc']);
  if (process.env.OPENCODE_CONFIG) {
    const customFile = resolve(cwd, process.env.OPENCODE_CONFIG);
    if (!seen.has(customFile)) {
      seen.add(customFile);
      files.push({ file: customFile, scope: 'custom-config' });
    }
  }
  const ancestors = ancestorChain(cwd);
  // Direct root configs are one precedence group, farthest to nearest. Every
  // `.opencode` config then supersedes every direct config, again farthest to
  // nearest. This is upstream's upward-search order, not just the cwd pair.
  for (const base of ancestors) addConfigs(base, base === resolve(cwd) ? 'project' : 'project-ancestor');
  for (const base of ancestors) addConfigs(join(base, '.opencode'), base === resolve(cwd) ? 'project-.opencode' : 'project-ancestor-.opencode');
  // ~/.opencode is a second valid global directory in current OpenCode and is
  // applied after project-local config in upstream's directory scan.
  addConfigs(join(home, '.opencode'), 'global-.opencode');
  if (process.env.OPENCODE_CONFIG_DIR) addConfigs(resolve(cwd, process.env.OPENCODE_CONFIG_DIR), 'custom-config-dir');
  return files;
}

function entrySpecifier(entry) {
  if (typeof entry === 'string') return entry;
  if (Array.isArray(entry) && typeof entry[0] === 'string') return entry[0];
  if (entry && typeof entry === 'object' && typeof entry.package === 'string') return entry.package;
  return '';
}

function openCodePluginEntries(parsed) {
  const out = [];
  // `plugin` is the legacy key used by the v2.0.x line TNA originally proved;
  // current upstream schema uses `plugins`. Both are detection input because
  // mixed-version adopter machines exist.
  for (const key of ['plugin', 'plugins']) {
    for (const entry of Array.isArray(parsed?.[key]) ? parsed[key] : []) {
      const specifier = entrySpecifier(entry);
      if (!specifier) continue;
      if (specifier.startsWith('-')) out.push({ key, entry, specifier: specifier.slice(1), control: 'remove' });
      else if (specifier === '*') out.push({ key, entry, specifier, control: 'enable' });
      else out.push({ key, entry, specifier });
    }
  }
  return out;
}

function resolveOpenCodeSpecifier(specifier, configFile) {
  let value = specifier;
  if (value.startsWith('file://')) {
    try { value = fileURLToPath(value); } catch { return null; }
  }
  if (value.startsWith('.') || value.startsWith('/') || isAbsolute(value) || /^[A-Za-z]:[\\/]/.test(value)) {
    return resolve(dirname(configFile), value);
  }
  return null;
}

function pathInside(root, target) {
  const rel = relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function looksLikeTnaSpecifier(specifier) {
  const lower = specifier.toLowerCase();
  return lower.includes('trust-no-agent') || lower.includes('tna-gate');
}


// Read-only identity probe. A plugin directory may be vendored under any
// name; execute nothing, but recognize the TNA payload by its structural
// files or by the trust-no-agent marker in its entry metadata.
function targetLooksLikeTnaPayload(target) {
  try {
    const st = statSync(target);
    if (st.isDirectory()) {
      if (existsSync(join(target, 'tna-gate.mjs')) && existsSync(join(target, 'tna-store.mjs'))) return true;
      for (const name of ['index.js', 'index.ts', 'package.json']) {
        const file = join(target, name);
        if (existsSync(file) && readFileSync(file, 'utf8').slice(0, 32768).toLowerCase().includes('trust-no-agent')) return true;
      }
      return false;
    }
    if (st.isFile()) {
      const text = readFileSync(target, 'utf8').slice(0, 32768).toLowerCase();
      return text.includes('trust-no-agent') || text.includes('tna-gate');
    }
  } catch { /* unreadable/absent targets cannot identify the payload */ }
  return false;
}

function discoverForeignOpenCodeAutoPlugins(cwd, home) {
  const xdgConfig = process.env.XDG_CONFIG_HOME || join(home, '.config');
  const roots = [{ base: join(xdgConfig, 'opencode'), scope: 'global-xdg-auto', dirNames: ['plugins', 'plugin'] }];
  const seenRoots = new Set([resolve(roots[0].base)]);
  const addRoot = (base, scope, dirNames) => {
    const key = `${resolve(base)}:${dirNames.join(',')}`;
    if (seenRoots.has(key)) return;
    seenRoots.add(key);
    roots.push({ base, scope, dirNames });
  };
  for (const ancestor of ancestorChain(cwd)) {
    const base = join(ancestor, '.opencode');
    if (resolve(ancestor) === resolve(cwd)) {
      // The plural project directory is TNA's canonical install path. The
      // legacy singular sibling still auto-loads in OpenCode, so it is foreign
      // ownership that must not become an invisible second gate.
      addRoot(base, 'project-legacy-singular-auto', ['plugin']);
      addRoot(base, 'project-plural-foreign-auto', ['plugins']);
    } else {
      addRoot(base, 'project-ancestor-auto', ['plugins', 'plugin']);
    }
  }
  addRoot(join(home, '.opencode'), 'global-.opencode-auto', ['plugins', 'plugin']);
  if (process.env.OPENCODE_CONFIG_DIR) addRoot(resolve(cwd, process.env.OPENCODE_CONFIG_DIR), 'custom-config-dir-auto', ['plugins', 'plugin']);
  const found = [];
  const seenTargets = new Set();
  for (const root of roots) {
    for (const dirName of root.dirNames) {
      const dir = join(root.base, dirName);
      let entries = [];
      try { entries = readdirSync(dir, { withFileTypes: true }); } catch { continue; }
      for (const entry of entries) {
        const target = join(dir, entry.name);
        const targetKey = resolve(target);
        if (seenTargets.has(targetKey)) continue;
        seenTargets.add(targetKey);
        if (root.scope === 'project-plural-foreign-auto' && targetKey === resolve(join(cwd, '.opencode', 'plugins', 'tna-gate'))) continue;
        // The canonical discovery shim is NOT foreign ownership (F9/F10,
        // measured 2026-12-15): the stable line autodiscovers only direct
        // .js/.ts files one level inside .opencode/plugins/, so tna-gate.js
        // re-exporting ./tna-gate/index.js is THE load vector of the canonical
        // install — the same single gate, not a second one. Content-based:
        // only a thin re-export shim earns the exclusion; a self-contained
        // copy at the same path is a second gate (OW24/OW25).
        if (root.scope === 'project-plural-foreign-auto'
          && (targetKey === resolve(join(cwd, '.opencode', 'plugins', 'tna-gate.js'))
            || targetKey === resolve(join(cwd, '.opencode', 'plugins', 'tna-gate.ts')))
          && isThinReexportShim(target)) continue;
        const lower = entry.name.toLowerCase();
        if (targetLooksLikeTnaPayload(target) || lower.includes('tna-gate') || lower.includes('trust-no-agent')) {
          found.push({ key: 'auto-discovery', specifier: target, target, file: target, scope: root.scope });
        }
      }
    }
  }
  return found;
}

function selectorMatchesTnaGate(selector) {
  if (selector === '*' || selector === 'tna-gate') return true;
  return selector.endsWith('.*') && 'tna-gate'.startsWith(selector.slice(0, -1));
}

/** True when the file is a thin re-export of the canonical plugin directory —
 *  the canonical discovery vector — not a self-contained second gate. */
function isThinReexportShim(file) {
  let src = '';
  try { src = readFileSync(file, 'utf8'); } catch { return false; }
  if (src.length > 1200) return false;
  return /export\s*\*\s*from\s*['"]\.\/tna-gate\//.test(src)
    || /export\s*\{\s*default\s*\}\s*from\s*['"]\.\/tna-gate\//.test(src)
    || /export\s*\{\s*default\s*\}\s*from\s*['"]\.\/tna-gate\/index\.js['"]/.test(src)
    || /from\s*['"]\.\/tna-gate\/index\.(js|ts)['"]/.test(src);
}

function analyzeOpenCodeRegistration({ specifier, key }, config, autoRoot) {
  const target = resolveOpenCodeSpecifier(specifier, config.file);
  const insideAuto = target ? pathInside(autoRoot, target) : false;
  const targetName = target ? target.toLowerCase() : '';
  const payloadTna = target ? targetLooksLikeTnaPayload(target) : false;
  const tna = insideAuto || payloadTna || looksLikeTnaSpecifier(specifier) || targetName.includes('tna-gate') || targetName.includes('trust-no-agent');
  if (!tna) return null;
  let targetIsDirectory = false;
  try { targetIsDirectory = target ? statSync(target).isDirectory() : false; } catch { /* absent/unreadable targets stay non-directory evidence */ }
  return { key, specifier, target, targetIsDirectory, insideAuto, file: config.file, scope: config.scope };
}

export function inspectOpenCodeWiring(cwd, { home = homedir() } = {}) {
  const autoRoot = join(cwd, '.opencode', 'plugins', 'tna-gate');
  const autoDirPresent = existsSync(join(autoRoot, 'index.js'));
  const autoShimPresent = [join(cwd, '.opencode', 'plugins', 'tna-gate.js'), join(cwd, '.opencode', 'plugins', 'tna-gate.ts')]
    .some((f) => existsSync(f) && isThinReexportShim(f));
  // Stable-line loadability (F9/F10, measured 2026-12-15): a bare directory
  // loads NOTHING — the direct-file shim is the discovery vector. autoLoaded
  // means opencode will actually execute the gate: payload dir + shim.
  const autoLoaded = autoDirPresent && autoShimPresent;
  const foreignAuto = discoverForeignOpenCodeAutoPlugins(cwd, home);
  const registrations = [];
  const errors = [];
  let disableDirective = null;
  // Auto-discovered definitions exist before config operations. Once any TNA
  // copy is loaded, a bare `tna-gate` entry names that plugin id and controls
  // enablement; it is not a request to load a second package.
  let tnaPluginLoaded = autoLoaded || foreignAuto.length > 0;
  for (const config of openCodeConfigFiles(cwd, home)) {
    if (!existsSync(config.file)) continue;
    const result = parseJsoncConfig(config.file);
    if (!result.parsed) { errors.push(`${config.file}: ${result.error}`); continue; }
    for (const entry of openCodePluginEntries(result.parsed)) {
      if (entry.control === 'remove') {
        if (selectorMatchesTnaGate(entry.specifier)) disableDirective = { file: config.file, selector: entry.specifier };
        continue;
      }
      if (entry.control === 'enable') {
        if (selectorMatchesTnaGate(entry.specifier)) disableDirective = null;
        continue;
      }
      if (entry.specifier === 'tna-gate' && tnaPluginLoaded) {
        disableDirective = null;
        continue;
      }
      // Positive wildcard/prefix and builtin-namespace entries are selectors
      // in OpenCode's supervisor, never package loads — even when their text
      // happens to contain the TNA plugin id.
      if (entry.specifier.endsWith('.*') || entry.specifier.startsWith('opencode.')) continue;
      const registration = analyzeOpenCodeRegistration(entry, config, autoRoot);
      if (registration) {
        registrations.push(registration);
        tnaPluginLoaded = true;
        // A positive load/ID entry is a later enablement operation in
        // OpenCode's ordered control list, even when an earlier wildcard
        // disabled every plugin.
        disableDirective = null;
      }
    }
  }
  if (errors.length) return { state: 'unverified', reason: `OpenCode plugin config cannot be parsed safely — ${errors[0]}`, autoRoot, registrations, errors };
  if (disableDirective) {
    return { state: 'declined', reason: `OpenCode plugin control -${disableDirective.selector} in ${disableDirective.file} disables tna-gate`, autoRoot, registrations, disableDirective };
  }
  const autoCount = (autoLoaded ? 1 : 0) + foreignAuto.length;
  if (autoCount > 1) {
    const other = foreignAuto[0]?.target ?? autoRoot;
    return { state: 'duplicate', reason: `duplicate OpenCode auto-discovery ownership — canonical path ${autoRoot} and foreign auto-discovery ${other} both carry tna-gate`, autoRoot, registrations, foreignAuto };
  }
  if ((autoLoaded || foreignAuto.length) && registrations.length) {
    const autoSource = autoLoaded ? autoRoot : foreignAuto[0].target;
    return { state: 'duplicate', reason: `duplicate OpenCode registration — auto-discovery loads ${autoSource} and explicit config ${registrations[0].file} also registers ${registrations[0].specifier}`, autoRoot, registrations, foreignAuto };
  }
  if (registrations.length > 1) {
    return { state: 'duplicate', reason: `duplicate OpenCode explicit registrations for trust-no-agent — ${registrations.map((r) => `${r.file}:${r.specifier}`).slice(0, 2).join(' and ')}`, autoRoot, registrations, foreignAuto };
  }
  if (registrations.length) return { state: 'explicit', autoRoot, registration: registrations[0], registrations, foreignAuto };
  if (foreignAuto.length) {
    const kind = {
      'project-legacy-singular-auto': 'legacy singular project auto-discovery',
      'project-plural-foreign-auto': 'non-canonical plural project auto-discovery',
      'project-ancestor-auto': 'ancestor .opencode auto-discovery',
      'custom-config-dir-auto': 'custom config-directory auto-discovery',
    }[foreignAuto[0].scope] ?? 'global auto-discovery';
    return { state: 'unverified', reason: `non-canonical foreign ${kind} — ${foreignAuto[0].target} is not the canonical project-local plural auto-discovery path or a sole explicit outside-auto registration`, autoRoot, registrations, foreignAuto };
  }
  if (autoDirPresent && !autoShimPresent && !registrations.length) {
    return {
      state: 'inert',
      reason: `OpenCode plugin directory is present at ${autoRoot} but the discovery shim .opencode/plugins/tna-gate.js is absent — the stable 1.19.x line autodiscovers only direct .js/.ts files, so this install loads nothing (F9/F10). Repair: copy the shim next to the directory.`,
      autoRoot, registrations, foreignAuto,
    };
  }
  if (!autoDirPresent && autoShimPresent) {
    return {
      state: 'unverified',
      reason: `OpenCode discovery shim .opencode/plugins/tna-gate.js exists without the plugin directory ${autoRoot} — the load target is absent, so the shim is a dangling reference`,
      autoRoot, registrations, foreignAuto,
    };
  }
  return { state: autoLoaded ? 'auto' : 'none', autoRoot, registrations, foreignAuto };
}

export function openCodeVetoInstallPlan(cwd, root, { refresh = false, registry = null, knownHashes = KNOWN_TNA_GATE_TREE_HASHES } = {}) {
  const source = join(root, '.opencode', 'plugins', 'tna-gate');
  const destination = join(cwd, '.opencode', 'plugins', 'tna-gate');
  if (!existsSync(destination)) {
    const wiring = inspectOpenCodeWiring(cwd);
    if (wiring.registrations.length || wiring.state === 'unverified' || wiring.state === 'duplicate') {
      const detail = wiring.registrations.length
        ? `explicit registration ${wiring.registrations[0].specifier} in ${wiring.registrations[0].file}`
        : `${wiring.state} wiring (${wiring.reason})`;
      return { action: 'skip', message: `Veto plugin: OpenCode ${detail}; canonical auto-discovery copy skipped so the gate cannot execute twice.` };
    }
    return { action: 'copy', source, destination, message: 'Veto plugin: copied to .opencode/plugins/tna-gate (mid-session veto is ON).' };
  }
  // The destination exists. Byte migration is orthogonal to wiring composition:
  // refreshing the canonical copy never creates a second execution path, so the
  // duplicate/explicit protection above guards only the create decision.
  if (!refresh) {
    return { action: 'keep', message: 'Veto plugin: already present at .opencode/plugins/tna-gate (left untouched).' };
  }
  // v1.1.3 T02 (upstream P0): the pre-fix keep was blind — no hash comparison,
  // no ownership migration — so installer-owned v-old bytes survived every
  // refresh forever. Same three-way reasoning as skills: canonical bytes with
  // a stale record re-register in place, recorded bytes refresh, anything else
  // is preserved as customization.
  const record = registry?.resources?.[dirResourceKey(destination)];
  const installedHash = dirHash(destination);
  const shippedHash = existsSync(source) ? dirHash(source) : '';
  if (!shippedHash) {
    return { action: 'keep', message: 'Veto plugin: shipped plugin payload absent beside the installer — cannot assess .opencode/plugins/tna-gate (left untouched).' };
  }
  if (installedHash === shippedHash) {
    if (record && record.hash !== shippedHash) {
      return { action: 're-register', source, destination, message: 'Veto plugin: .opencode/plugins/tna-gate bytes already canonical — ownership record healed (nothing rewritten).' };
    }
    if (!record) {
      return { action: 're-register', source, destination, message: 'Veto plugin: .opencode/plugins/tna-gate bytes verified canonical — ownership record created (nothing rewritten).' };
    }
    return { action: 'keep', message: 'Veto plugin: already current at .opencode/plugins/tna-gate.' };
  }
  if (record && installedHash === record.hash) {
    return { action: 'refresh', source, destination, message: 'Veto plugin: refreshed .opencode/plugins/tna-gate to the shipped copy (installer-owned stale bytes).' };
  }
  if (!record) {
    // Pre-ownership adopters carry no record at all — but bytes matching a
    // known historic release are provably installer-owned (no user could
    // customize a copy into the exact release tree), so the migration is as
    // safe as the recorded path. Anything else stays untouched with the
    // adoption path named.
    if (knownHashes.has(installedHash)) {
      return { action: 'refresh', source, destination, message: `Veto plugin: refreshed .opencode/plugins/tna-gate to the shipped copy (installer-owned ${knownHashes.get(installedHash)} bytes, provenance by release hash).` };
    }
    return { action: 'keep', message: 'Veto plugin: .opencode/plugins/tna-gate predates ownership tracking and differs from the shipped bytes — left untouched; remove it and re-run to adopt the canonical copy.' };
  }
  return { action: 'customized', source, destination, message: 'Veto plugin: .opencode/plugins/tna-gate modified locally — left untouched.' };
}

/** Tree hashes (dirHash algorithm) of the shipped .opencode/plugins/tna-gate
 * payload at past releases — computed from the git tags, never typed from
 * memory. The provenance bridge for pre-ownership adopters: bytes matching a
 * known release are provably installer-owned, so refresh may replace them
 * without a registry record. New releases append their own hash at release-cut.
 *   v1.1.1 — measured from git archive v1.1.1
 *   v1.1.2 — measured from git archive v1.1.2
 *   v1.1.3 — measured from the release-cut tree (payload stable across the version bump) */
export const KNOWN_TNA_GATE_TREE_HASHES = new Map([
  ['38ecccaad678eba904ae821278a4631f539cf3b0aa43acd634cc74248b1678c3', 'v1.1.1'],
  ['df2b72f8c0dc5e814975953f95ad11b279af436e217b1f1728f7c5adcebde863', 'v1.1.2'],
  ['dd6f4c8afe3a51c0203bec1ed0ddd9177412c44f5ebe423c69515c1033fc2829', 'v1.1.3'],
]);
