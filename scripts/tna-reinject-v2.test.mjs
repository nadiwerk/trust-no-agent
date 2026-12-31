#!/usr/bin/env node
/**
 * Fail-first test for the opencode reinjection layer (Gap 1: after
 * compaction, the router floor — Iron Laws + MANDATORY section — falls out of
 * context and the ledger compensation relies on agent initiative, which evals
 * prove fails silently).
 *
 * Canonical builder: scripts/reinject.mjs (buildReinject, pure over router
 * text). The opencode port copies that module VERBATIM into the plugin dir
 * (reinject-core.mjs) and wires it to opencode V2's compaction surface:
 *
 *   event `session.compaction.ended`  ->  read the project router
 *   (WORKFLOW.md + AGENTS.md at the session directory; env TNA_ROUTER_ROOT
 *   overrides for tests) -> buildReinject(text) ->
 *   ctx.session.instructions.entry.put({ sessionID, key: 'tna-floor', value })
 *
 * Why instructions.entry (measured from the V2 plugin docs, 2026-11-15):
 * entries render as <context key="..."> blocks in the session's instructions
 * and update WITHOUT queuing a message turn — the floor returns to context at
 * the next step boundary with no transcript noise, and survives later turns.
 *
 * Run: node scripts/tna-reinject-v2.test.mjs   (exit 0 = green)
 */
import { mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const HERE = new URL('.', import.meta.url).href.replace(/file:\/\//, '');

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

// --- fixture: a router pair with the real shapes ----------------------------
const LAWS_TEXT = [
  '## Empat Iron Laws',
  '',
  '- No acting until the user confirms shared understanding; state the plan and wait.',
  '- No production code without a failing test written first and seen red.',
  '- No completion claims without fresh verification evidence run in this turn.',
  '- No expensive, irreversible, or shared-system action without explicit user sign-off.',
].join('\n');

const MANDATORY_TEXT = [
  '## Router',
  '',
  '### MANDATORY discipline skills — no self-trigger, no exception',
  '',
  '- **expect-fail** — load before writing any test. No production code without a failing test first.',
  '- **root-cause** — load before proposing any fix.',
  '- **receipts** — load before accepting any done claim.',
  '',
  '## Next heading',
  '',
  'body that must NOT appear in the floor',
].join('\n');

// --- unit: the plugin's floor builder ---------------------------------------
const mod = await import(new URL('../.opencode/plugins/tna-gate/reinjection.mjs', import.meta.url).href)
  .catch(() => ({ buildFloorFromRouter: null }));

check('reinjection module exists', typeof mod.buildFloorFromRouter === 'function', 'import failed — module not written yet');

if (typeof mod.buildFloorFromRouter === 'function') {
  const dir = mkdtempSync(join(tmpdir(), 'tna-reinject-'));
  writeFileSync(join(dir, 'WORKFLOW.md'), LAWS_TEXT);
  writeFileSync(join(dir, 'AGENTS.md'), MANDATORY_TEXT);

  // 1. Both halves present -> complete floor.
  const f1 = mod.buildFloorFromRouter(dir);
  check('complete floor carries the Iron Laws', /No acting until the user confirms/.test(f1) && /No expensive, irreversible/.test(f1), f1.slice(0, 200));
  check('complete floor carries the MANDATORY section', /MANDATORY discipline skills/.test(f1) && /receipts/.test(f1));
  check('floor stops at the next heading (no leak)', !f1.includes('body that must NOT appear'), f1.slice(-200));

  // 2. Missing WORKFLOW.md -> half floor that NAMES the missing half.
  const dir2 = mkdtempSync(join(tmpdir(), 'tna-reinject-'));
  writeFileSync(join(dir2, 'AGENTS.md'), MANDATORY_TEXT);
  const f2 = mod.buildFloorFromRouter(dir2);
  check('half router still emits a floor that names the missing half', f2.length > 0 && /NOT FOUND/.test(f2), f2.slice(0, 200));

  // 3. No router at all -> '' (graceful degradation, never a fake floor).
  const dir3 = mkdtempSync(join(tmpdir(), 'tna-reinject-'));
  check('empty router dir yields empty floor, no throw', mod.buildFloorFromRouter(dir3) === '');
  check('nonexistent dir yields empty floor, no throw', mod.buildFloorFromRouter(join(dir3, 'nope')) === '');
}

// --- integration: plugin wiring on a fake ctx --------------------------------
try {
  const plugMod = await import(new URL('../.opencode/plugins/tna-gate/index.js', import.meta.url).href);
  const plugin = plugMod.default;

  const routerDir = mkdtempSync(join(tmpdir(), 'tna-reinject-w-'));
  writeFileSync(join(routerDir, 'WORKFLOW.md'), LAWS_TEXT);
  writeFileSync(join(routerDir, 'AGENTS.md'), MANDATORY_TEXT);
  process.env.TNA_ROUTER_ROOT = routerDir;

  // Stable-line seam (F9 port): reinjection is the experimental.session.compacting
  // hook — output.context[] is the mutable reinjection surface, synchronous.
  const projDir1 = mkdtempSync(join(tmpdir(), 'tna-reinject-proj-'));
  const hooks = await plugin.server({ directory: projDir1, worktree: projDir1 });

  check('plugin exposes the compacting hook', typeof hooks['experimental.session.compacting'] === 'function');
  const out1 = { context: ['compaction summary so far'] };
  await hooks['experimental.session.compacting']({ sessionID: 'ses_c1' }, out1);
  check('floor rides the compaction context', out1.context.length === 2, JSON.stringify(out1.context.map((c) => c.length)));
  check('context floor carries the complete laws', out1.context.some((c) => /No acting until the user confirms/.test(c) && /receipts/.test(c)), (out1.context[1] ?? '').slice(0, 200));
  const out2 = { context: ['summary again', out1.context[1]] };
  await hooks['experimental.session.compacting']({ sessionID: 'ses_c1' }, out2);
  check('reinjection never duplicates the floor', out2.context.length === 2, `${out2.context.length} entries`);
  process.env.TNA_ROUTER_ROOT = '';

} catch (e) {
  check('plugin integration importable and drivable', false, String(e));
}

// --- integration: FS mirror of the floor attachment --------------------------
// The floor attachment is observable only inside the plugin (no public API
// reads instruction entries), so a live compaction cannot be verified from
// outside. The event loop's FS access persists (measured 2026-11-15, unlike
// hook callbacks), so the attach is ALSO logged to the project's
// .trust/tna-gate-log.jsonl with its own harness tag — the audit artifact
// doctor/ledger can read.
try {
  const { mkdtempSync, writeFileSync: wf, existsSync: ex, readFileSync: rf } = await import('node:fs');
  const osMod = await import('node:os');
  const plugMod = await import(new URL('../.opencode/plugins/tna-gate/index.js', import.meta.url).href);
  const plugin = plugMod.default;

  const projDir = mkdtempSync(join(osMod.tmpdir(), 'tna-floor-fs-'));
  // The floor builds from the project router — fixture it (block 1 reset the env root).
  wf(join(projDir, 'WORKFLOW.md'), LAWS_TEXT);
  wf(join(projDir, 'AGENTS.md'), MANDATORY_TEXT);
  const hooks2 = await plugin.server({ directory: projDir, worktree: projDir });
  const outc = { context: ['summary'] };
  await hooks2['experimental.session.compacting']({ sessionID: 'ses_floor' }, outc);

  const logPath = join(projDir, '.trust', 'tna-gate-log.jsonl');
  check('floor reinjection is mirrored to the project FS log', ex(logPath), 'no .trust/tna-gate-log.jsonl written');
  if (ex(logPath)) {
    const line = rf(logPath, 'utf8').trim().split('\n').pop();
    const entry = JSON.parse(line);
    check('FS mirror carries the reinjection harness tag', entry.harness === 'opencode-stable-reinject' && String(entry.command).includes('ses_floor'), line ?? '');
  }

} catch (e) {
  check('floor FS-mirror integration drivable', false, String(e));
}
process.env.TNA_ROUTER_ROOT = '';

console.log(failures === 0 ? 'ALL GREEN' : `${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
