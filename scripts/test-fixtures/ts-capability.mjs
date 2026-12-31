/**
 * ts-capability — the shared TypeScript-runtime capability probe (v1.1.3 T05).
 *
 * THE INCIDENT THIS EXISTS FOR
 * ----------------------------
 * Upstream v1.1.3 report P1, reproduced live on this machine (node20.20.2,
 * 2026-12-14): seven TS-adapter test suites died raw with
 * ERR_UNKNOWN_FILE_EXTENSION exit 1 — action-taxonomy-parity,
 * harness-general, omp-fixlist, pi-discipline, pi-recorder, veto-adapter,
 * veto-tool-coverage. A raw crash is neither pass nor honest inconclusive:
 * automation cannot tell "proven" apart from "the proof never ran", and on
 * v1.1.1 a dead child made negative security checks vacuously green (the
 * incident v1.1.2 T06 fixed inside hook-trust-boundary alone). This module
 * is the T06 pattern generalized: one probe, every suite.
 *
 * The probe is a real capability test, not a version parse: a node with a
 * loader hook or a patched stripper passes even when its version string
 * would not.
 *
 * Testability seam: TNA_TS_PROBE_FORCE_UNSUPPORTED=1 forces incapability.
 * The override can ONLY force the inconclusive direction — never fabricate
 * a pass — so it is safe by construction and lets the honesty witness run
 * on any runtime.
 *
 * Zero dependencies beyond node builtins; import from any test.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const TS_REQUIREMENT = 'node >= 22.18 or 24+ (TypeScript type stripping)';

export function probeTypeScriptSupport() {
  if (process.env.TNA_TS_PROBE_FORCE_UNSUPPORTED === '1') return false;
  const dir = mkdtempSync(join(tmpdir(), 'tna-tsprobe-'));
  const probe = join(dir, 'probe.ts');
  writeFileSync(probe, 'export const x: number = 1;\n');
  const driverFile = join(dir, 'drive.mjs');
  writeFileSync(driverFile, 'import(process.argv[2]).then(() => process.exit(0)).catch(() => process.exit(1));\n');
  const r = spawnSync(process.execPath, [driverFile, pathToFileURL(probe).href], { encoding: 'utf8' });
  rmSync(dir, { recursive: true, force: true });
  return r.status === 0;
}

/**
 * Whole-suite inconclusive exit for suites whose every check keys off the
 * TypeScript adapters: one skip line naming the suite, the INCONCLUSIVE
 * banner, exit 2 — the banner never reads ALL PASS, so an incapable runtime
 * can never print vacuous green. Returns nothing (exits).
 */
export function exitSuiteInconclusive(suite, { exit = true } = {}) {
  const why = `runtime cannot import TypeScript adapters — requires ${TS_REQUIREMENT}; inconclusive is a first-class state, never a pass`;
  console.log(`inconclusive - ${suite}: all checks :: ${why}`);
  console.log(`\nINCONCLUSIVE — this suite's proofs could not run on this runtime; security proof incomplete (requires ${TS_REQUIREMENT} for TypeScript adapters)`);
  if (exit) process.exit(2);
}
