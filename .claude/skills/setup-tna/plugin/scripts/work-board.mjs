/**
 * work-board.mjs — R7: the open work list is injected, never remembered.
 *
 * The model is bad at "what is still open" across a compaction. A small JSON
 * board beside the ledger is the mechanical source: the resume brief names the
 * open tickets every session, and closing a ticket shrinks the list.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export function readWorkBoard(root) {
  try {
    const raw = JSON.parse(readFileSync(join(root, '.trust', 'work-board.json'), 'utf8'));
    const tickets = Array.isArray(raw?.tickets) ? raw.tickets : [];
    return tickets.filter((t) => t && typeof t.id === 'string' && String(t.status ?? 'open') !== 'done');
  } catch {
    return [];
  }
}

/** One prompt line, or '' when the board is absent or fully closed. */
export function openWorkLine(tickets) {
  const open = (Array.isArray(tickets) ? tickets : []).filter((t) => String(t.status ?? 'open') !== 'done');
  if (!open.length) return '';
  return `OPEN WORK: ${open.map((t) => `${t.id} ${t.title ?? ''}`.trim()).join(' · ')}`;
}
