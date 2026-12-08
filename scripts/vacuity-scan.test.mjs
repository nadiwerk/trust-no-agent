#!/usr/bin/env node
/**
 * Fail-first test for scripts/vacuity-scan.mjs — the parse-pin vacuity ratchet.
 * Zero dependencies. Run: node scripts/vacuity-scan.test.mjs
 *
 * Seam: the scanner as a subprocess over the real scripts/ tree, plus one
 * mutation round-trip. A ratchet that cannot fail is the exact disease it
 * hunts (README-pin incident 2026-12-06), so the mutation proof is the core
 * of this file: an added unguarded parse pin MUST turn the scan RED.
 */
import { writeFileSync, rmSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

const runScan = () => {
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'vacuity-scan.mjs')], { cwd: ROOT, encoding: 'utf8', timeout: 60000 });
  return { status: r.status, out: String(r.stdout ?? '') + String(r.stderr ?? '') };
};

// V1 — baseline state passes.
const green = runScan();
check('V1 scan passes at the pinned baseline', green.status === 0, `exit=${green.status} :: ${green.out.slice(-160)}`);
check('V2 scan reports its inventory counts', /\d+ parse sites, \d+ unguarded/.test(green.out), green.out.slice(-160));

// V3/V4 — mutation: a new gate script carrying an unguarded matchAll pin must
// grow the unguarded count and turn the ratchet RED, naming the failure.
const probe = join(ROOT, 'scripts', 'zz-vacuity-probe.mjs');
writeFileSync(probe, 'const rows = [...text.matchAll(/\\| `(x)`\\s+\\|/g)];\nfor (const m of rows) console.log(m[1]);\n');
try {
  const red = runScan();
  check('V3 added unguarded pin turns the scan RED', red.status !== 0, `exit=${red.status}`);
  check('V4 RED output names growth as the failure', /grew|unguarded sites grew/i.test(red.out), red.out.slice(-200));
} finally {
  if (existsSync(probe)) rmSync(probe);
}
const restored = runScan();
check('V5 scan returns green after probe removal', restored.status === 0, `exit=${restored.status}`);

if (failures) { console.log(`${failures} FAILURE(S)`); process.exit(1); }
console.log('ALL PASS');
