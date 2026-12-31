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
 * Cost ratchet (audit-gabungan item 10): a growth re-pin is accepted only with
 * --reason, --offset (what mechanism/line count pays for the addition) and
 * --signoff <owner>. Every re-pin is recorded in the baseline history so a
 * ceiling can never be loosened silently. Shrinkage records its reason too.
 *
 * P3 doctrine: every feature release should answer "what did this displace?"
 * A release that only adds enforcement surface is a loan against future audit
 * capacity; periodic net-negative releases pay it down. This script is the
 * meter that makes the answer measurable.
 */
import { readFileSync, readdirSync, existsSync, writeFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export function measure(root = DEFAULT_ROOT) {
  const dir = join(root, 'scripts');
  const files = readdirSync(dir).filter((f) => f.endsWith('.mjs') && !f.endsWith('.test.mjs'));
  let lines = 0;
  for (const f of files) lines += readFileSync(join(dir, f), 'utf8').split('\n').length;
  return { scripts: files.length, lines };
}

function argValue(args, flag) {
  const at = args.indexOf(flag);
  if (at === -1) return '';
  const value = args[at + 1];
  if (typeof value !== 'string' || value.startsWith('--')) return '';
  return value.trim();
}

function main(args = process.argv.slice(2)) {
  const rootArg = argValue(args, '--root');
  const root = rootArg ? resolve(rootArg) : DEFAULT_ROOT;
  const baselinePath = join(root, '.surface-baseline.json');
  const now = measure(root);
  const dateArg = argValue(args, '--date');
  const today = /^\d{4}-\d{2}-\d{2}$/.test(dateArg) ? dateArg : new Date().toISOString().slice(0, 10);

  if (args.includes('--update-baseline')) {
    const reason = argValue(args, '--reason');
    const offset = argValue(args, '--offset');
    const signoff = argValue(args, '--signoff');
    let previous = null;
    if (existsSync(baselinePath)) {
      try { previous = JSON.parse(readFileSync(baselinePath, 'utf8')); } catch { /* malformed baseline treated as absent */ }
    }
    if (!reason) {
      console.error('re-pin rejected: --reason "<why this surface changed>" is required');
      return 1;
    }
    const grew = Boolean(previous && (now.scripts > previous.scripts || now.lines > previous.lines));
    if (grew && !offset) {
      console.error('re-pin rejected: growth requires an offset plan — pass --offset "<what was removed, merged, or paid down>"');
      return 1;
    }
    if (grew && !signoff) {
      console.error('re-pin rejected: growth requires owner sign-off — pass --signoff <owner>');
      return 1;
    }
    const history = Array.isArray(previous?.history) ? previous.history.slice() : [];
    if (previous) {
      const entry = {
        date: today,
        from: { scripts: previous.scripts, lines: previous.lines },
        to: { scripts: now.scripts, lines: now.lines },
        reason,
      };
      if (offset) entry.offset = offset;
      if (signoff) entry.signoff = signoff;
      history.push(entry);
    }
    const next = {
      scripts: now.scripts,
      lines: now.lines,
      updated: today,
      reason,
      ...(offset ? { offset } : {}),
      ...(signoff ? { signoff } : {}),
      ...(previous ? { history } : {}),
    };
    writeFileSync(baselinePath, JSON.stringify(next, null, 2) + '\n');
    const verb = previous && (now.scripts < previous.scripts || now.lines < previous.lines) ? 'improved' : 'pinned';
    console.log(`baseline ${verb}: ${now.scripts} scripts, ${now.lines} lines (${reason})`);
    return 0;
  }

  console.log(`enforcement surface: ${now.scripts} gate scripts, ${now.lines} lines`);

  if (!existsSync(baselinePath)) {
    console.log('no baseline — run: node scripts/enforcement-surface.mjs --update-baseline --reason "<why>"');
    return 1;
  }
  let baseline;
  try {
    baseline = JSON.parse(readFileSync(baselinePath, 'utf8'));
  } catch {
    console.log('FAIL: baseline is unreadable — restore .surface-baseline.json or re-pin with a reason');
    return 1;
  }
  const dScripts = now.scripts - baseline.scripts;
  const dLines = now.lines - baseline.lines;
  if (dScripts > 0 || dLines > 0) {
    console.log(`FAIL: enforcement surface grew (+${dScripts} scripts, +${dLines} lines) — growth must be paid by an offset plan; re-pin only with --reason "<why>" --offset "<what was removed, merged, or paid down>" --signoff <owner>`);
    return 1;
  }
  if (dScripts < 0 || dLines < 0) {
    console.log(`improved: surface shrank (${dScripts} scripts, ${dLines} lines) — re-pin with --update-baseline --reason "<why>" so the ratchet holds the gain`);
  }
  console.log('PASS: enforcement surface within ceiling');
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main());
}
