#!/usr/bin/env node
/**
 * Fail-first seams for the separated installation-readiness/live-host-proof
 * verdict and the operator-attestation artifact. Run:
 * node scripts/readiness-verdicts.test.mjs
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { moduleClosureNames } from './payload-closure.mjs';
import { baseFixture, runOnboarding } from './test-fixtures/readiness.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const { formatLayerReadiness } = await import('./onboarding.mjs');
const { readLiveHostProof } = await import('./live-host-proof.mjs');

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

const rowsForCompleteInstall = [
  { key: 'floor', label: 'floor', state: 'active' },
  { key: 'mandatoryGate', label: 'mandatory-gate', state: 'active' },
  { key: 'veto', label: 'veto', state: 'active' },
  { key: 'evidenceRecorder', label: 'evidence-recorder', state: 'active' },
  { key: 'doneGate', label: 'done-gate', state: 'unsupported' },
  { key: 'ledgerAppendOnly', label: 'ledger-append-only', state: 'active' },
  { key: 'outputTrim', label: 'output-trim', state: 'active' },
];

const isolatedEnv = (dir) => {
  const home = join(dir, 'home');
  mkdirSync(home, { recursive: true });
  return { ...process.env, HOME: home, USERPROFILE: home, APPDATA: home, CLAUDE_PLUGIN_ROOT: '' };
};

// Attestation requires the hashed T4 matrix (T10). A fixture that stops at the
// evidence file would only prove the refusal path, so every attestation case
// below gets a complete 8xK1-K13 matrix built by the real builder.
const { buildT4Matrix, writeT4Matrix, T4_HARNESSES, T4_CASES } = await import('./t4-matrix.mjs');
const writeMatrixFixture = (dir, overrides = {}) => {
  mkdirSync(join(dir, '.trust', 't4'), { recursive: true });
  const rows = [];
  for (const harness of T4_HARNESSES) {
    for (const testCase of T4_CASES) {
      const evidence = `.trust/t4/${harness}-${testCase}.txt`;
      writeFileSync(join(dir, evidence), `${harness} ${testCase} PASS — deny observed, allow observed, receipt settled\n`);
      rows.push({
        harness, case: testCase,
        verdict: overrides[`${harness}/${testCase}`] ?? 'PASS',
        command: `probe ${harness} ${testCase}`,
        evidence,
      });
    }
  }
  writeT4Matrix(dir, buildT4Matrix({ root: dir, rows }), 'live-t4-matrix.json');
};

// ---- RV1. Installation readiness is a separate verdict from live-host proof ----
{
  const text = formatLayerReadiness(rowsForCompleteInstall, { adapterSelfTest: 'fixture probe' }).join('\n');
  check('RV1a a complete supported install can reach full installation readiness',
    /installation readiness:\s*full — every supported, consented layer is active/.test(text), text);
  check('RV1b live-host proof is separately unattested rather than a permanent installation blocker',
    /live host proof:\s*unattested/.test(text) && !/live-host-proof=open/.test(text), text);
  check('RV1c the report names the documented live-proof attestation path',
    /docs\/installation\.md#live-host-proof-attestation/.test(text), text);
  check('RV1d the overall verdict combines both dimensions without collapsing them',
    /Overall:\s*installation readiness full; live host proof unattested/.test(text), text);
}

// ---- RV2. Real installation defects still cap installation readiness ----
{
  const rows = rowsForCompleteInstall.map((row) => row.key === 'veto' ? { ...row, state: 'missing' } : row);
  const text = formatLayerReadiness(rows, { adapterSelfTest: 'fixture probe' }).join('\n');
  check('RV2a a missing mechanical layer makes installation readiness partial',
    /installation readiness:\s*partial — veto=missing/.test(text), text);
  check('RV2b the partial installation verdict still keeps live-host proof as its own dimension',
    /Overall:\s*installation readiness partial — veto=missing; live host proof unattested/.test(text), text);
}

// ---- RV3. The named attestation path is real documentation, not a dead end ----
{
  const docs = readFileSync(join(ROOT, 'docs', 'installation.md'), 'utf8');
  const section = /^## Live-host proof attestation\s*\n([\s\S]*?)\n---\s*\n/m.exec(docs)?.[1] || '';
  check('RV3a docs/installation.md carries the live-host-proof-attestation anchor',
    /^## Live-host proof attestation$/m.test(docs) || /^### Live-host proof attestation$/m.test(docs));
  check('RV3b the attestation section distinguishes operator attestation from independent proof',
    /operator attestation/i.test(section) && /not independent proof|not independent verification/i.test(section));
  check('RV3c the attestation section requires a two-sided deny-then-allow harness session before attestation',
    /deny/.test(section) && /allow/.test(section) && /real harness session/i.test(section));
}

// ---- RV4. Operator attestation is explicit, project-local, and honestly labeled ----
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-rv4-attest-'));
  mkdirSync(join(dir, '.trust'), { recursive: true });
  writeFileSync(join(dir, '.trust', 'live-proof.md'), '# two-sided proof\ndeny observed, green run recorded, allow observed\n');
  writeMatrixFixture(dir);
  const attest = spawnSync(process.execPath, [join(HERE, 'onboarding.mjs'), '--attest-live-host', '--harness', 'pi', '--evidence', '.trust/live-proof.md', '--matrix', 'live-t4-matrix.json'], {
    cwd: dir, input: '', encoding: 'utf8', timeout: 30000, env: isolatedEnv(dir),
  });
  const proofPath = join(dir, '.trust', 'live-host-proof.json');
  check('RV4a the documented attestation command exits 0 after a two-sided proof evidence file exists',
    attest.status === 0, `${attest.stdout ?? ''}${attest.stderr ?? ''}`);
  check('RV4b the command writes a machine-readable operator-attestation artifact',
    existsSync(proofPath) && JSON.parse(readFileSync(proofPath, 'utf8')).type === 'operator-attestation',
    existsSync(proofPath) ? readFileSync(proofPath, 'utf8') : 'missing');
  // Schema-2 shape (v1.1.4): attestations key per harness inside the artifact
  // after the measured single-harness overwrite defect — the binding intent
  // is unchanged, the fields live under attestations.<harness>.
  check('RV4c the artifact binds the attestation to the harness and project-relative evidence',
    existsSync(proofPath) && (() => { const p = JSON.parse(readFileSync(proofPath, 'utf8')); const e = p.attestations?.pi; return e?.harness === 'pi' && e?.evidence === '.trust/live-proof.md'; })(),
    existsSync(proofPath) ? readFileSync(proofPath, 'utf8') : 'missing');
  check('RV4d the proof reader labels it operator-attested, never independent verification',
    typeof readLiveHostProof === 'function' && readLiveHostProof(dir, { harness: 'pi', expectedVersion: JSON.parse(readFileSync(proofPath, 'utf8')).attestations?.pi?.routerVersion }).state === 'operator-attested');
  rmSync(dir, { recursive: true, force: true });
}
{
  // T10 honesty seam at the CLI: a matrix carrying one FAIL cell refuses the
  // whole attestation by name — the operator cannot attest around a red cell.
  const dir = mkdtempSync(join(tmpdir(), 'tna-rv4-nonpass-'));
  mkdirSync(join(dir, '.trust'), { recursive: true });
  writeFileSync(join(dir, '.trust', 'live-proof.md'), 'deny then allow\n');
  writeMatrixFixture(dir, { 'opencode/K4': 'FAIL' });
  const attest = spawnSync(process.execPath, [join(HERE, 'onboarding.mjs'), '--attest-live-host', '--harness', 'pi', '--evidence', '.trust/live-proof.md', '--matrix', 'live-t4-matrix.json'], {
    cwd: dir, input: '', encoding: 'utf8', timeout: 30000, env: isolatedEnv(dir),
  });
  const out = `${attest.stdout ?? ''}${attest.stderr ?? ''}`;
  check('RV4g a matrix with a FAIL cell refuses attestation and names the cell',
    attest.status !== 0 && /not PASS opencode\/K4/.test(out) && !existsSync(join(dir, '.trust', 'live-host-proof.json')), out.slice(0, 300));
  rmSync(dir, { recursive: true, force: true });
}
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-rv4-missing-'));
  const attest = spawnSync(process.execPath, [join(HERE, 'onboarding.mjs'), '--attest-live-host', '--harness', 'pi', '--evidence', '.trust/absent.md'], {
    cwd: dir, input: '', encoding: 'utf8', timeout: 30000, env: isolatedEnv(dir),
  });
  check('RV4e attestation without an evidence file fails instead of fabricating proof',
    attest.status !== 0 && !existsSync(join(dir, '.trust', 'live-host-proof.json'))
    && /evidence file not found|evidence file is empty/i.test(`${attest.stdout ?? ''}${attest.stderr ?? ''}`),
    `status=${attest.status} out=${attest.stdout ?? ''}${attest.stderr ?? ''}`);
  rmSync(dir, { recursive: true, force: true });
}
{
  const text = formatLayerReadiness(rowsForCompleteInstall, {
    adapterSelfTest: 'fixture probe',
    liveHostProof: { state: 'operator-attested', evidence: '.trust/live-proof.md', attestedAt: '2026-12-11T00:00:00.000Z' },
  }).join('\n');
  check('RV4f an operator-attested proof remains labeled as attestation in the verdict',
    /live host proof:\s*operator-attested/.test(text) && /operator attestation, not independent verification/.test(text),
    text);
}


// ---- RV6. Full readiness must never be vacuous ----
{
  const declinedRows = rowsForCompleteInstall.map((row) => ({ ...row, state: 'declined' }));
  const text = formatLayerReadiness(declinedRows, { adapterSelfTest: 'fixture probe' }).join('\n');
  check('RV6a an all-declined consent profile is named declined, never full by absence of defects',
    /installation readiness:\s*declined — no supported, consented layer is active/.test(text)
    && !/installation readiness:\s*full/.test(text), text);
}
{
  const unsupportedRows = rowsForCompleteInstall.map((row) => ({ ...row, state: 'unsupported' }));
  const text = formatLayerReadiness(unsupportedRows, { adapterSelfTest: 'fixture probe' }).join('\n');
  check('RV6b an all-unsupported harness surface is named unsupported, never full by construction',
    /installation readiness:\s*unsupported — this harness has no supported mechanical enforcement surface/.test(text)
    && !/installation readiness:\s*full/.test(text), text);
}
{
  const mixedRows = rowsForCompleteInstall.map((row) => row.key === 'veto' ? { ...row, state: 'declined' } : row);
  const text = formatLayerReadiness(mixedRows, { adapterSelfTest: 'fixture probe' }).join('\n');
  check('RV6c active consented layers still allow full installation readiness when other choices are explicit',
    /installation readiness:\s*full/.test(text), text);
}
{
  const rows = rowsForCompleteInstall.map((row) => row.key === 'outputTrim' ? { ...row, state: 'missing' } : row);
  const text = formatLayerReadiness(rows, { adapterSelfTest: 'fixture probe' }).join('\n');
  check('RV6d a kill-switch-disabled output-trim makes installation readiness partial, never a silent pass',
    /installation readiness:\s*partial — output-trim=missing/.test(text), text);
}


// ---- RV8. Proof/readiness output is a terminal boundary, not a raw artifact echo ----
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-rv8-control-evidence-'));
  mkdirSync(join(dir, '.trust'), { recursive: true });
  const evilName = '.trust/evil\u001bproof.md';
  try { writeFileSync(join(dir, evilName), 'deny then allow\n'); } catch { /* Windows forbids control chars in filenames; the refusal runs first */ }
  const attest = spawnSync(process.execPath, [join(HERE, 'onboarding.mjs'), '--attest-live-host', '--harness', 'pi', '--evidence', evilName], {
    cwd: dir, input: '', encoding: 'utf8', timeout: 30000, env: isolatedEnv(dir),
  });
  check('RV8a attestation rejects control characters in the evidence path instead of writing a terminal payload',
    attest.status !== 0 && /control/i.test(`${attest.stdout ?? ''}${attest.stderr ?? ''}`) && !existsSync(join(dir, '.trust', 'live-host-proof.json')),
    `status=${attest.status} out=${attest.stdout ?? ''}${attest.stderr ?? ''}`);
  rmSync(dir, { recursive: true, force: true });
}
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-rv8-forged-proof-'));
  mkdirSync(join(dir, '.trust'), { recursive: true });
  writeFileSync(join(dir, '.trust', 'proof.md'), 'deny then allow\n');
  try { writeFileSync(join(dir, '.trust', 'proof\u001b.md'), 'deny then allow\n'); } catch { /* Windows forbids control chars in filenames; the artifact check still runs */ }
  writeFileSync(join(dir, '.trust', 'live-host-proof.json'), JSON.stringify({
    schema: 1,
    type: 'operator-attestation',
    harness: 'pi',
    routerVersion: '1.1.0',
    attestedAt: '2026-12-11T00:00:00.000Z',
    evidence: '.trust/proof\u001b.md',
    statement: 'forged control-path fixture',
  }) + '\n');
  const proof = typeof readLiveHostProof === 'function' ? readLiveHostProof(dir, { harness: 'pi', expectedVersion: '1.1.0' }) : null;
  check('RV8b a forged artifact carrying control characters is not accepted as an attestation',
    proof?.state === 'unattested', JSON.stringify(proof));
  rmSync(dir, { recursive: true, force: true });
}
{
  const rows = rowsForCompleteInstall.map((row) => row.key === 'veto' ? { ...row, state: 'missing', reason: 'missing \u001b[31mred\u001b[0m payload' } : row);
  const text = formatLayerReadiness(rows, { adapterSelfTest: 'fixture probe' }).join('\n');
  check('RV8c readiness reasons cannot carry ANSI control bytes into terminal output',
    !text.includes('\u001b'), JSON.stringify(text));
}


// ---- RV9. Refresh reports the same separated readiness verdicts ----
{
  const fx = baseFixture('tna-rv9-refresh-', (dir) => mkdirSync(join(dir, '.pi'), { recursive: true }));
  const install = runOnboarding(fx);
  check('RV9a fixture install for refresh reporting exits 0', install.status === 0, `${install.stdout ?? ''}${install.stderr ?? ''}`.slice(-300));
  const refresh = spawnSync(process.execPath, [join(HERE, 'onboarding.mjs'), '--refresh'], {
    cwd: fx.dir, input: '', encoding: 'utf8', timeout: 120000,
    env: { ...process.env, HOME: fx.home, USERPROFILE: fx.home, APPDATA: fx.home, CLAUDE_PLUGIN_ROOT: '' },
  });
  const out = `${refresh.stdout ?? ''}${refresh.stderr ?? ''}`;
  check('RV9b refresh receipt reports full installation readiness',
    refresh.status === 0 && /installation readiness:\s*full/.test(out), out.slice(-700));
  check('RV9c refresh receipt keeps live-host proof separate and names the attestation path when unattested',
    /live host proof:\s*unattested/.test(out) && /docs\/installation\.md#live-host-proof-attestation/.test(out), out.slice(-700));
  rmSync(fx.dir, { recursive: true, force: true });
}


// ---- RV10. Attestation must bind a real version identity or fail loudly ----
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-rv10-versionless-'));
  const payloadScripts = join(dir, 'payload', 'scripts');
  mkdirSync(payloadScripts, { recursive: true });
  for (const file of moduleClosureNames(join(HERE, 'onboarding.mjs')).names) {
    writeFileSync(join(payloadScripts, file), readFileSync(join(HERE, file), 'utf8'));
  }
  mkdirSync(join(dir, '.trust'), { recursive: true });
  writeFileSync(join(dir, '.trust', 'live-proof.md'), 'deny then allow\n');
  writeMatrixFixture(dir);
  const attest = spawnSync(process.execPath, [join(payloadScripts, 'onboarding.mjs'), '--attest-live-host', '--harness', 'pi', '--evidence', '.trust/live-proof.md', '--matrix', 'live-t4-matrix.json'], {
    cwd: dir, input: '', encoding: 'utf8', timeout: 30000, env: isolatedEnv(dir),
  });
  check('RV10a a versionless inspector refuses to write an unbound live-proof artifact',
    attest.status !== 0 && !existsSync(join(dir, '.trust', 'live-host-proof.json')),
    `status=${attest.status} out=${attest.stdout ?? ''}${attest.stderr ?? ''}`);
  check('RV10b the refusal names the missing non-empty version identity',
    /version/i.test(`${attest.stdout ?? ''}${attest.stderr ?? ''}`) && /empty|unknown|missing|non-empty/.test(`${attest.stdout ?? ''}${attest.stderr ?? ''}`),
    `${attest.stdout ?? ''}${attest.stderr ?? ''}`);
  rmSync(dir, { recursive: true, force: true });
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
