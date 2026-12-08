#!/usr/bin/env node
/**
 * enforcement-surface.mjs — measure and ceiling the size of the enforcement
 * machine itself. Zero dependencies. Run: node scripts/enforcement-surface.mjs
 *
 * The overengineering brake (P3 doctrine + P5 mechanism, 2026-12-06): a trust
 * layer dies two ways — silently rotting pins, and machinery that grows faster
 * than it can be audited until users start bypassing the gates. Both are
 * growth diseases, so growth is metered: gate scripts (non-test .mjs under
 * scripts/) and their total lines are pinned at a baseline. Growth must
 * displace — extend the baseline only with a deliberate, documented decision,
 * the file-budget precedent. Shrinkage is always welcome and should be
 * re-pinned immediately so the ratchet never loosens.
 *
 * P3 doctrine: every feature release should answer "what did this displace?"
 * A release that only adds enforcement surface is a loan against future audit
 * capacity; periodic net-negative releases pay it down. This script is the
 * meter that makes the answer measurable.
 */
import { readFileSync, readdirSync, existsSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE = join(ROOT, '.surface-baseline.json');

export function measure(root = ROOT) {
  const dir = join(root, 'scripts');
  const files = readdirSync(dir).filter((f) => f.endsWith('.mjs') && !f.endsWith('.test.mjs'));
  let lines = 0;
  for (const f of files) lines += readFileSync(join(dir, f), 'utf8').split('\n').length;
  return { scripts: files.length, lines };
}

const args = process.argv.slice(2);
const now = measure();

if (args.includes('--update-baseline')) {
  writeFileSync(BASELINE, JSON.stringify({ ...now, updated: new Date().toISOString().slice(0, 10) }, null, 2) + '\n');
  console.log(`baseline pinned: ${now.scripts} scripts, ${now.lines} lines`);
  process.exit(0);
}

console.log(`enforcement surface: ${now.scripts} gate scripts, ${now.lines} lines`);

if (!existsSync(BASELINE)) {
  console.log('no baseline — run: node scripts/enforcement-surface.mjs --update-baseline');
  process.exit(1);
}
const baseline = JSON.parse(readFileSync(BASELINE, 'utf8'));
const dScripts = now.scripts - baseline.scripts;
const dLines = now.lines - baseline.lines;
if (dScripts > 0 || dLines > 0) {
  console.log(`FAIL: enforcement surface grew (+${dScripts} scripts, +${dLines} lines) — growth must displace; re-pin only with a documented decision, or pay down first`);
  process.exit(1);
}
if (dScripts < 0 || dLines < 0) {
  console.log(`improved: surface shrank (${dScripts} scripts, ${dLines} lines) — re-pin with --update-baseline so the ratchet holds the gain`);
}
console.log('PASS: enforcement surface within ceiling');
