#!/usr/bin/env node
/**
 * Fail-first test for live-host proof ergonomics (v1.1.2 hardening T07,
 * upstream gap report 2026-12-13, P2).
 *
 * Measured upstream: after a correct install, doctor correctly separates
 * installation readiness from live-host proof — but the operator still has
 * to assemble the harness-specific proof steps manually. Doctor points at
 * documentation; the gap is pure ergonomics, and it is real: OpenCode and
 * Claude stayed live-host unattested in the reference adopter because nobody
 * assembled the proof.
 *
 * Required invariant:
 *   - doctor prints the exact harness-specific next proof step/command for
 *     each detected harness when proof is missing
 *   - operator attestation stays labeled operator attestation, never
 *     independent verification
 *   - a stale plugin install names the documented update path precisely
 *   - lack of live-host proof stays distinct from an installation defect
 *
 * Zero dependencies. Run: node scripts/live-host-proof-runbook.test.mjs
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

let lhp = null;
let lhpError = null;
try { lhp = await import('./live-host-proof.mjs'); } catch (e) { lhpError = e; }

// ---- R-series: the runbook unit ----
{
  const rb = lhp?.proofRunbook ? lhp.proofRunbook('devin') : null;
  check('R1a proofRunbook exists and returns harness-specific steps', rb != null && Array.isArray(rb.steps) && rb.steps.length >= 3, lhpError ? String(lhpError).slice(0, 120) : JSON.stringify(rb));
  check('R1b the steps name the harness being proven', JSON.stringify(rb?.steps ?? []).includes('devin'));
  check('R1c the exact attestation command is pre-filled with the harness',
    typeof rb?.attestCommand === 'string' && rb.attestCommand.includes('--harness devin') && rb.attestCommand.includes('--attest-live-host'),
    rb?.attestCommand);
  check('R1d the runbook includes the two-sided deny-then-allow shape',
    /deny/i.test(JSON.stringify(rb?.steps ?? [])) && /allow/i.test(JSON.stringify(rb?.steps ?? [])));
  const rb2 = lhp?.proofRunbook ? lhp.proofRunbook('opencode') : null;
  check('R2 the runbook is actually harness-specific (opencode differs from devin)',
    JSON.stringify(rb2?.steps ?? []) !== JSON.stringify(rb?.steps ?? []) && JSON.stringify(rb2?.steps ?? []).includes('opencode'));
  check('R3 the runbook never claims independent verification',
    !/independent verification\b/.test(JSON.stringify(rb?.steps ?? [])) || /never|not independent/.test(JSON.stringify(rb?.steps ?? [])));
}

// ---- D-series: doctor integration ----
function doctorIn(projDir, home) {
  const r = spawnSync(process.execPath, [join(HERE, 'doctor.mjs')], {
    cwd: projDir, encoding: 'utf8', timeout: 120000,
    env: { ...process.env, HOME: home, USERPROFILE: home },
  });
  return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}
function fixture(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const home = join(dir, 'home');
  const proj = join(dir, 'proj');
  mkdirSync(home, { recursive: true });
  mkdirSync(join(proj, '.trust'), { recursive: true });
  mkdirSync(join(proj, '.pi'), { recursive: true });
  writeFileSync(join(proj, 'AGENTS.md'), '# fixture\n');
  writeFileSync(join(proj, '.trust', 'tna-version'), '1.1.1\n');
  return { dir, home, proj, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
{
  // D1: no live-host proof → doctor prints the exact harness-specific next step
  const fx = fixture('tna-t07-noproof-');
  const r = doctorIn(fx.proj, fx.home);
  check('D1a doctor output carries a next-steps runbook for the unattested harness',
    /next step|runbook|proof steps/i.test(r.out) || /--attest-live-host/.test(r.out),
    r.out.split('\n').filter((l) => /proof|attest/i.test(l)).join(' | ').slice(0, 400));
  check('D1b the exact attestation command appears pre-filled',
    /--attest-live-host/.test(r.out) && /--harness/.test(r.out),
    r.out.split('\n').filter((l) => /attest/.test(l)).join(' | ').slice(0, 300));
  check('D1c unattested proof is NOT an installation defect (separate verdicts)',
    !/installation readiness.*defect|defect.*unattested/i.test(r.out));
  fx.cleanup();
}
{
  // D2: superseded attestation (router mismatch) → unattested, never current
  const fx = fixture('tna-t07-superseded-');
  writeFileSync(join(fx.proj, '.trust', 'live-proof.md'), 'proof notes\n');
  writeFileSync(join(fx.proj, '.trust', 'live-host-proof.json'), JSON.stringify({
    schema: 1, type: 'operator-attestation', harness: 'pi', routerVersion: '1.0.0',
    attestedAt: '2026-12-01T00:00:00.000Z', evidence: '.trust/live-proof.md',
    statement: 'the operator ran a two-sided deny-then-allow proof in a real harness session',
  }, null, 2));
  // The superseded path needs the stamp's router version as the reference —
  // without it there is nothing to be superseded against.
  writeFileSync(join(fx.proj, '.trust', 'onboarding.json'), JSON.stringify({
    schema: 2, components: { floor: true, hooks: true, overlays: false, evidenceGate: true },
    harness: 'pi', routerVersion: '1.1.1', consentedAt: '2026-12-10T00:00:00.000Z', did: {},
  }, null, 2));
  const r = doctorIn(fx.proj, fx.home);
  check('D2a a superseded attestation is never reported current',
    !/live host proof operator-attested/.test(r.out), r.out.split('\n').filter((l) => /live host proof/i.test(l)).join(' | ').slice(0, 300));
  check('D2b the superseded state is named with the reason',
    /superseded/.test(r.out), r.out.split('\n').filter((l) => /proof/i.test(l)).join(' | ').slice(0, 400));
  check('D2c the next-steps runbook is offered again for re-proof',
    /--attest-live-host/.test(r.out));
  fx.cleanup();
}
{
  // D3: valid current attestation → operator-attested, labeled, no runbook needed
  const fx = fixture('tna-t07-current-');
  // The stamp's router version must match the installer's own derivation —
  // readRouterVersion() reasons from CHANGELOG/VERSION/plugin manifests, all
  // version-controlled. v1.1.3 T04 hermeticity fix: the pre-fix test read
  // .trust/tna-version — install state that is gitignored and absent in every
  // fresh clone, so the test crashed ENOENT before evaluating anything.
  const { readRouterVersion } = await import('./onboarding.mjs');
  const version = readRouterVersion();
  writeFileSync(join(fx.proj, '.trust', 'tna-version'), `${version}\n`);
  writeFileSync(join(fx.proj, '.trust', 'live-proof.md'), 'proof notes\n');
  writeFileSync(join(fx.proj, '.trust', 'live-host-proof.json'), JSON.stringify({
    schema: 1, type: 'operator-attestation', harness: 'pi', routerVersion: version,
    attestedAt: new Date().toISOString(), evidence: '.trust/live-proof.md',
    statement: 'the operator ran a two-sided deny-then-allow proof in a real harness session',
  }, null, 2));
  writeFileSync(join(fx.proj, '.trust', 'onboarding.json'), JSON.stringify({
    schema: 2, components: { floor: true, hooks: true, overlays: false, evidenceGate: true },
    harness: 'pi', routerVersion: version, consentedAt: '2026-12-10T00:00:00.000Z', did: {},
  }, null, 2));
  const r = doctorIn(fx.proj, fx.home);
  check('D3a a current attestation is operator-attested',
    /operator-attested/.test(r.out), r.out.split('\n').filter((l) => /proof/i.test(l)).join(' | ').slice(0, 400));
  check('D3b it stays labeled as attestation, never independent verification',
    /operator attestation, not independent verification/.test(r.out) || /attestation, not independent/.test(r.out),
    r.out.split('\n').filter((l) => /attest/i.test(l)).join(' | ').slice(0, 300));
  fx.cleanup();
}
{
  // D4: stale plugin verdict names the precise update path
  const src = readFileSync(join(HERE, 'doctor-checks.mjs'), 'utf8');
  check('D4 the stale-plugin verdict names the precise update command, not just a docs section',
    /claude plugin|plugin marketplace|plugin update/.test(src),
    'no precise plugin-manager command in the verdict text');
}

// ---- M1-M4: multi-harness attestation coexistence (v1.1.4, measured live on
// the owner machine 2026-12-15). The artifact was keyed per-project but not
// per-harness: schema-1 writeLiveHostProof overwrites the whole file, so the
// second attestation ever recorded (claude) silently destroyed the first
// (droid) — the matrix could never show two harnesses attested at once, and
// the owner's machine regressed droid to unattested the moment claude was
// attested. The artifact must carry every harness's attestation at once.
{
  const tmp = mkdtempSync(join(tmpdir(), 'tna-lhp-multi-'));
  const proj = join(tmp, 'proj');
  mkdirSync(join(proj, '.trust'), { recursive: true });
  writeFileSync(join(proj, '.trust', 'proof-a.md'), 'proof notes a\n');
  writeFileSync(join(proj, '.trust', 'proof-b.md'), 'proof notes b\n');
  const version = '1.1.3';
  lhp.writeLiveHostProof(proj, { harness: 'droid', evidence: '.trust/proof-a.md', routerVersion: version });
  lhp.writeLiveHostProof(proj, { harness: 'claude', evidence: '.trust/proof-b.md', routerVersion: version });
  const first = lhp.readLiveHostProof(proj, { harness: 'droid', expectedVersion: version });
  check('M1 the first attestation survives the second — droid still operator-attested after claude attests',
    first.state === 'operator-attested', `state=${first.state} reason=${String(first.reason || '').slice(0, 140)}`);
  const second = lhp.readLiveHostProof(proj, { harness: 'claude', expectedVersion: version });
  check('M2 the second attestation reads back — claude operator-attested',
    second.state === 'operator-attested', `state=${second.state} reason=${String(second.reason || '').slice(0, 140)}`);
  const absent = lhp.readLiveHostProof(proj, { harness: 'opencode', expectedVersion: version });
  check('M3 a harness with no attestation still reads unattested honestly',
    absent.state === 'unattested', `state=${absent.state}`);
  // M4 backward compatibility: a legacy schema-1 artifact (the shape every
  // adopter machine carries today) still reads correctly.
  const tmp2 = mkdtempSync(join(tmpdir(), 'tna-lhp-legacy-'));
  const proj2 = join(tmp2, 'proj');
  mkdirSync(join(proj2, '.trust'), { recursive: true });
  writeFileSync(join(proj2, '.trust', 'proof.md'), 'notes\n');
  writeFileSync(join(proj2, '.trust', 'live-host-proof.json'), JSON.stringify({
    schema: 1, type: 'operator-attestation', harness: 'droid', routerVersion: version,
    attestedAt: new Date().toISOString(), evidence: '.trust/proof.md',
    statement: 'the operator ran a two-sided deny-then-allow proof in a real harness session',
  }, null, 2));
  const legacy = lhp.readLiveHostProof(proj2, { harness: 'droid', expectedVersion: version });
  check('M4 legacy schema-1 artifacts still read operator-attested (backward compatibility)',
    legacy.state === 'operator-attested', `state=${legacy.state} reason=${String(legacy.reason || '').slice(0, 140)}`);
  // M5 migration honesty: a write against a legacy schema-1 artifact preserves
  // the existing harness — the migration never destroys what already exists.
  lhp.writeLiveHostProof(proj2, { harness: 'claude', evidence: '.trust/proof.md', routerVersion: version });
  const migrated = lhp.readLiveHostProof(proj2, { harness: 'droid', expectedVersion: version });
  check('M5 schema-1→2 migration preserves the pre-existing attestation',
    migrated.state === 'operator-attested', `state=${migrated.state} reason=${String(migrated.reason || '').slice(0, 140)}`);
  rmSync(tmp, { recursive: true, force: true });
  rmSync(tmp2, { recursive: true, force: true });
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
