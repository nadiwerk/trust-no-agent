#!/usr/bin/env node
/**
 * Install-closure guard (v1.1.2 hardening T09, measured end-to-end 2026-12-14).
 *
 * Measured: the v1.1.2 upgrade smoke test installed the real payload into an
 * isolated-HOME adopter fixture and the refreshed doctor crashed on startup —
 * ERR_MODULE_NOT_FOUND: hook-composition.mjs. T05 shipped the module to every
 * payload mirror but never registered it in GATE_RUNTIME, the installer table
 * deciding which files land in ~/.tna/plugin/scripts/. Unit fixtures never
 * caught it because they run doctor where the module resolves repo-side.
 *
 * Required invariant: every module the installed runtime can reach — walking
 * static AND dynamic relative imports from every installed entry file — is
 * itself installed. A module reachable but not installed is a latent crash
 * that no repo-side test can see.
 *
 * Zero dependencies. Run: node scripts/install-closure.test.mjs
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { relativeImports } from './payload-closure.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

// The installer table, parsed straight from onboarding.mjs — the guard reads
// the same source the installer uses, never a copy.
const onb = readFileSync(join(HERE, 'onboarding.mjs'), 'utf8');
const tableMatch = onb.match(/const GATE_RUNTIME = \[([^\]]+)\]/);
check('G1 the GATE_RUNTIME table is parseable from onboarding.mjs', !!tableMatch);
const gateRuntime = new Set(tableMatch ? [...tableMatch[1].matchAll(/'([^']+)'/g)].map((m) => m[1]) : []);

// Walk relative imports (static + dynamic) from a seed file — the canonical
// walker shared with the payload generator (v1.1.3 T04: one implementation,
// never two — a guard walking a different graph than the sync tool is the
// hole class this file exists to close).

// Seeds: every GATE_RUNTIME module as installed plus the devin veto-hook entry
// (the user-level harness adapter — it resolves ../../plugin/scripts/ relative
// to its installed home, the same closure the installed runtime traverses).
const seeds = [
  ...[...gateRuntime].map((f) => join(ROOT, 'plugin', 'scripts', `${f}.mjs`)),
  join(ROOT, 'veto-hooks', 'devin', 'hook.mjs'),
];

// Traverse: any referenced file inside plugin/scripts/ must be in GATE_RUNTIME
// (or otherwise installed); references landing elsewhere are checked to exist.
const missing = new Map(); // module -> importers
const seen = new Set();
const queue = [...seeds];
let unresolvedOutsidePayload = [];
while (queue.length) {
  const file = queue.shift();
  if (seen.has(file)) continue;
  seen.add(file);
  for (const rel of relativeImports(file)) {
    const resolved = join(dirname(file), rel);
    const target = resolved.endsWith('.mjs') ? resolved : `${resolved}.mjs`;
    if (!existsSync(target)) { unresolvedOutsidePayload.push(`${basename(file)} -> ${rel}`); continue; }
    const relToPayload = target.startsWith(join(ROOT, 'plugin', 'scripts') + '/') || target.startsWith(join(ROOT, 'plugin', 'scripts') + '\\');
    if (relToPayload) {
      const mod = basename(target, '.mjs');
      if (!gateRuntime.has(mod)) {
        if (!missing.has(mod)) missing.set(mod, new Set());
        missing.get(mod).add(basename(file));
      }
    }
    queue.push(target);
  }
}

check('G2 every payload module reachable from the installed runtime is itself installed (no latent ERR_MODULE_NOT_FOUND)', missing.size === 0,
  [...missing.entries()].map(([mod, importers]) => `${mod} (imported by ${[...importers].slice(0, 3).join(', ')})`).join('; '));
check('G3 no dangling relative imports anywhere in the reachable closure', unresolvedOutsidePayload.length === 0,
  unresolvedOutsidePayload.slice(0, 3).join('; '));

// The two modules measured missing in the smoke test are named explicitly so
// the guard can never silently pass by parsing the wrong table.
for (const mod of ['hook-composition', 'gate-meter']) {
  check(`G4 ${mod} — needed by the installed doctor — is in the installer table`, gateRuntime.has(mod));
}

// Inverse sanity: the guard is not vacuous — the table really is a subset of
// the shipped payload, and the payload really ships the modules.
const shipped = new Set(readdirSync(join(ROOT, 'plugin', 'scripts')).filter((f) => f.endsWith('.mjs')).map((f) => f.replace(/\.mjs$/, '')));
check('G5 control: every GATE_RUNTIME entry exists in the shipped payload', [...gateRuntime].every((f) => shipped.has(f)));
check('G6 control: the reachable-closure walk actually traversed modules (guard not vacuous)', seen.size > 30, `traversed ${seen.size}`);

// G7 — the NESTED packaged payload closure (v1.1.3 T04): the user-level guard
// above walks plugin/scripts/, but a packaged install RUNS the installer from
// skills/meta/setup-tna/scripts/ — a different shipment surface with its own
// fileset. v1.1.2 shipped two latent gaps here: overlay-registry (lazy import,
// survivable until the mapping path) and — introduced in this batch — the
// static live-host-proof -> action-approval edge, which crashed every packaged
// install at module load while this guard stayed green. Walk the payload's
// own closure and require every relative import to resolve inside it.
{
  const payloadScripts = join(ROOT, 'skills', 'meta', 'setup-tna', 'scripts');
  const payloadMissing = [];
  const payloadSeen = new Set();
  const payloadQueue = [join(payloadScripts, 'onboarding.mjs')];
  while (payloadQueue.length) {
    const file = payloadQueue.shift();
    if (payloadSeen.has(file)) continue;
    payloadSeen.add(file);
    for (const rel of relativeImports(file)) {
      const target = join(dirname(file), rel);
      const t = target.endsWith('.mjs') ? target : `${target}.mjs`;
      if (!existsSync(t)) payloadMissing.push(`${basename(file)} -> ${rel}`);
      else payloadQueue.push(t);
    }
  }
  check('G7 every relative import in the nested packaged payload resolves inside the payload', payloadMissing.length === 0,
    payloadMissing.slice(0, 4).join('; '));
  check('G7b control: the payload walk is not vacuous', payloadSeen.size >= 8, `traversed ${payloadSeen.size}`);
  // G7c — byte-identity: payload copies must be the same bytes as the canonical
  // shared modules, or the packaged installer runs different logic than tested.
  const payloadDrift = [];
  for (const file of payloadSeen) {
    const name = basename(file);
    const canonical = join(HERE, name);
    if (existsSync(canonical) && readFileSync(canonical, 'utf8') !== readFileSync(file, 'utf8')) payloadDrift.push(name);
  }
  check('G7c nested payload modules are byte-identical to the canonical shared modules', payloadDrift.length === 0, payloadDrift.slice(0, 4).join(', '));
}

// G8 — modules spawned by PATH from installed veto-hooks adapters are not
// relative imports, so the closure walk above cannot see them. A spawn target
// missing from GATE_RUNTIME makes the adapter fail open silently at runtime
// (measured 2026-12-25: agy Stop done-gate never installed because this table
// omitted done-gate-antigravity).
{
  const adapterHooks = ['devin', 'antigravity', 'gemini'];
  const missingSpawns = [];
  for (const harness of adapterHooks) {
    const src = readFileSync(join(ROOT, 'veto-hooks', harness, 'hook.mjs'), 'utf8');
    for (const m of src.matchAll(/'plugin'\s*,\s*'scripts'\s*,\s*'([^']+)\.mjs'/g)) {
      if (!gateRuntime.has(m[1])) missingSpawns.push(`${harness} -> ${m[1]}`);
    }
  }
  check('G8 every plugin/scripts file spawned by an installed adapter is in GATE_RUNTIME', missingSpawns.length === 0, missingSpawns.join('; '));
}

if (failures) { console.log(`\nFAIL: ${failures} expectation(s)`); process.exit(1); }
console.log('\nAll install-closure expectations hold.');
