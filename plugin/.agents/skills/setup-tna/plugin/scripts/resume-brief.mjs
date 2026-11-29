#!/usr/bin/env node
/**
 * resume-brief — the session-start/resume block (T2, deferred-item #2).
 *
 * The router asks agents to "re-read todos + progress.txt + this file" after a
 * pause or compaction — prose relying on the same initiative that failed 0/3
 * in evals. This module composes the brief mechanically: the newest ledger
 * entry's forward pointers (title/Open/Next), standing goals, and the
 * discipline floor via buildReinject — one block, one command.
 *
 * Run directly:  node scripts/resume-brief.mjs   (from the project root)
 * As a module:   import { buildResumeBrief } from './resume-brief.mjs'
 *
 * Harnesses with a session-start/resume hook wire stdout as injected context;
 * without one, print it by hand as the first act of a resumed session.
 */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildReinject } from './reinject.mjs';

const HEADER = 'RESUME BRIEF (session-start — forward pointers, then the discipline floor):';

/** Newest `## YYYY-MM-DD — title` entry + its Open/Next blocks, or null. */
export function lastLedgerEntry(ledgerText) {
  const text = String(ledgerText ?? '');
  const heads = [...text.matchAll(/^## (\d{4}-\d{2}-\d{2})([^\n]*)$/gm)];
  if (!heads.length) return null;
  const last = heads[heads.length - 1];
  const body = text.slice(last.index + last[0].length);
  const block = (name) => {
    const m = body.match(new RegExp(`\\*\\*${name}\\*\\*\\s*\\n([\\s\\S]*?)(?=\\n\\*\\*[A-Z]|\\n## |$)`));
    return m ? m[1].trim() : '';
  };
  return { title: `## ${last[1]}${last[2]}`.trim(), open: block('Open'), next: block('Next') };
}

/** Compose the brief. Missing inputs degrade to named gaps, never silence. */
export function buildResumeBrief({ ledgerText = '', goalsText = '', routerText = '' } = {}) {
  const parts = [HEADER];

  const entry = lastLedgerEntry(ledgerText);
  if (entry) {
    parts.push(`Last entry: ${entry.title}`);
    if (entry.next) parts.push(`Next: ${entry.next}`);
    if (entry.open) parts.push(`Open: ${entry.open}`);
  } else {
    parts.push('Ledger: no entries found — a fresh project or a ledger that lives elsewhere.');
  }

  const goals = String(goalsText ?? '').trim();
  parts.push(goals ? `Standing goals:\n${goals}` : 'Standing goals: none (.trust/goals.md absent or empty).');

  const floor = buildReinject(routerText);
  parts.push(floor || 'RE-INJECTED ROUTER CORE — NOT FOUND: no router text handed to this brief.');

  return parts.join('\n\n') + '\n';
}

// ---- CLI ----
if (process.argv[1] && process.argv[1].endsWith('resume-brief.mjs')) {
  const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
  const read = (p) => { try { return readFileSync(p, 'utf8'); } catch { return ''; } };
  const out = buildResumeBrief({
    ledgerText: read(join(repoRoot, '.trust', 'progress.txt')),
    goalsText: read(join(repoRoot, '.trust', 'goals.md')),
    routerText: read(join(repoRoot, 'WORKFLOW.md')) + '\n' + read(join(repoRoot, 'AGENTS.md')),
  });
  process.stdout.write(out);
}
