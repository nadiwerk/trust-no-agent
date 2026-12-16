#!/usr/bin/env node
/**
 * Floor composer — bounded composition of canonical floor + overlay entries
 * (decision-composition ticket 02; spec AC4/AC5/AC6/AC7/AC10/AC13). Zero deps.
 *
 * The canonical session floor (Iron Laws + MANDATORY section) is emitted
 * VERBATIM and COMPLETE FIRST — overlays fill only the budget remainder. Each
 * entry is marked `user:` (second-class: may add steps, never relax a gate);
 * name collisions are namespaced, never shadowing canonical. Entries order
 * deterministically (anchor, then name). Entries that do not fit the budget
 * are returned as an omitted list — counted, never silently dropped.
 *
 * The budget guard mirrors the floor's existing bound (<4000 chars, pinned by
 * gate-hook.test E1); canonical-first means a broken or oversized registry can
 * never degrade the core discipline.
 *
 * composeFloor stays pure; the CLI below is only a driver over the runtime
 * seam — it exists because the global rules/tna-floor.md copy rotted for
 * weeks with no official regeneration path (upgrade-gaps item 4, 2026-12-08).
 */
import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const HEADER = '## USER OVERLAYS (second-class: may add steps, never relax a gate)';

export function composeFloor({ canonicalFloor, overlays = [], budget = 4000 }) {
  // Carry {names, line} pairs: the omitted list reads the entry's own name,
  // never a regex round-trip over the line the composer itself built.
  //
  // Anchored overlays keep a full line each — the anchor is load-bearing (it
  // hooks a canonical chain). Anchorless entries collapse to ONE compact line:
  // "no anchor (explicit-only) — load when: …" per skill duplicated what the
  // harness's skill registry already enumerates (measured 2026-11-30: ~22
  // lines ≈ 330 tok of pure name repetition per session start). The line is
  // atomic for the budget check — it fits whole or its names omit wholesale,
  // counted like every other omission.
  const sorted = [...overlays]
    .sort((a, b) => (a.extends || '').localeCompare(b.extends || '') || a.name.localeCompare(b.name));
  const rows = sorted
    .filter((o) => o.extends)
    .map((o) => ({
      names: [o.name],
      line: [
        `- user:${o.name}`,
        `extends ${o.extends}${o.role ? ` (${o.role})` : ''}`,
        o.triggers && o.triggers.length ? `load when: ${o.triggers.join(', ')}` : null,
      ].filter(Boolean).join(' — '),
    }));
  const looseNames = sorted.filter((o) => !o.extends).map((o) => o.name);
  if (looseNames.length) {
    rows.push({
      names: looseNames,
      line: `- user overlays (explicit-only — each loads by name): ${looseNames.join(', ')}`,
    });
  }

  let text = canonicalFloor;
  const omitted = [];
  if (rows.length) {
    let composed = `${canonicalFloor}\n\n${HEADER}\n`;
    for (const row of rows) {
      const candidate = `${composed}${row.line}\n`;
      if (candidate.length > budget) omitted.push(...row.names);
      else composed = candidate;
    }
    // If even the header did not fit, the floor stays canonical — the core
    // discipline is never truncated to make room for an overlay.
    if (composed.length <= budget) text = composed;
    else omitted.push(...rows.flatMap((r) => r.names));
  }
  return { text, omitted };
}

/**
 * CLI: node scripts/floor-composer.mjs --router <AGENTS.md> --out <file>
 *
 * Regenerates a floor file through the EXACT seam the session hook injects —
 * scanSessionOverlays in gate-hook.mjs — so the written file is byte-identical
 * to the runtime composition (pinned by floor-composer.test G2). Overlays scan
 * from the cwd's `.trust/skills-overlay`, exactly like the session hook: run
 * it from the tree whose overlays belong in the floor. The gate-hook import is
 * dynamic so the library half of this module never pulls the hook's closure
 * into gate-hook itself (circular).
 */
async function cliMain() {
  const args = process.argv.slice(2);
  const routerIdx = args.indexOf('--router');
  const outIdx = args.indexOf('--out');
  const routerFile = routerIdx === -1 ? null : args[routerIdx + 1];
  const outFile = outIdx === -1 ? null : args[outIdx + 1];
  if (!routerFile || !outFile) {
    console.error('usage: node scripts/floor-composer.mjs --router <AGENTS.md> --out <file>');
    process.exit(1);
  }
  const { scanSessionOverlays } = await import('./gate-floor.mjs');
  const composed = scanSessionOverlays(process.cwd(), dirname(resolve(routerFile)));
  if (!composed) {
    console.error(`no canonical floor found in the router tree of ${routerFile} — the Iron Laws/MANDATORY sections must exist there`);
    process.exit(1);
  }
  writeFileSync(outFile, composed.text.trimEnd() + '\n');
  console.log(`floor written: ${outFile} (${composed.text.length} chars, ${composed.omitted.length} overlay(s) omitted by budget)`);
}

if (typeof process.argv[1] === 'string' && process.argv[1].endsWith('floor-composer.mjs')) {
  cliMain().catch((e) => { console.error(`floor-composer: ${e && e.message ? e.message : e}`); process.exit(1); });
}
