#!/usr/bin/env node
/**
 * ts-runtime-honesty — witness for v1.1.3 T05 (upstream P1: pi/omp runtime
 * honesty, generalized).
 *
 * Measured pre-fix on node20.20.2 (this machine, 2026-12-14): seven suites
 * die raw with ERR_UNKNOWN_FILE_EXTENSION exit 1 — action-taxonomy-parity,
 * harness-general, omp-fixlist, pi-discipline, pi-recorder, veto-adapter,
 * veto-tool-coverage. A raw crash is neither a pass nor an honest
 * inconclusive: CI cannot tell "proven" apart from "the proof never ran",
 * and on v1.1.1 the dead child made negative security checks vacuously
 * green (the incident hook-trust-boundary T06 already fixed for itself).
 *
 * Required behavior (the upstream acceptance criterion): on a runtime that
 * cannot import TypeScript adapters, every TS-adapter suite exits 2 with an
 * INCONCLUSIVE banner — never exit 1 raw, never a vacuous ALL PASS. The
 * capability probe is a real import test, not a version parse.
 *
 * Testability seam: TNA_TS_PROBE_FORCE_UNSUPPORTED=1 forces the probe to
 * report incapability. The override can ONLY force the inconclusive
 * direction — it can never fabricate a pass, so it is safe by construction.
 * Pre-fix no suite reads it: every expectation below is RED on any runtime.
 *
 * Run: node scripts/ts-runtime-honesty.test.mjs
 */
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

const TS_SUITES = [
  'action-taxonomy-parity',
  'harness-general',
  'hook-trust-boundary',
  'omp-fixlist',
  'pi-discipline',
  'pi-recorder',
  'veto-adapter',
  'veto-tool-coverage',
];

const forcedEnv = { ...process.env, TNA_TS_PROBE_FORCE_UNSUPPORTED: '1' };

for (const suite of TS_SUITES) {
  const r = spawnSync(process.execPath, [join(HERE, `${suite}.test.mjs`)], {
    encoding: 'utf8', env: forcedEnv, timeout: 240000,
  });
  const out = `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
  check(`${suite}: forced-unsupported exits 2 (INCONCLUSIVE), not ${r.status}`, r.status === 2,
    `exit=${r.status} tail=${out.trim().split('\n').slice(-2).join(' | ').slice(0, 160)}`);
  check(`${suite}: forced-unsupported prints the INCONCLUSIVE banner`, /INCONCLUSIVE/.test(out));
  check(`${suite}: forced-unsupported never prints ALL PASS (vacuous green is the incident)`, !/ALL PASS/.test(out));
  check(`${suite}: forced-unsupported never crashes raw`, !/ERR_UNKNOWN_FILE_EXTENSION/.test(out));
}

// Control: the seam is an override, not a default — on a capable runtime
// without the variable the suites run their real assertions. One probe
// suite stands for the mechanism (the full set is CI's own battery).
{
  const clean = { ...process.env };
  delete clean.TNA_TS_PROBE_FORCE_UNSUPPORTED;
  const r = spawnSync(process.execPath, [join(HERE, 'hook-trust-boundary.test.mjs')], {
    encoding: 'utf8', env: clean, timeout: 240000,
  });
  const capable = r.status === 0;
  check('control: without the override hook-trust-boundary exits 0 on this (capable) runtime — the seam never over-triggers',
    capable, `exit=${r.status}`);
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
