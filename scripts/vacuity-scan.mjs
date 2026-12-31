#!/usr/bin/env node
/**
 * vacuity-scan.mjs — inventory parse-consume pin sites in gate scripts and
 * classify each as guarded or unguarded. Zero dependencies.
 * Run: node scripts/vacuity-scan.mjs   (exit 1 when the unguarded count grows)
 *
 * The defect class this hunts (2026-12-06 incident): a pin whose extraction
 * regex matches ZERO items validates nothing — the check is dead while
 * reporting green. The README skills-table pin sat in that state for weeks:
 * single-space pipes in the regex, aligned padding in the table, zero rows
 * parsed, no error.
 *
 * A site is `guarded` when a zero-length / empty / null outcome is handled
 * within GUARD_WINDOW lines as an error (or an explicit tested fallback) —
 * the pattern established at eval.mjs's readmeRows check. Unguarded sites are
 * not automatically defects — some consumers are downstream-null-safe by
 * design — so this scanner is a RATCHET, not a universal gate: the baseline
 * pins today's count, growth fails, shrinkage is the direction of repair.
 */
import { readFileSync, readdirSync, existsSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE = join(ROOT, '.vacuity-baseline.json');
const GUARD_WINDOW = 10;

const gateScripts = () => readdirSync(join(ROOT, 'scripts'))
  .filter((f) => f.endsWith('.mjs') && !f.endsWith('.test.mjs') && f !== 'vacuity-scan.mjs')
  .map((f) => join(ROOT, 'scripts', f));

/** Sites: matchAll spreads/loops and .match( consumers — the two extraction shapes. */
function sites(file) {
  const lines = readFileSync(file, 'utf8').split('\n');
  const out = [];
  lines.forEach((line, i) => {
    if (/^\s*(\*|\/\/)/.test(line)) return; // comments are not pins
    if (/matchAll\(/.test(line)) out.push({ line: i + 1, kind: 'matchAll', lines });
    else if (/\.match\(/.test(line) && !/\.match\(/.test(lines[i - 1] ?? '')) {
      out.push({ line: i + 1, kind: 'match', lines });
    }
  });
  return out;
}

function guarded(site) {
  const window = site.lines.slice(site.line - 1, site.line - 1 + GUARD_WINDOW).join('\n');
  // zero-length or null outcome turned into a visible error or tested fallback
  return /if\s*\(\s*![\w.]*(?:length|rows|match|m\b)|\.length\s*===?\s*0|\.length\s*<\s*1|err\(|vacuous/i.test(window)
    && /err\(|throw|vacuous|ERROR/.test(window);
}

const args = process.argv.slice(2);
if (args.includes('--update-baseline')) {
  const inventory = scan();
  writeFileSync(BASELINE, JSON.stringify({ unguarded: inventory.unguardedCount, updated: new Date().toISOString().slice(0, 10) }, null, 2) + '\n');
  console.log(`baseline pinned: ${inventory.unguardedCount} unguarded sites`);
  process.exit(0);
}

function scan() {
  const perFile = [];
  let total = 0, unguardedCount = 0;
  for (const file of gateScripts()) {
    const ss = sites(file);
    total += ss.length;
    const unguarded = ss.filter((s) => !guarded(s));
    unguardedCount += unguarded.length;
    if (unguarded.length) perFile.push({ file: file.split(/[\\/]/).pop(), unguarded: unguarded.map((s) => s.line) });
  }
  return { total, unguardedCount, perFile };
}

const inv = scan();
console.log(`vacuity-scan: ${inv.total} parse sites, ${inv.unguardedCount} unguarded`);
for (const f of inv.perFile.slice(0, 10)) console.log(`  ${f.file}: lines ${f.unguarded.join(', ')}`);

if (!existsSync(BASELINE)) {
  console.log('no baseline — run: node scripts/vacuity-scan.mjs --update-baseline');
  process.exit(1);
}
const baseline = JSON.parse(readFileSync(BASELINE, 'utf8'));
if (inv.unguardedCount > baseline.unguarded) {
  console.log(`FAIL: unguarded sites grew ${baseline.unguarded} -> ${inv.unguardedCount} — new parse pins must guard their zero-match outcome (eval.mjs readmeRows is the pattern)`);
  process.exit(1);
}
if (inv.unguardedCount < baseline.unguarded) {
  console.log(`improved: ${baseline.unguarded} -> ${inv.unguardedCount} — re-pin with --update-baseline`);
}
console.log('PASS: unguarded count within baseline');
