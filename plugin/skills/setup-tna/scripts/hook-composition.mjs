#!/usr/bin/env node
/**
 * Duplicate-hook composition detection (v1.1.2 hardening T05, upstream gap
 * report 2026-12-13, P1).
 *
 * WHY (measured twice — upstream, and on the reference machine's own
 * ~/.config/devin/config.json): a canonical user-level TNA hook and a
 * compatibility/overlay adapter can both be wired for the same lifecycle
 * event. Approvals are one-shot: the first hook consumes, the second denies,
 * and the operator experiences a broken approval despite having signed off.
 *
 * WHAT this module does — detection, classification, repair reporting:
 *   exact-duplicate        the identical command registered twice for one event
 *   canonical-overlay      two DIFFERENT consuming registrations for one event
 *                          (canonical .tna plus a compatibility copy, or two
 *                          copies on disk the harness autoloads together)
 *   intentional-composition  PostToolUse/recording-surface overlap — composing
 *                          translation/evidence layers is supported, and the
 *                          report says so instead of crying duplicate
 *
 * WHAT it never does: disable, rewrite, or delete any wiring. The operator
 * owns the repair; the finding names the exact file and the exact entries.
 *
 * Zero dependencies beyond node builtins. Imported by doctor.mjs.
 */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Events whose gate-hook registration consumes a one-shot approval. */
const CONSUMING_EVENTS = new Set(['PreToolUse', 'UserPromptSubmit']);
/** Events where layered composition is supported (recording/translation). */
const COMPOSABLE_EVENTS = new Set(['PostToolUse', 'Stop', 'SessionStart', 'PostCompaction']);

const GATE_VERB_RE = /\bgate-hook\b/;
const TNA_PATH_RE = /(?:\.tna[\\/]veto-hooks|tna-veto|tna-discipline|veto-hooks[\\/][a-z]+[\\/]hook\.mjs)/i;

function isTnaCommand(command) {
  return GATE_VERB_RE.test(command) || TNA_PATH_RE.test(command);
}
function isConsuming(command, event) {
  return CONSUMING_EVENTS.has(event) && GATE_VERB_RE.test(command);
}
function isCanonicalPath(command) {
  return /[\\/]\.tna[\\/]veto-hooks[\\/]/.test(command);
}

function commandsFromConfig(config) {
  const out = [];
  // Two real formats (v1.1.3 T03 — the second was invisible before):
  //   user config            { version: 1, hooks: { <event>: [...] } }
  //   project hooks.v1.json  { <event>: [...] }   — the bare event map, no wrapper
  // Prefer the wrapper when present; otherwise treat every array-valued root
  // key as an event map (scalar metadata keys like `version` drop out).
  const wrapped = config?.hooks && typeof config.hooks === 'object' && !Array.isArray(config.hooks) ? config.hooks : null;
  const bare = !wrapped && config && typeof config === 'object' && !Array.isArray(config)
    ? Object.fromEntries(Object.entries(config).filter(([, v]) => Array.isArray(v)))
    : null;
  const hooks = wrapped ?? bare;
  if (!hooks) return out;
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) continue;
    for (const group of groups) {
      for (const h of group?.hooks ?? []) {
        if (typeof h?.command === 'string') out.push({ event, command: h.command });
      }
    }
  }
  return out;
}

function duplicateKey(command) {
  return command.replace(/\s+/g, ' ').trim();
}

/** Core classifier over consuming-surface entries tagged with their source
 * file. The harness composes user-level config plus project-level hooks into
 * ONE effective surface per event (v1.1.3 T03) — so classification must run
 * on the merged entries, never file-by-file: an overlap spanning two files is
 * invisible to independent scans, which is exactly what the upstream fixture
 * measured. The repair names the exact file holding each removable entry. */
function classifyEntries(entries) {
  const findings = [];
  const events = [...new Set(entries.map((e) => e.event))];
  for (const event of events) {
    const all = entries.filter((e) => e.event === event);
    const tna = all.filter((e) => isTnaCommand(e.command));
    if (CONSUMING_EVENTS.has(event)) {
      // Multiplicity matters: an EXACT duplicate is the same command string
      // registered twice — invisible after dedup, so count before collapsing.
      const consumerEntries = tna.filter((e) => isConsuming(e.command, event));
      const consumers = consumerEntries.map((e) => e.command);
      const distinct = [...new Set(consumers.map(duplicateKey))];
      const exact = distinct.length === 1 && consumers.length >= 2;
      if (distinct.length >= 2 || exact) {
        const canonical = distinct.filter(isCanonicalPath);
        const overlays = distinct.filter((c) => !isCanonicalPath(c));
        // Per-entry provenance: the repair names the file the operator edits,
        // never a vague "your config". For cross-file overlaps the removable
        // entries live in specific files; same-file cases collapse to one.
        const removableCommands = exact ? [distinct[0]] : overlays;
        const removableFiles = [...new Set(consumerEntries.filter((e) => removableCommands.includes(duplicateKey(e.command))).map((e) => e.file))];
        const fileText = removableFiles.length === 1 ? removableFiles[0] : removableFiles.join(' and ');
        findings.push({
          harness: 'devin',
          event,
          classification: exact ? 'exact-duplicate' : 'canonical-overlay',
          consuming: true,
          consumers: exact ? [distinct[0], distinct[0]] : distinct,
          owner: canonical[0] ?? distinct[0],
          repair: `keep exactly one gate-hook owner for ${event} — open ${fileText} and remove the ${exact ? 'duplicated' : 'compatibility'} registration (${exact ? distinct[0] : overlays.join(' or ')}); the canonical hook is ${canonical[0] ?? 'the .tna/veto-hooks entry'}. Editing is yours: onboarding never rewrites or disables user wiring.`,
        });
      }
    } else if (COMPOSABLE_EVENTS.has(event)) {
      const gateHooks = tna.filter((e) => GATE_VERB_RE.test(e.command)).map((e) => e.command);
      const distinct = [...new Set(gateHooks)];
      if (distinct.length >= 2) {
        findings.push({
          harness: 'devin',
          event,
          classification: 'intentional-composition',
          consuming: false,
          consumers: distinct,
          owner: distinct.find(isCanonicalPath) ?? distinct[0],
          repair: null,
        });
      }
    }
  }
  return findings;
}

function readConfigEntries(configPath) {
  let config = null;
  try { config = JSON.parse(readFileSync(configPath, 'utf8')); } catch { return []; }
  return commandsFromConfig(config).map((e) => ({ ...e, file: configPath }));
}

/** Scan one devin-style hook config file for consuming-surface overlap. */
export function scanDevinConfigComposition({ configPath }) {
  return classifyEntries(readConfigEntries(configPath));
}

/** Scan the MERGED effective surface of several devin-style config files —
 * the shape the harness actually composes at runtime. */
export function scanMergedDevinComposition({ configPaths }) {
  return classifyEntries(configPaths.flatMap(readConfigEntries));
}

/**
 * Scan the copy-based harnesses (pi/omp) for the structural overlay: both the
 * user-wide and the project copy exist, and the harness autoloads BOTH —
 * so every consuming event fires twice by construction.
 */
export function scanCopyHarnessComposition({ cwd, home = homedir() } = {}) {
  const findings = [];
  if (!cwd) return findings;
  const pairs = [
    {
      harness: 'pi',
      user: join(home, '.pi', 'agent', 'extensions', 'tna-veto.ts'),
      project: join(cwd, '.pi', 'extensions', 'tna-veto.ts'),
      event: 'PreToolUse',
    },
    {
      harness: 'pi',
      user: join(home, '.pi', 'agent', 'extensions', 'tna-discipline.ts'),
      project: join(cwd, '.pi', 'extensions', 'tna-discipline.ts'),
      event: 'UserPromptSubmit',
    },
  ];
  for (const { harness, user, project, event } of pairs) {
    if (!existsSync(user) || !existsSync(project)) continue;
    findings.push({
      harness,
      event,
      classification: 'canonical-overlay',
      consuming: CONSUMING_EVENTS.has(event),
      consumers: [user, project],
      owner: project,
      repair: `${harness} autoloads BOTH the user-wide and the project copy, so this event fires twice and the second firing finds the approval already consumed. Keep exactly one consuming owner: either remove ${user} (the project copy stays owner here; other projects lose the user-wide layer) or delete ${project} (the user-wide copy owns every project). Editing is yours: onboarding never rewrites or disables user wiring.`,
    });
  }
  return findings;
}

/**
 * Aggregate scan: devin-style config files plus copy-harness filesystem
 * overlap. Every input is optional — absence of evidence is zero findings,
 * never an error (doctor must run on machines with partial installs).
 */
export function scanHookComposition({ configPath = null, configPaths = null, cwd = null, home = homedir() } = {}) {
  const findings = [];
  const paths = [...new Set([...(configPaths ?? []), ...(configPath ? [configPath] : [])])];
  // The devin-style files compose into ONE effective surface at runtime —
  // classify the merge, never the files independently (v1.1.3 T03).
  findings.push(...scanMergedDevinComposition({ configPaths: paths }));
  findings.push(...scanCopyHarnessComposition({ cwd, home }));
  return findings;
}

/**
 * The scan inputs for a real machine: the user-level devin configs plus the
 * project-level hook files a project can carry. Kept here so doctor and
 * onboarding share one definition of 'where composition can live'.
 */
export function defaultCompositionInputs({ cwd, home = homedir() } = {}) {
  const candidates = [
    join(home, '.config', 'devin', 'config.json'),
    join(home, '.devin', 'config.json'),
    ...(process.env.APPDATA ? [join(process.env.APPDATA, 'devin', 'config.json')] : []),
    ...(cwd ? [join(cwd, '.devin', 'hooks.json'), join(cwd, '.devin', 'hooks.v1.json')] : []),
  ];
  return { configPaths: candidates.filter((p) => existsSync(p)), cwd, home };
}

/** One human line per finding, for doctor/receipt rendering. */
export function formatCompositionFinding(f) {
  const head = `${f.harness} ${f.event}: ${f.classification}`;
  if (f.classification === 'intentional-composition') {
    return `${head} — recording/translation layers composed (${f.consumers.length} registrations); supported, no approval-consuming conflict`;
  }
  return `${head} — ${f.consumers.length} approval-consuming registrations share one event; the first consumes the one-shot approval and the second denies it. Repair: ${f.repair}`;
}
