/**
 * reinjection — the Gap-1 layer behind the opencode plugin: after compaction,
 * the router floor (Iron Laws + MANDATORY section) returns to context.
 *
 * Canonical builder: scripts/reinject.mjs — copied VERBATIM into this plugin
 * dir as reinject-core.mjs (same content, no drift at copy time; re-copy on
 * upstream updates). buildFloorFromRouter is the thin seam over it: locate the
 * project router (WORKFLOW.md + AGENTS.md at the session directory, or
 * TNA_ROUTER_ROOT for tests), read both, hand the joined text to
 * buildReinject.
 *
 * Injection surface (measured from the V2 plugin docs, 2026-11-15):
 * ctx.session.instructions.entry.put({ sessionID, key, value }) — keyed
 * session instructions render as <context key="..."> blocks and update at the
 * next step boundary WITHOUT queuing a message turn. The plugin attaches the
 * floor under key 'tna-floor' when `session.compaction.ended` fires, so
 * sessions never compacted pay nothing (context is a budget, AGENTS.md §8).
 *
 * Degradation (reinject.mjs contract, unchanged): a half router still emits a
 * floor that NAMES the missing half; no readable router emits '' and the
 * wiring then attaches nothing — never a fake floor, never a thrown error.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildReinject } from './reinject-core.mjs';

export const FLOOR_KEY = 'tna-floor';

/** Router file names, in reinject.mjs's canonical order (laws, then mandatory). */
export const ROUTER_FILES = ['WORKFLOW.md', 'AGENTS.md'];

/**
 * Build the floor from a directory holding the project router.
 * @param {string} dir directory to read WORKFLOW.md + AGENTS.md from
 * @returns {string} the re-injection block, '' when nothing readable
 */
export function buildFloorFromRouter(dir) {
  if (typeof dir !== 'string' || dir.trim() === '') return '';
  const texts = [];
  for (const name of ROUTER_FILES) {
    try {
      texts.push(readFileSync(join(dir, name), 'utf8'));
    } catch {
      /* a missing source is named in the emitted block, not thrown */
    }
  }
  if (!texts.length) return '';
  try {
    return buildReinject(texts.join('\n\n'));
  } catch {
    return '';
  }
}

/**
 * Resolve the router directory for a session: TNA_ROUTER_ROOT wins (tests,
 * single-source installs), else the session's own directory.
 * @param {string | undefined} sessionDirectory
 */
export function resolveRouterDir(sessionDirectory) {
  const env = process.env.TNA_ROUTER_ROOT;
  if (typeof env === 'string' && env.trim() !== '') return env;
  return typeof sessionDirectory === 'string' ? sessionDirectory : '';
}

/**
 * Compact session-start resume brief for the stable-line system transform.
 * Zero external dependencies by design: the opencode plugin must stay a
 * self-contained tree, so this intentionally does not import doctor-checks.
 *
 * Ledger resolution: prefer `.trust/progress.txt`, then root `progress.txt`;
 * the first existing non-empty file wins. Newest means the last `## ` heading.
 * `Open`/`Next` are recognized in the ledger's bold-block shape and as inline
 * `Open:`/`Next:` lines. `.trust/goals.md` contributes its first five
 * non-empty lines when present. Every absence degrades to '' or omission.
 */
export function buildResumeBriefFromDir(projectDir) {
  if (typeof projectDir !== 'string' || projectDir.trim() === '') return '';
  try {
    const read = (path) => { try { return readFileSync(path, 'utf8'); } catch { return ''; } };
    const ledgerText = [join(projectDir, '.trust', 'progress.txt'), join(projectDir, 'progress.txt')]
      .map(read)
      .find((text) => text.trim()) ?? '';
    if (!ledgerText) return '';

    const lines = ledgerText.split('\n');
    let headIndex = -1;
    for (let i = 0; i < lines.length; i++) {
      if (/^##\s+/.test(lines[i])) headIndex = i;
    }
    if (headIndex < 0) return '';
    const title = lines[headIndex].trim();
    const body = lines.slice(headIndex + 1);

    const section = (name) => {
      const inlinePrefix = `${name}:`;
      for (let i = 0; i < body.length; i++) {
        const trimmed = body[i].trim();
        if (trimmed.startsWith(inlinePrefix)) return trimmed.slice(inlinePrefix.length).trim();
        if (trimmed !== `**${name}**`) continue;
        const collected = [];
        for (let j = i + 1; j < body.length; j++) {
          const line = body[j].trim();
          if (line.startsWith('**') || line.startsWith('##')) break;
          if (!line && collected.length) break;
          if (line) collected.push(line);
        }
        return collected.join('\n');
      }
      return '';
    };

    const parts = [
      'RESUME BRIEF (session-start — forward pointers):',
      `Last entry: ${title}`,
    ];
    const next = section('Next');
    const open = section('Open');
    if (next) parts.push(`Next: ${next}`);
    if (open) parts.push(`Open: ${open}`);

    const goals = read(join(projectDir, '.trust', 'goals.md'))
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, 5);
    if (goals.length) parts.push(`Standing goals:\n${goals.join('\n')}`);

    // R7: the open work board is mechanical state, not memory.
    try {
      const board = JSON.parse(read(join(projectDir, '.trust', 'work-board.json')));
      const openTickets = (Array.isArray(board?.tickets) ? board.tickets : [])
        .filter((t) => t && typeof t.id === 'string' && String(t.status ?? 'open') !== 'done');
      if (openTickets.length) {
        parts.push(`OPEN WORK: ${openTickets.map((t) => `${t.id} ${t.title ?? ''}`.trim()).join(' · ')}`);
      }
    } catch { /* no board: omission, not a guess */ }
    return parts.join('\n');
  } catch {
    return '';
  }
}
