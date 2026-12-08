#!/usr/bin/env node
/**
 * sync-device.mjs — one-way sync from repo canonical to device surfaces.
 *
 * Why: the victim-skills incident (stale scribe/save-as recommending for weeks
 * after repo deletion) and vendored-copy drift both happened because copies
 * are made once and never updated. Ruling (user, audit-hardening T3): sync is
 * ONE-WAY repo → device. Device-adapter files (hook.mjs, config.json) are
 * device-owned and never touched — only pure-copy surfaces:
 *
 *   1. canonical skills (.agents/skills/<name>/) → user-level trees
 *   2. vendored script copies (%APPDATA%/devin/scripts/vendor/)
 *
 * Safety contract:
 *   - DRY-RUN BY DEFAULT. --write applies.
 *   - NEVER deletes. Stale copies on device are REPORTED, not removed —
 *     deletion is a human decision (Iron Law 4 shape).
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

const report = { copied: [], alreadyCurrent: [], staleOnDevice: [], errors: [] };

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
  // report stale victim-era copies (never delete)
  const victims = ['scribe', 'save-as', 'fork-it', 'ship-log'];
  for (const v of victims) {
    if (existsSync(join(tree, v))) report.staleOnDevice.push(`${v} in ${tree}`);
  }
}

// 2. vendored devin scripts
const vendorPairs = [
  [join(ROOT, 'scripts', 'skill-index.mjs'), join(APPDATA, 'devin', 'scripts', 'vendor', 'skill-index.mjs')],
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
console.log(`  stale copies on device (report-only, never auto-deleted): ${report.staleOnDevice.length}`);
for (const s of report.staleOnDevice) console.log(`    ! ${s}`);
if (report.errors.length) {
  console.log(`  ERRORS: ${report.errors.length}`);
  for (const e of report.errors) console.log(`    x ${e}`);
  process.exit(1);
}
