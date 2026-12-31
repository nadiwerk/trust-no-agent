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
import { existsSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildReinject } from './reinject.mjs';
import { pickLedgerPath } from './doctor-checks.mjs';
import { openWorkLine, readWorkBoard } from './work-board.mjs';

const HEADER = 'RESUME BRIEF (session-start — discipline floor first, then volatile forward pointers):';

/**
 * Ledger location — the same resolution doctor uses: prefer `.trust/progress.txt`,
 * fall back to a root `progress.txt` (adopters may relocate the ledger), null
 * when neither exists. Absolute path of the winner, or null.
 */
export function ledgerPathForRoot(root) {
  const { path } = pickLedgerPath({
    hasTrustLedger: existsSync(join(root, '.trust', 'progress.txt')),
    hasRootLedger: existsSync(join(root, 'progress.txt')),
  });
  return path ? join(root, path) : null;
}

/**
 * Newest entry heading + its Open/Next blocks, or null. Two entry shapes are
 * recognized — upstream `## YYYY-MM-DD — title` and adopter `### <X> - <title>`
 * (a `###` heading carrying a " - " separator; `### Self-Review`-style inner
 * headings have none and never split an entry).
 */
export function lastLedgerEntry(ledgerText) {
  const text = String(ledgerText ?? '');
  const heads = [...text.matchAll(/^(?:## (\d{4}-\d{2}-\d{2})([^\n]*)|### ([^\n]+ - [^\n]+))$/gm)];
  if (!heads.length) return null;
  const last = heads[heads.length - 1];
  const body = text.slice(last.index + last[0].length);
  const block = (name) => {
    const m = body.match(new RegExp(`\\*\\*${name}\\*\\*\\s*\\n([\\s\\S]*?)(?=\\n\\*\\*[A-Z]|\\n##+ |$)`));
    return m ? m[1].trim() : '';
  };
  const title = last[3] ? `### ${last[3]}` : `## ${last[1]}${last[2]}`.trim();
  return { title, open: block('Open'), next: block('Next') };
}

/**
 * Compose the brief. Missing inputs degrade to named gaps, never silence.
 *
 * `floor: 'never'` drops the reinject block for harnesses whose session hook
 * ALREADY injects the discipline floor (gate-hook SessionStart, a wired
 * reinject call) — measured 2026-11-30: the floor landed twice per resume,
 * ~490 tok each. The omission gets a named marker so a deliberate skip never
 * reads as a found-missing-half. Default 'always' keeps single-source
 * adopters (the brief as their only floor path) fully covered.
 */
export function buildResumeBrief({ ledgerText = '', goalsText = '', routerText = '', floor = 'always', workBoard = [] } = {}) {
  // The floor is the cache-stable prefix: it is derived from the router and
  // does not change between sessions. Ledger pointers are volatile and go at
  // the end, so a new ledger entry never invalidates the prefix before it.
  const parts = [HEADER];

  if (floor === 'never') {
    parts.push('Floor: omitted by flag — the session hook already injects it.');
  } else {
    const block = buildReinject(routerText);
    parts.push(block || 'RE-INJECTED ROUTER CORE — NOT FOUND: no router text handed to this brief.');
  }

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

  const board = openWorkLine(workBoard);
  if (board) parts.push(board);

  return parts.join('\n\n') + '\n';
}

// ---- CLI ----
if (process.argv[1] && process.argv[1].endsWith('resume-brief.mjs')) {
  const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
  const read = (p) => { try { return readFileSync(p, 'utf8'); } catch { return ''; } };
  const ledgerPath = ledgerPathForRoot(repoRoot);
  const out = buildResumeBrief({
    ledgerText: ledgerPath ? read(ledgerPath) : '',
    goalsText: read(join(repoRoot, '.trust', 'goals.md')),
    routerText: read(join(repoRoot, 'WORKFLOW.md')) + '\n' + read(join(repoRoot, 'AGENTS.md')),
    floor: process.argv.includes('--no-floor') ? 'never' : 'always',
    workBoard: readWorkBoard(repoRoot),
  });
  process.stdout.write(out);
}
