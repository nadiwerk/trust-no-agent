#!/usr/bin/env node
/**
 * Fail-first test for scripts/floor-composer.mjs — the bounded floor
 * composition seam (decision-composition ticket 02; spec AC4/AC5/AC6/AC7/AC10
 * feed/AC13). Zero dependencies. Run: node scripts/floor-composer.test.mjs
 * Exit 0 = all expectations hold. Exit 1 = composer behavior drift.
 *
 * Seam: composeFloor({ canonicalFloor, overlays, budget }) — pure; takes the
 * canonical session floor plus validated overlay entries and produces the
 * composed floor. Fixtures are hand-written literals (independent source of
 * truth): the canonical floor first and verbatim, `user:`-marked entries after
 * it, deterministic order, bounded budget with a counted omission list.
 */
import { composeFloor } from './floor-composer.mjs';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

const CANONICAL = 'RE-INJECTED ROUTER CORE:\n\n## Iron Laws\n\n```\nNO PRODUCTION CODE WITHOUT A FAILING TEST FIRST.\n```\n\nMANDATORY: expect-fail, root-cause, receipts.';
const entry = (name, anchor, role, triggers = []) => ({ name, extends: anchor, role, triggers, dir: name });

// ---- A. No overlays: the canonical floor passes through untouched ----
{
  const res = composeFloor({ canonicalFloor: CANONICAL, overlays: [], budget: 4000 });
  check('A1 no overlays -> composed floor is the canonical floor verbatim', res.text === CANONICAL, JSON.stringify(res));
  check('A2 no overlays -> nothing omitted', res.omitted.length === 0, JSON.stringify(res.omitted));
}

// ---- B. Canonical first and verbatim, entries marked user: (spec AC4/AC5) ----
{
  const overlays = [entry('error-forensics', 'root-cause/Phase-1', 'insert-after', ['error', 'crash'])];
  const res = composeFloor({ canonicalFloor: CANONICAL, overlays, budget: 4000 });
  check('B1 the canonical portion is a byte-identical prefix of the composed floor',
    res.text.startsWith(CANONICAL), JSON.stringify(res.text.slice(0, 200)));
  check('B2 the overlay entry is marked user:', /user:error-forensics/.test(res.text), res.text.slice(-300));
  check('B3 the entry names its anchor and role', /root-cause\/Phase-1/.test(res.text) && /insert-after/.test(res.text), res.text.slice(-300));
}

// ---- C. Name collisions namespaced, canonical never shadowed (spec AC7) ----
{
  const overlays = [entry('root-cause', 'root-cause/Phase-1', 'insert-before', [])];
  const res = composeFloor({ canonicalFloor: CANONICAL, overlays, budget: 4000 });
  check('C1 an overlay sharing a canonical name appears as user:<name>',
    /user:root-cause/.test(res.text), res.text.slice(-300));
  check('C2 the canonical floor portion is untouched by the collision',
    res.text.startsWith(CANONICAL), JSON.stringify(res.text.slice(0, 200)));
}

// ---- D. Budget: bounded, non-silent omission (spec AC6/AC10) ----
{
  // Boundary-sized registry: canonical (~150 chars) + many entries would blow
  // past a small budget without the rule.
  const overlays = Array.from({ length: 30 }, (_, i) =>
    entry(`skill-${String(i).padStart(2, '0')}`, 'root-cause/Phase-1', 'insert-after', ['a', 'b', 'c']));
  const res = composeFloor({ canonicalFloor: CANONICAL, overlays, budget: 400 });
  check('D1 the composed floor stays within the budget', res.text.length <= 400, `len=${res.text.length}`);
  check('D2 omitted overlays are returned as a counted list (never silent)',
    res.omitted.length > 0 && res.omitted.length + countIncluded(res.text) === overlays.length,
    JSON.stringify({ omitted: res.omitted.length, included: countIncluded(res.text) }));
  check('D3 the canonical portion survives even when everything else is omitted',
    res.text.startsWith(CANONICAL) || res.omitted.length === overlays.length, JSON.stringify(res.text.slice(0, 100)));
}

function countIncluded(text) {
  return (text.match(/^- user:/gm) || []).length;
}

// ---- F. Anchorless overlays collapse to one compact line (slim-tna A1) ----
// A registry of explicit-only overlays emits one `- user:<name> — no anchor
// (explicit-only) — load when: ...` line PER SKILL — on a real adopter that is
// ~22 lines duplicating what the harness's skill registry already lists
// (measured 2026-11-30: the composed floor spent ~330 tokens on names alone).
// Anchored overlays keep the full line (the anchor is load-bearing — it hooks
// a canonical chain); anchorless ones carry names only, which the registry
// already resolves, so they compress to a single counted line.
{
  const overlays = [
    entry('zeta', '', '', ['k1']),
    entry('anchored', 'root-cause/Phase-1', 'insert-after', ['x']),
    entry('alpha', '', '', []),
    entry('beta', '', '', ['k2', 'k3']),
  ];
  const res = composeFloor({ canonicalFloor: CANONICAL, overlays, budget: 4000 });
  const explicitLines = res.text.split('\n').filter((l) => /explicit-only/.test(l));
  check('F1 anchorless entries collapse to a single compact line',
    explicitLines.length === 1, JSON.stringify(explicitLines));
  check('F2 the compact line names every anchorless overlay (sorted)',
    /explicit-only[^\n]*alpha[^\n]*beta[^\n]*zeta/.test(res.text), res.text.slice(-400));
  check('F3 an anchored entry keeps its full per-entry line (anchor + role)',
    /- user:anchored[^\n]*root-cause\/Phase-1[^\n]*insert-after/.test(res.text),
    res.text.slice(-400));
}
{
  // Budget edge: the compact line is atomic — when it does not fit, ALL its
  // names land in the omitted list, counted never silently dropped.
  const overlays = Array.from({ length: 50 }, (_, i) => entry(`loose-${String(i).padStart(2, '0')}`, '', '', []));
  const res = composeFloor({ canonicalFloor: CANONICAL, overlays, budget: 400 });
  check('F4 an unfittable compact line omits all its names, counted',
    res.omitted.length === overlays.length && !/explicit-only/.test(res.text),
    JSON.stringify({ omitted: res.omitted.length, tail: res.text.slice(-80) }));
}
{
  // Mixed budget: anchored rows still get individual budget checks; a fitting
  // compact line does not push them out.
  const overlays = [
    entry('kept', 'root-cause/Phase-1', 'insert-after', []),
    ...Array.from({ length: 50 }, (_, i) => entry(`loose-${String(i).padStart(2, '0')}`, '', '', [])),
  ];
  const res = composeFloor({ canonicalFloor: CANONICAL, overlays, budget: 400 });
  check('F5 anchored rows survive when the compact line does not fit',
    /- user:kept/.test(res.text) && res.omitted.length === 50,
    JSON.stringify({ omitted: res.omitted.length, tail: res.text.slice(-120) }));
}

// ---- E. Determinism (spec AC13) ----
{
  const overlays = [
    entry('zulu', 'root-cause/Phase-2', 'wrap', ['x']),
    entry('alpha', 'root-cause/Phase-1', 'insert-after', ['y']),
    entry('mike', 'root-cause/Phase-1', 'insert-before', ['z']),
  ];
  const a = composeFloor({ canonicalFloor: CANONICAL, overlays, budget: 4000 });
  const b = composeFloor({ canonicalFloor: CANONICAL, overlays: [...overlays].reverse(), budget: 4000 });
  check('E1 identical registry (any input order) produces byte-identical output',
    a.text === b.text, JSON.stringify({ a: a.text.slice(-200), b: b.text.slice(-200) }));
  check('E2 entries order deterministically (anchor, then name)',
    /alpha[\s\S]*mike[\s\S]*zulu/.test(a.text), a.text.slice(-300));
}


// ---- F. Explicit-only compression format (xwf-11 pin, 2026-12-04) ----
// The audit measured per-skill verbose lines as context tax; the compressed
// single-line shape is the fix — pin it so a refactor cannot silently return
// to one line per overlay.
{
  const r = composeFloor({ canonicalFloor: 'X'.repeat(100), overlays: [
    { name: 'aaaa', extends: '', triggers: ['x'] },
    { name: 'bbbb', extends: '', triggers: [] },
  ], budget: 4000 });
  check('F1 explicit-only overlays compress to ONE names line',
    (r.text.match(/explicit-only/g) || []).length === 1 && /explicit-only — each loads by name\): aaaa, bbbb/.test(r.text),
    r.text.slice(-200));
}

// ---- G. CLI: --router/--out writes the floor identical to the runtime injection ----
// Origin 2026-12-08 (upgrade-gaps item 4): the global rules/tna-floor.md copy
// rotted for weeks because floor-composer was a pure library with no
// regeneration path. The CLI must write the SAME floor the session hook
// injects — pinned here against scanSessionOverlays, the runtime seam itself,
// so a drift in either direction fails loudly.
{
  const out = join(mkdtempSync(join(tmpdir(), 'floor-cli-')), 'floor.md');
  const repo = join(HERE, '..');
  const r = spawnSync(process.execPath, [join(HERE, 'floor-composer.mjs'), '--router', join(repo, 'AGENTS.md'), '--out', out],
    { cwd: repo, encoding: 'utf8', timeout: 30000 });
  check('G1 the CLI exits 0 and writes the out file',
    r.status === 0 && existsSync(out), `status=${r.status} err=${String(r.stderr ?? '').slice(0, 200)}`);
  if (existsSync(out)) {
    const written = readFileSync(out, 'utf8');
    const { scanSessionOverlays } = await import('./gate-floor.mjs');
    const runtime = scanSessionOverlays(repo);
    check('G2 the written floor is byte-identical to the runtime-composed floor',
      Boolean(runtime) && written.trim() === runtime.text.trim(),
      `written=${written.length}chars runtime=${runtime ? runtime.text.length : 'null'}`);
    check('G3 the canonical floor content is present (Iron Laws, independent source of truth)',
      /## Iron Laws/.test(written) && /No production code without a failing test/i.test(written),
      written.slice(0, 200));
    check('G4 the CLI refuses cleanly without --out or --router (never a silent stdout write)',
      spawnSync(process.execPath, [join(HERE, 'floor-composer.mjs'), '--router', join(repo, 'AGENTS.md')], { encoding: 'utf8', timeout: 30000 }).status !== 0,
      'missing-arg run exited 0');
  }
}

console.log(failures === 0 ? '\nAll floor-composer expectations hold.' : `\nFAIL: ${failures} expectation(s) broken.`);
process.exit(failures === 0 ? 0 : 1);
