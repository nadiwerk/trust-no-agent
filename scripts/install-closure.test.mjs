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

// Walk relative imports (static + dynamic + require-ish) from a seed file.
function relativeImports(file) {
  if (!existsSync(file)) return [];
  const src = readFileSync(file, 'utf8');
  const out = [];
  for (const m of src.matchAll(/(?:from|import)\s*\(?\s*'(\.[^']+)'/g)) out.push(m[1]);
  return out;
}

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

if (failures) { console.log(`\nFAIL: ${failures} expectation(s)`); process.exit(1); }
console.log('\nAll install-closure expectations hold.');
