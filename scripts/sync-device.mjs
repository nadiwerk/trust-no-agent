#!/usr/bin/env node
/**
 * sync-device.mjs — one-way sync from repo canonical to local user surfaces.
 *
 * Copies drift when installed once and never refreshed. Sync is ONE-WAY
 * repo -> device. Device-adapter files (hook.mjs, config.json) are device-owned
 * and never touched — only pure-copy surfaces:
 *
 *   1. canonical skills (.agents/skills/<name>/) -> user-level trees
 *   2. vendored script copies (%APPDATA%/devin/scripts/vendor/)
 *
 * Safety contract:
 *   - DRY-RUN BY DEFAULT. --write applies.
 *   - NEVER deletes. Stale copies remain on the device for a human decision
 *     (Iron Law 4 shape).
 *   - Hash-verified after write; byte-identical copy or it didn't happen.
 *
 * Usage:
 *   node scripts/sync-device.mjs           # dry-run report
 *   node scripts/sync-device.mjs --write   # apply
 */
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const WRITE = process.argv.includes('--write');
const HOME = homedir();
const APPDATA = process.env.APPDATA || join(HOME, 'AppData', 'Roaming');

const report = { copied: [], alreadyCurrent: [], errors: [] };

function hashDir(dir) {
  // deterministic content hash over sorted relative file paths
  const files = [];
  (function walk(d) {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) files.push(p);
    }
  })(dir);
  files.sort();
  const h = createHash('md5');
  for (const f of files) {
    h.update(f.slice(dir.length));
    h.update(readFileSync(f));
  }
  return h.digest('hex');
}

function syncDir(src, dst, label) {
  if (!existsSync(src)) return;
  try {
    if (existsSync(dst) && statSync(dst).isDirectory() && hashDir(src) === hashDir(dst)) {
      report.alreadyCurrent.push(label);
      return;
    }
    if (WRITE) {
      mkdirSync(dirname(dst), { recursive: true });
      cpSync(src, dst, { recursive: true });
      const ok = hashDir(src) === hashDir(dst);
      (ok ? report.copied : report.errors).push(`${label}${ok ? '' : ' — HASH MISMATCH AFTER WRITE'}`);
    } else {
      report.copied.push(`${label} (would copy)`);
    }
  } catch (e) {
    report.errors.push(`${label}: ${e.message}`);
  }
}

// 1. canonical skills → user-level trees that exist on this device
const skillsRoot = join(ROOT, '.agents', 'skills');
const canonicalSkills = readdirSync(skillsRoot, { withFileTypes: true })
  .filter((e) => e.isDirectory() && e.name !== 'setup-tna')
  .map((e) => e.name);
const userTrees = [join(HOME, '.agents', 'skills'), join(HOME, '.codex', 'skills')];
for (const tree of userTrees) {
  if (!existsSync(tree)) continue;
  for (const name of canonicalSkills) {
    syncDir(join(skillsRoot, name), join(tree, name), `${name} → ${tree.split(/[\\/]/).slice(-2).join('/')}`);
  }
}

// 2. vendored devin scripts
const vendorPairs = [
  [join(ROOT, 'plugin', '.opencode', 'skills', 'setup-tna', '.opencode', 'plugins', 'tna-gate', 'stack-select.mjs'),
   join(APPDATA, 'devin', 'scripts', 'vendor', 'stack-select-rules.mjs')],
];
for (const [src, dst] of vendorPairs) {
  if (!existsSync(src)) continue;
  try {
    const sh = createHash('md5').update(readFileSync(src)).digest('hex');
    const dh = existsSync(dst) ? createHash('md5').update(readFileSync(dst)).digest('hex') : null;
    if (sh === dh) {
      report.alreadyCurrent.push(dst.split(/[\\/]/).pop());
      continue;
    }
    if (WRITE) {
      mkdirSync(dirname(dst), { recursive: true });
      writeFileSync(dst, readFileSync(src));
      report.copied.push(dst.split(/[\\/]/).pop());
    } else {
      report.copied.push(`${dst.split(/[\\/]/).pop()} (would copy)`);
    }
  } catch (e) {
    report.errors.push(`${dst}: ${e.message}`);
  }
}

console.log(`${WRITE ? 'SYNCED' : 'DRY-RUN'} — one-way repo → device`);
console.log(`  copied:      ${report.copied.length}`);
for (const c of report.copied) console.log(`    + ${c}`);
console.log(`  current:     ${report.alreadyCurrent.length}`);
if (report.errors.length) {
  console.log(`  ERRORS: ${report.errors.length}`);
  for (const e of report.errors) console.log(`    x ${e}`);
  process.exit(1);
}
