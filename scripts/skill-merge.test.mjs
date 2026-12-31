#!/usr/bin/env node
/**
 * Fail-first structural test for the lightweight-tna skill merges (L2/L3/L4).
 *
 * Seam: the filesystem structure of canonical skills + the mechanical pin
 * surfaces (doctor list, eval sets, router chain). These pins exist because
 * a merge that leaves dangling references is a half-finished refactor — the
 * worst kind, since everything still LOOKS wired.
 *
 * The test grows per ticket: L2 pins save-as+scribe absorption, L3 will
 * append fork-it, L4 ship-log — each extension is that ticket's fail-first
 * red state. The invariants outlive the migration.
 *
 * Run: node scripts/skill-merge.test.mjs — exit 0 = invariants hold.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

const read = (p) => readFileSync(join(ROOT, p), 'utf8');

// L2 scope: save-as + scribe. L3 appends fork-it, L4 appends ship-log —
// each extension is that ticket's fail-first red state.
const ABSORBED = ['save-as', 'scribe', 'fork-it', 'ship-log'];

// ---- M1. Absorbed skill directories are gone — canonical AND mirrors ----
// The mirror sweep exists because sync-payloads zero-drift is keyed by
// canonical skill names: a mirror of a deleted skill is invisible to it
// (deletion blind spot, measured in L2 — 26 victim dirs stayed green).
// Distribution mirrors must not ship dead skills.
import { readdirSync } from 'node:fs';

function* walkDirs(dir, depth = 0) {
  if (depth > 8) return;
  let names;
  try { names = readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const d of names) {
    if (!d.isDirectory()) continue;
    if (['.git', 'node_modules', '.trust', '.scratch', '.tmp', '.omx'].includes(d.name)) continue;
    const p = join(dir, d.name);
    yield p;
    yield* walkDirs(p, depth + 1);
  }
}

const victimHits = [];
for (const victim of ABSORBED) {
  for (const cat of ['discipline', 'engineering', 'meta']) {
    check(`M1 absorbed skill absent: skills/${cat}/${victim}`,
      !existsSync(join(ROOT, 'skills', cat, victim, 'SKILL.md')));
  }
  for (const dir of walkDirs(ROOT)) {
    if (dir.split(/[\\/]/).pop() === victim && existsSync(join(dir, 'SKILL.md')))
      victimHits.push(dir);
  }
}
check('M1b no victim skill copy anywhere in distribution mirrors',
  victimHits.length === 0, victimHits.slice(0, 5).join(' ; '));

// ---- M2. Survivors carry the merged capability ----
{
  const bp = read('skills/engineering/breakpoint/SKILL.md');
  check('M2 breakpoint references the spec-export depth file',
    /spec-export\.md/.test(bp));
  check('M2b breakpoint carries the recording variant (scribe absorption)',
    /recording variant/i.test(bp) && /ADR/i.test(bp));
  check('M2c spec-export depth file exists with the spec-gate markers',
    existsSync(join(ROOT, 'skills/engineering/breakpoint/spec-export.md'))
      && /Acceptance Criteria/.test(read('skills/engineering/breakpoint/spec-export.md'))
      && /[Aa]dversarial self-review/.test(read('skills/engineering/breakpoint/spec-export.md')));
}

// ---- M3. The canonical chain never names an absorbed skill ----
// A victim inside a chain arrow line is a dangling reference; victims in
// historical prose ("absorbed into X") are legitimate.
{
  for (const file of ['AGENTS.md', 'WORKFLOW.md']) {
    const text = read(file);
    const chainLines = text.split('\n').filter((l) => l.includes('→'));
    for (const line of chainLines) {
      for (const victim of ABSORBED) {
        check(`M3 ${file} chain line excludes ${victim}`,
          !new RegExp(`\\b${victim}\\b`).test(line), line.trim().slice(0, 80));
      }
    }
  }
}

// ---- M4. doctor.mjs hardcoded skill list excludes absorbed skills ----
{
  const doctor = read('scripts/doctor.mjs');
  const listMatch = doctor.match(/const\s+\w*SKILL\w*\s*=\s*\[([\s\S]*?)\]/i);
  check('M4 doctor carries a hardcoded skill list', listMatch !== null);
  if (listMatch) {
    for (const victim of ABSORBED) {
      check(`M4 doctor skill list excludes ${victim}`,
        !listMatch[1].includes(`'${victim}'`), listMatch[1].slice(0, 120));
    }
  }
}

// ---- M5. eval.mjs user-invoked set excludes absorbed skills ----
{
  const evalSrc = read('scripts/eval.mjs');
  const setMatch = evalSrc.match(/USER_INVOKED\s*=\s*new Set\(\[([\s\S]*?)\]\)/);
  check('M5 eval carries the USER_INVOKED set', setMatch !== null);
  if (setMatch) {
    for (const victim of ABSORBED) {
      check(`M5 USER_INVOKED excludes ${victim}`,
        !setMatch[1].includes(`'${victim}'`), setMatch[1].slice(0, 120));
    }
  }
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
