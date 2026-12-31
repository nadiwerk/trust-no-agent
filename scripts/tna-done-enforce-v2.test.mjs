#!/usr/bin/env node
/**
 * Fail-first: the done-gate must ENFORCE, not merely flag (Master 2026-11-17).
 *
 * Claude Code has a Stop hook that can block an unverified completion claim.
 * OpenCode V2 has no completion veto, but `session.execution.succeeded` fires
 * with the turn's messages available, and `ctx.session.prompt({delivery:'steer'})`
 * can re-enter the agent. A claim without an evidence tool therefore triggers
 * a correction turn — the agent cannot just stop on an unverified "done".
 *
 * Seams: doneEnforcementVerdict (pure) + plugin.setup(fake ctx) integration.
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const plug = (n) => new URL(`../.opencode/plugins/tna-gate/${n}`, import.meta.url);
let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

const mod = await import(plug('done-enforce.mjs')).catch(() => null);
check('E0 done-enforce module exists', !!mod && typeof mod.doneEnforcementVerdict === 'function');
if (mod && typeof mod.doneEnforcementVerdict === 'function') {
  const v1 = mod.doneEnforcementVerdict({ claim: 'selesai', evidence: false, correctionCount: 0, corrected: [] });
  check('E1 unverified claim triggers enforcement', v1.enforce === true, JSON.stringify(v1));
  const v2 = mod.doneEnforcementVerdict({ claim: 'selesai', evidence: true, correctionCount: 0, corrected: [] });
  check('E2 verified claim passes', v2.enforce === false, JSON.stringify(v2));
  const v3 = mod.doneEnforcementVerdict({ claim: 'selesai', evidence: false, correctionCount: 0, corrected: ['fp1'], fingerprint: 'fp1' });
  check('E3 same claim is not corrected twice', v3.enforce === false, JSON.stringify(v3));
  const v4 = mod.doneEnforcementVerdict({ claim: 'tuntas', evidence: false, correctionCount: 3, corrected: [] });
  check('E4 correction cap prevents a runaway loop', v4.enforce === false, JSON.stringify(v4));
  check('E5 correction prompt demands fresh verification', /verifikasi|verification/i.test(mod.CORRECTION_PROMPT ?? ''), mod.CORRECTION_PROMPT);

  const l1 = mod.doneEnforcementVerdict({ claim: 'selesai', evidence: true, modifiedFiles: true, ledgerTouched: false });
  check('E10 verified claim after file edits still needs ledger', l1.enforce === true && l1.kind === 'ledger', JSON.stringify(l1));
  const l2 = mod.doneEnforcementVerdict({ claim: 'selesai', evidence: true, modifiedFiles: true, ledgerTouched: true });
  check('E11 updated ledger releases the claim', l2.enforce === false, JSON.stringify(l2));
  check('E12 ledger correction names progress.txt', /progress\.txt/.test(mod.LEDGER_CORRECTION_PROMPT ?? ''), mod.LEDGER_CORRECTION_PROMPT);
}

// Integration on the stable line (F9 port, 2026-12-15): the steer mechanism
// this suite pinned — session.prompt re-entry + keyed instruction entries —
// has NO seam in opencode 1.19.x plugin Hooks. The enforcement half of the
// done-gate is RETIRED there with the degradation documented in the port
// header; what runs on stable is the FLAG half (claim-without-evidence is
// logged at session.idle — pinned live in tna-done-gate-v2.test.mjs). The
// pure verdict logic above stays pinned — it is the same module every
// harness consumes, and a future client-mediated steer (input.client session
// prompt) would reactivate it without a logic change. This pin guards the
// honesty of that documentation: if the header stops naming the degradation,
// this suite fails.
{
  const { default: plugin } = await import(plug('index.js'));
  check('E6 stable: plugin exposes the lifecycle event hook the flag half rides',
    typeof plugin?.server === 'function');
  const { readFileSync: rf2 } = await import('node:fs');
  const src = rf2(new URL('../.opencode/plugins/tna-gate/index.js', import.meta.url), 'utf8');
  check('E7 stable: the port header documents the done-gate degradation honestly',
    /done-gate is FLAG-ONLY/.test(src), 'degradation note missing from the port header');
}

console.log(failures === 0 ? 'ALL GREEN' : `${failures} FAILURE(S)`);
