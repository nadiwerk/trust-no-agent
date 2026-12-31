#!/usr/bin/env node
/**
 * presence-circularity — witness for v1.1.3 T06 (upstream P1: harness
 * presence circularity).
 *
 * Measured live on this machine (2026-12-14, matching the upstream reporter's
 * machine class): ~/.gemini/settings.json exists and its ENTIRE content is
 * TNA-owned hook wiring pointing at ~/.tna/veto-hooks/gemini/hook.mjs; no
 * gemini or agy binary exists anywhere. Yet the readiness matrix counted the
 * file as independent gemini presence — TNA's own install writing the
 * evidence that then "proves" the harness. Presence by self-certification is
 * circular: dormant/residue collapses into active, and the matrix demands
 * readiness for a harness that does not exist.
 *
 * Required behavior (the upstream acceptance criterion):
 *   - TNA-owned wiring NEVER self-certifies presence — a config whose whole
 *     meaningful content is TNA hook entries is residue, not evidence.
 *   - Independent content still counts: non-TNA keys, non-TNA hooks, binaries
 *     on PATH — the fix must not overreach (real users stay detected).
 *   - Residue without presence classifies dormant — never an active demand.
 *   - An unparseable config is never TNA's own writing — it is independent.
 *
 * Run: node scripts/presence-circularity.test.mjs
 */
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withHome } from './test-fixtures/readiness.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const { buildHarnessReadinessMatrix } = await import('./harness-readiness-matrix.mjs');
const { planGeminiConfig, planAgyConfig, planDevinConfig } = await import('./onboarding.mjs');

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

// Build the exact shape installUserLevelFixture writes: the harness config
// containing ONLY TNA-owned hook entries, plus the residue hook file.
function seedCircularFixture(harness) {
  const dir = mkdtempSync(join(tmpdir(), `tna-circ-${harness}-`));
  const home = join(dir, 'home');
  const proj = join(dir, 'proj');
  mkdirSync(proj, { recursive: true });
  const hookPath = join(home, '.tna', 'veto-hooks', harness, 'hook.mjs');
  mkdirSync(dirname(hookPath), { recursive: true });
  writeFileSync(hookPath, '// residue\n');
  const file = harness === 'devin'
    ? join(home, '.config', 'devin', 'config.json')
    : harness === 'antigravity'
      ? join(home, '.gemini', 'config', 'hooks.json')
      : join(home, '.gemini', 'settings.json');
  mkdirSync(dirname(file), { recursive: true });
  const plan = harness === 'devin' ? planDevinConfig({}, hookPath) : harness === 'antigravity' ? planAgyConfig({}, hookPath) : planGeminiConfig({}, hookPath);
  writeFileSync(file, JSON.stringify(plan.merged, null, 2) + '\n');
  return { dir, home, proj, file, hookPath };
}

function matrixEntry(proj, harness) {
  const entries = buildHarnessReadinessMatrix({ cwd: proj, readinessHarness: 'unknown', groups: [], components: null });
  return entries.find((e) => e.harness === harness);
}

// Hermeticity: the host machine's real PATH carries real harness binaries
// (this machine HAS devin on PATH — measured live when the devin fixture
// correctly read present=true against pure residue). Presence-through-binary
// is correct behavior, so every fixture run pins PATH to a controlled empty
// dir unless the fixture itself plants a binary (P3).
function withControlledPath(home, fn, binDir = null) {
  const controlled = binDir ?? join(home, 'empty-bin');
  mkdirSync(controlled, { recursive: true });
  const oldPath = process.env.PATH;
  process.env.PATH = controlled;
  try { return fn(); }
  finally { process.env.PATH = oldPath; }
}

function evaluate(fx, harness, binDir = null) {
  return withHome(fx.home, () => withControlledPath(fx.home, () => matrixEntry(fx.proj, harness), binDir));
}

for (const harness of ['gemini', 'antigravity', 'devin']) {
  // P1 — the upstream shape: pure TNA wiring + no binary => NOT present, dormant row.
  {
    const fx = seedCircularFixture(harness);
    const entry = evaluate(fx, harness);
    check(`${harness} P1 pure TNA-owned wiring never self-certifies presence — the row is dormant, not active`,
      entry?.dormant === true, JSON.stringify(entry ?? 'no row').slice(0, 200));
    rmSync(fx.dir, { recursive: true, force: true });
  }

  // P2 — control: one non-TNA key in the same file is independent evidence.
  {
    const fx = seedCircularFixture(harness);
    const cfg = JSON.parse(readFileSync(fx.file, 'utf8'));
    cfg.__user_setting = 'independent-content';
    writeFileSync(fx.file, JSON.stringify(cfg, null, 2) + '\n');
    const entry = evaluate(fx, harness);
    check(`${harness} P2 control: non-TNA content in the config is real presence evidence — no overreach`,
      entry && entry.dormant === false, JSON.stringify(entry ?? 'no row').slice(0, 200));
    rmSync(fx.dir, { recursive: true, force: true });
  }

  // P3 — control: pure residue wiring plus a real binary on PATH is presence.
  {
    const fx = seedCircularFixture(harness);
    const binDir = join(fx.home, 'bin');
    mkdirSync(binDir, { recursive: true });
    const binName = harness === 'devin' ? 'devin' : harness === 'antigravity' ? 'agy' : 'gemini';
    for (const name of new Set([binName, harness === 'antigravity' ? 'antigravity' : binName])) {
      // Windows PATH resolution needs an executable extension (PATHEXT); POSIX
      // needs an executable bit. Plant the platform's shape so the control
      // exercises the real resolution path on both.
      if (process.platform === 'win32') writeFileSync(join(binDir, `${name}.CMD`), '@echo off\r\n');
      else {
        writeFileSync(join(binDir, name), '#!/bin/sh\n');
        chmodSync(join(binDir, name), 0o755);
      }
    }
    const entry = evaluate(fx, harness, binDir);
    check(`${harness} P3 control: a real binary on PATH is independent presence even over pure residue wiring`,
      entry && entry.dormant === false, JSON.stringify(entry ?? 'no row').slice(0, 200));
    rmSync(fx.dir, { recursive: true, force: true });
  }

  // P4a — the undo-shaped residue: hooks arrays stripped empty, exactly what
  // TNA's undo writes after removing its entries. Indistinguishable from
  // TNA authorship, so it must not certify presence.
  {
    const fx = seedCircularFixture(harness);
    writeFileSync(fx.file, JSON.stringify({ hooks: { BeforeTool: [], AfterTool: [], SessionStart: [] } }) + '\n');
    const entry = evaluate(fx, harness);
    check(`${harness} P4a undo-shaped residue (stripped-empty hook arrays) never certifies presence`,
      entry?.dormant === true, JSON.stringify(entry ?? 'no row').slice(0, 200));
    rmSync(fx.dir, { recursive: true, force: true });
  }

  // P4b — control: a bare empty object is never TNA-authored (install writes
  // merged entries, undo preserves shape) — its existence implies foreign
  // origin. Weak evidence, but independent: no overreach.
  {
    const fx = seedCircularFixture(harness);
    writeFileSync(fx.file, '{}\n');
    const entry = evaluate(fx, harness);
    check(`${harness} P4b control: a bare empty object is foreign-authored — independent, not circular`,
      entry && entry.dormant === false, JSON.stringify(entry ?? 'no row').slice(0, 200));
    rmSync(fx.dir, { recursive: true, force: true });
  }

  // P5 — a config TNA never could have written (corrupt JSON) is independent:
  // residue analysis can never claim it, so presence evidence stands.
  {
    const fx = seedCircularFixture(harness);
    writeFileSync(fx.file, '{ this is not json ');
    const entry = evaluate(fx, harness);
    check(`${harness} P5 an unparseable config is independent evidence — TNA never writes corrupt files`,
      entry && entry.dormant === false, JSON.stringify(entry ?? 'no row').slice(0, 200));
    rmSync(fx.dir, { recursive: true, force: true });
  }
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
