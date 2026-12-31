/**
 * payload-closure — the import-closure walk shared by the payload sync tool,
 * the install-closure guard, and test fixtures (v1.1.3 T04).
 *
 * THE HOLE THIS EXISTS FOR
 * ------------------------
 * The nested packaged payload's installer surface (skills/meta/setup-tna/
 * scripts/) was hand-maintained as a "paired list" in sync-payloads.mjs.
 * When live-host-proof.mjs gained a static dependency on another runtime module,
 * nothing propagated the new dependency into the nested surface: every
 * packaged install crashed at module load with ERR_MODULE_NOT_FOUND while
 * the user-level closure guard stayed green — the guard only walked the
 * user-level runtime, and the sync tool only knew its hand-list. The same
 * class pre-existed in overlay-registry.mjs (lazy import on the mapping
 * path), latent since before v1.1.2.
 *
 * The rule: installer-surface membership that comes from IMPORTS is derived,
 * never hand-written. Membership that comes from the skill's documented
 * operator commands remains a product decision in sync-payloads.mjs — the
 * two are unioned, and install-closure.test.mjs G7 verifies the result.
 *
 * Zero dependencies; import from any repo-side tool or test.
 */

import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

// Static `import ... from './x'` / `export ... from './x'` plus simple
// dynamic `import('./x')` with a string literal — the same two shapes the
// install-closure guard walks. Template-string or variable dynamic imports
// cannot be resolved statically; none exist in the installer closure today,
// and G7 would catch a new one as a missing link only if it is literal —
// so keep dynamic imports in installer-reachable code literal.
const IMPORT_RE = /(?:import|export)[^'"]*from\s+['"](\.[^'"]+)['"]/g;
const DYNAMIC_RE = /import\(\s*['"](\.[^'"]+)['"]\s*\)/g;

export function relativeImports(file) {
  const src = readFileSync(file, 'utf8');
  const out = [];
  for (const re of [IMPORT_RE, DYNAMIC_RE]) {
    for (const m of src.matchAll(re)) out.push(m[1]);
  }
  return out;
}

/**
 * Walk the transitive relative-import closure of entry. Returns absolute
 * paths of every reachable module, entry included. Missing links are
 * collected, not thrown — callers decide whether absence is a defect.
 */
export function moduleClosure(entry) {
  const seen = new Set();
  const missing = [];
  const queue = [entry];
  while (queue.length) {
    const file = queue.shift();
    if (seen.has(file)) continue;
    seen.add(file);
    for (const rel of relativeImports(file)) {
      let target = join(dirname(file), rel);
      if (!target.endsWith('.mjs')) target = `${target}.mjs`;
      if (!existsSync(target)) missing.push(`${basename(file)} -> ${rel}`);
      else queue.push(target);
    }
  }
  return { files: [...seen], missing };
}

/** Basenames of the closure — the shape payload lists are written in. */
export function moduleClosureNames(entry) {
  const { files, missing } = moduleClosure(entry);
  return { names: files.map((f) => basename(f)).sort(), missing };
}
