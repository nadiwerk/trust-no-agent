#!/usr/bin/env node
/**
 * Fail-first test for scripts/t4-matrix.mjs — T10 hash-bound matrix.
 * Run: node scripts/t4-matrix.test.mjs
 */
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { buildT4Matrix, writeT4Matrix, verifyT4Matrix, t4Plan, probeExceptionCapability, T4_K10_MEASURED, T4_CASES, T4_HARNESSES, T4_SMOKE_CASES, T4_DOCUMENTED_EXCEPTIONS } from './t4-matrix.mjs';
import { readLiveHostProof, writeLiveHostProof } from './live-host-proof.mjs';

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

const root = mkdtempSync(join(tmpdir(), 'tna-t4-matrix-'));
mkdirSync(join(root, '.trust'), { recursive: true });
writeFileSync(join(root, '.trust', 'evidence.txt'), 'ALL PASS\n');

const EXPECTED_HARNESSES = ['claude', 'droid', 'dsh', 'opencode', 'omp', 'pi', 'codex', 'antigravity'];
const EXPECTED_FULL_CASES = ['K1', 'K2', 'K3', 'K4', 'K5', 'K6', 'K7', 'K8', 'K9', 'K10', 'K11', 'K12', 'K13'];
const EXPECTED_SMOKE_CASES = ['K1', 'K4', 'K6', 'K7'];

const rows = T4_HARNESSES.flatMap((harness) => T4_CASES.map((testCase) => ({
  harness,
  case: testCase,
  verdict: 'PASS',
  command: `node scripts/proof.mjs --harness ${harness} --case ${testCase}`,
  evidence: '.trust/evidence.txt',
})));

const matrix = buildT4Matrix({ root, rows });
const clean = verifyT4Matrix({ root, matrix });
check('M1 an all-PASS matrix with matching evidence is accepted', clean.ok === true, JSON.stringify(clean).slice(0, 400));

const failed = buildT4Matrix({
  root,
  rows: rows.map((r) => r.harness === 'claude' && r.case === 'K5' ? { ...r, verdict: 'FAIL' } : r),
});
const failedVerdict = verifyT4Matrix({ root, matrix: failed });
check('M2 a FAIL cell is refused by name', failedVerdict.ok === false && failedVerdict.nonPass.includes('claude/K5'), JSON.stringify(failedVerdict).slice(0, 300));

const inconclusive = buildT4Matrix({
  root,
  rows: rows.map((r) => r.harness === 'codex' && r.case === 'K6' ? { ...r, verdict: 'INCONCLUSIVE' } : r),
});
check('M3 an INCONCLUSIVE cell is refused', verifyT4Matrix({ root, matrix: inconclusive }).nonPass.includes('codex/K6'));

const missing = buildT4Matrix({ root, rows: rows.filter((r) => !(r.harness === 'dsh' && r.case === 'K2')) });
check('M4 a missing required cell is refused', verifyT4Matrix({ root, matrix: missing }).missing.includes('dsh/K2'));

writeFileSync(join(root, '.trust', 'evidence.txt'), 'TAMPERED\n');
const tampered = verifyT4Matrix({ root, matrix });
check('M5 changed evidence is refused by hash', tampered.ok === false && tampered.errors.some((e) => /evidence hash mismatch/.test(e)), JSON.stringify(tampered).slice(0, 300));
writeFileSync(join(root, '.trust', 'evidence.txt'), 'ALL PASS\n');

// Owner decision (2026-12-24): no N/A, no DEFERRED — every cell must be PASS.
// A gap verdict is refused at build time, so the matrix cannot carry one and
// no attestation can be made over an unproven capability.
let naRefusal = '';
try {
  buildT4Matrix({ root, rows: rows.map((r) => r.harness === 'antigravity' && r.case === 'K4' ? { ...r, verdict: 'N/A' } : r) });
} catch (error) { naRefusal = String(error?.message || error); }
check('M6 an N/A cell is refused at build time and the message names the all-PASS target',
  /N\/A/.test(naRefusal) && /antigravity\/K4/.test(naRefusal) && /all-PASS/i.test(naRefusal), naRefusal);

let deferredRefusal = '';
try {
  buildT4Matrix({ root, rows: rows.map((r) => r.harness === 'codex' && r.case === 'K6' ? { ...r, verdict: 'DEFERRED' } : r) });
} catch (error) { deferredRefusal = String(error?.message || error); }
check('M7 a DEFERRED cell is refused at build time', /DEFERRED/.test(deferredRefusal) && /codex\/K6/.test(deferredRefusal), deferredRefusal);

// A hand-edited matrix is the other way a gap could sneak in: verify() must
// refuse the verdict itself, not only a digest mismatch.
const handEdited = JSON.parse(JSON.stringify(matrix));
handEdited.rows = handEdited.rows.map((r) => r.harness === 'codex' && r.case === 'K6' ? { ...r, verdict: 'DEFERRED' } : r);
const handEditedVerdict = verifyT4Matrix({ root, matrix: handEdited });
check('M7b a hand-edited gap verdict is refused', handEditedVerdict.ok === false && handEditedVerdict.errors.some((e) => /codex\/K6 is DEFERRED/.test(e)), JSON.stringify(handEditedVerdict).slice(0, 300));

// Owner decision (2026-12-25): Codex K10 is a documented capability exception,
// recorded as UNSUPPORTED with its own evidence. Every other cell stays PASS-only.
const exceptionRows = rows.map((r) => r.harness === 'codex' && r.case === 'K10' ? { ...r, verdict: 'UNSUPPORTED' } : r);
let exceptionMatrix = null;
let exceptionError = '';
try { exceptionMatrix = buildT4Matrix({ root, rows: exceptionRows }); } catch (error) { exceptionError = String(error?.message || error); }
const exceptionVerdict = exceptionMatrix ? verifyT4Matrix({ root, matrix: exceptionMatrix }) : { ok: false, errors: [exceptionError], nonPass: [] };
check('M13 codex/K10 is accepted as a documented UNSUPPORTED exception',
  exceptionMatrix !== null && exceptionVerdict.ok === true && !exceptionVerdict.nonPass.includes('codex/K10'),
  JSON.stringify(exceptionVerdict).slice(0, 300));

let unsupportedRefusal = '';
try {
  buildT4Matrix({ root, rows: rows.map((r) => r.harness === 'antigravity' && r.case === 'K4' ? { ...r, verdict: 'UNSUPPORTED' } : r) });
} catch (error) { unsupportedRefusal = String(error?.message || error); }
check('M14 an UNSUPPORTED cell outside the documented exception list is refused',
  /UNSUPPORTED/.test(unsupportedRefusal) && /antigravity\/K4/.test(unsupportedRefusal) && /documented exception/i.test(unsupportedRefusal), unsupportedRefusal);

const handEditedUnsupported = JSON.parse(JSON.stringify(exceptionMatrix ?? matrix));
handEditedUnsupported.rows = handEditedUnsupported.rows.map((r) => r.harness === 'claude' && r.case === 'K5' ? { ...r, verdict: 'UNSUPPORTED' } : r);
const handEditedUnsupportedVerdict = verifyT4Matrix({ root, matrix: handEditedUnsupported });
check('M14b a hand-edited UNSUPPORTED verdict outside the list is refused',
  handEditedUnsupportedVerdict.ok === false && handEditedUnsupportedVerdict.errors.some((e) => /claude\/K5 is UNSUPPORTED/.test(e)), JSON.stringify(handEditedUnsupportedVerdict).slice(0, 300));

// Owner decision (2026-12-25): OpenCode K10 is the second documented
// capability exception — stable opencode 1.19.6 has no blocking Stop/steer
// seam, so done-gate is flag-only there too.
const bothExceptionRows = rows.map((r) => (r.harness === 'codex' || r.harness === 'opencode') && r.case === 'K10'
  ? { ...r, verdict: 'UNSUPPORTED' } : r);
let bothMatrix = null;
let bothError = '';
try { bothMatrix = buildT4Matrix({ root, rows: bothExceptionRows }); } catch (error) { bothError = String(error?.message || error); }
const bothVerdict = bothMatrix ? verifyT4Matrix({ root, matrix: bothMatrix }) : { ok: false, errors: [bothError], nonPass: [] };
check('M16 opencode/K10 is accepted as a documented UNSUPPORTED exception',
  bothMatrix !== null && bothVerdict.ok === true
    && !bothVerdict.nonPass.includes('opencode/K10') && !bothVerdict.nonPass.includes('codex/K10'),
  JSON.stringify(bothVerdict).slice(0, 300));

const installation = readFileSync(new URL('../docs/installation.md', import.meta.url), 'utf8');
check('M15 docs/installation.md names the codex/K10 documented exception',
  /codex\/K10/.test(installation) && /documented exception/i.test(installation));
check('M17 docs name both documented exceptions (codex/K10 and opencode/K10)',
  /opencode\/K10/.test(installation)
    && /codex\/K10/.test(readFileSync(new URL('../docs/compatibility.md', import.meta.url), 'utf8'))
    && /opencode\/K10/.test(readFileSync(new URL('../docs/compatibility.md', import.meta.url), 'utf8')));

const digestBroken = JSON.parse(JSON.stringify(matrix));
digestBroken.digest = '0'.repeat(64);
check('M8 a rewritten digest is refused', verifyT4Matrix({ root, matrix: digestBroken }).errors.some((e) => /digest/.test(e)));

const comment = join(root, 'comment-matrix.json');
writeFileSync(comment, '<!-- TNA-T4-MATRIX all PASS -->\n');
let commentRejected = false;
try { JSON.parse(readFileSync(comment, 'utf8')); } catch { commentRejected = true; }
check('M9 a self-authored HTML comment is not a matrix', commentRejected);

const home = join(root, 'home');
mkdirSync(home, { recursive: true });
const attest = spawnSync(process.execPath, [
  join(process.cwd(), 'scripts', 'onboarding.mjs'),
  '--attest-live-host', '--harness', 'claude', '--evidence', '.trust/evidence.txt',
], {
  cwd: root, encoding: 'utf8',
  env: { ...process.env, HOME: home, USERPROFILE: home, APPDATA: home, CLAUDE_PLUGIN_ROOT: '' },
});
check('M10 --attest-live-host refuses when no T4 matrix exists',
  attest.status === 1 && /T4 matrix/.test(`${attest.stdout}${attest.stderr}`), `${attest.status} ${attest.stderr}`);

writeT4Matrix(root, matrix, 'live-t4-matrix.json');
writeLiveHostProof(root, {
  harness: 'claude',
  evidence: '.trust/evidence.txt',
  routerVersion: '1.2.0',
  matrix: { path: 'live-t4-matrix.json', digest: matrix.digest },
});
const attested = readLiveHostProof(root, { harness: 'claude', expectedVersion: '1.2.0' });
check('M11 an attestation bound to the matrix digest reads operator-attested',
  attested.state === 'operator-attested', JSON.stringify(attested).slice(0, 300));
const changed = JSON.parse(readFileSync(join(root, 'live-t4-matrix.json'), 'utf8'));
changed.digest = 'f'.repeat(64);
writeFileSync(join(root, 'live-t4-matrix.json'), JSON.stringify(changed, null, 2) + '\n');
const stale = readLiveHostProof(root, { harness: 'claude', expectedVersion: '1.2.0' });
check('M12 a changed matrix digest invalidates the attestation',
  stale.state === 'unattested' && /digest/.test(String(stale.reason || '')), JSON.stringify(stale).slice(0, 300));

// The case ids must carry written meanings: an id with no definition is a cell
// nobody can prove, and a row nobody can audit against a contract.
const doc = readFileSync(new URL('../docs/installation.md', import.meta.url), 'utf8');
for (const testCase of T4_CASES) {
  check(`${testCase} has a written definition in docs/installation.md`,
    new RegExp(`^- \\*\\*${testCase}\\b`, 'm').test(doc), 'no definition line');
}

// T4 kit contract: a daily smoke subset is official and distinct from the full
// 104-cell release/attestation matrix. Full stays 8 harnesses x 13 cases with
// the two documented exceptions carried in the plan.
const fullPlan = t4Plan('full');
const smokePlan = t4Plan('smoke');
check('M18 full T4 plan counts 104 cells for 8 harnesses x 13 cases',
  fullPlan.cells.length === 104 && fullPlan.harnesses === T4_HARNESSES.length && fullPlan.cases === T4_CASES.length,
  JSON.stringify({ cells: fullPlan.cells.length, harnesses: fullPlan.harnesses, cases: fullPlan.cases }));
check('M19 the smoke subset is official, smaller than full, and a subset of the full cells',
  T4_SMOKE_CASES.length > 0 && T4_SMOKE_CASES.length < T4_CASES.length
    && T4_SMOKE_CASES.every((c) => T4_CASES.includes(c))
    && smokePlan.cells.length === T4_HARNESSES.length * T4_SMOKE_CASES.length
    && smokePlan.cells.length < fullPlan.cells.length,
  JSON.stringify({ smoke: T4_SMOKE_CASES, cells: smokePlan.cells.length }));
check('M20 the full plan carries the documented K10 exceptions and no others',
  Object.keys(T4_DOCUMENTED_EXCEPTIONS).sort().join(',') === 'codex/K10,opencode/K10'
    && fullPlan.exceptions.includes('codex/K10') && fullPlan.exceptions.includes('opencode/K10'),
  JSON.stringify(fullPlan.exceptions));
const smokeRows = rows.filter((r) => T4_SMOKE_CASES.includes(r.case));
const smokeMatrix = buildT4Matrix({ root, rows: smokeRows });
check('M21 verify honors the smoke mode and rejects an incomplete full matrix',
  verifyT4Matrix({ root, matrix: smokeMatrix, mode: 'smoke' }).ok === true
    && verifyT4Matrix({ root, matrix: smokeMatrix, mode: 'full' }).missing.length > 0,
  JSON.stringify(verifyT4Matrix({ root, matrix: smokeMatrix, mode: 'smoke' })).slice(0, 200));
const planFull = spawnSync(process.execPath, [new URL('./t4-matrix.mjs', import.meta.url).pathname, '--plan', 'full'], { cwd: root, encoding: 'utf8' });
check('M22 the CLI exposes the full plan with its cell count and exceptions',
  planFull.status === 0 && /104 cells/.test(planFull.stdout) && /codex\/K10/.test(planFull.stdout), planFull.stdout + planFull.stderr);
const planSmoke = spawnSync(process.execPath, [new URL('./t4-matrix.mjs', import.meta.url).pathname, '--plan', 'smoke'], { cwd: root, encoding: 'utf8' });
check('M23 the CLI exposes the smoke plan and an invalid mode fails',
  planSmoke.status === 0 && /smoke/i.test(planSmoke.stdout)
    && spawnSync(process.execPath, [new URL('./t4-matrix.mjs', import.meta.url).pathname, '--plan', 'bogus'], { cwd: root, encoding: 'utf8' }).status !== 0,
  planSmoke.stdout);
const officialSource = readFileSync(new URL('./t4-matrix.mjs', import.meta.url), 'utf8');
check('M24 the official T4 tooling has no private runner import or hardcoded home path',
  !/\.trust\/live-t4/.test(officialSource) && !/\/home\/ubuntu/.test(officialSource) && !/run_harness\.py/.test(officialSource));
check('M25 docs name the official smoke subset and full release/attestation matrix',
  /smoke/i.test(doc) && /32/.test(doc) && /104/.test(doc) && /K1, K4, K6, K7|K1,K4,K6,K7/.test(doc));
const templateFull = spawnSync(process.execPath, [new URL('./t4-matrix.mjs', import.meta.url).pathname, '--template', 'full'], { cwd: root, encoding: 'utf8' });
let templateRows = [];
try { templateRows = JSON.parse(templateFull.stdout); } catch {}
const fullTemplateKeys = templateRows.map((r) => `${r.harness}/${r.case}`);
const expectedFullKeys = EXPECTED_HARNESSES.flatMap((h) => EXPECTED_FULL_CASES.map((c) => `${h}/${c}`));
check('M26 --template full emits the 104-cell collector skeleton with blank values',
  templateFull.status === 0 && Array.isArray(templateRows) && templateRows.length === 104
    && new Set(fullTemplateKeys).size === 104
    && expectedFullKeys.every((k) => fullTemplateKeys.includes(k))
    && templateRows.every((r) => r.verdict === '' && r.command === '' && r.evidence === '')
    && templateRows.some((r) => r.harness === 'codex' && r.case === 'K10'),
  `${templateFull.status} ${templateFull.stdout.slice(0, 120)} ${templateFull.stderr.slice(0, 120)}`);
const templateSmoke = spawnSync(process.execPath, [new URL('./t4-matrix.mjs', import.meta.url).pathname, '--template', 'smoke'], { cwd: root, encoding: 'utf8' });
let smokeTemplateRows = [];
try { smokeTemplateRows = JSON.parse(templateSmoke.stdout); } catch {}
const smokeTemplateKeys = smokeTemplateRows.map((r) => `${r.harness}/${r.case}`);
const expectedSmokeKeys = EXPECTED_HARNESSES.flatMap((h) => EXPECTED_SMOKE_CASES.map((c) => `${h}/${c}`));
check('M27 --template smoke emits only the 32 official smoke cells and invalid modes fail',
  templateSmoke.status === 0 && smokeTemplateRows.length === 32
    && new Set(smokeTemplateKeys).size === 32
    && expectedSmokeKeys.every((k) => smokeTemplateKeys.includes(k))
    && smokeTemplateKeys.every((k) => expectedSmokeKeys.includes(k))
    && spawnSync(process.execPath, [new URL('./t4-matrix.mjs', import.meta.url).pathname, '--template', 'bogus'], { cwd: root, encoding: 'utf8' }).status !== 0,
  `${templateSmoke.status} ${templateSmoke.stdout.slice(0, 80)}`);
const escapedName = `t4-escape-${process.pid}-${Date.now()}.json`;
const escapedRel = `../${escapedName}`;
const escapedPath = join(root, '..', escapedName);
const escapedTemplate = spawnSync(process.execPath, [new URL('./t4-matrix.mjs', import.meta.url).pathname, '--template', 'smoke', '--out', escapedRel], { cwd: root, encoding: 'utf8' });
check('M28 --template --out refuses a path outside the project',
  escapedTemplate.status !== 0 && /inside the project/.test(`${escapedTemplate.stdout}${escapedTemplate.stderr}`) && !existsSync(escapedPath),
  `${escapedTemplate.status} ${escapedTemplate.stdout}${escapedTemplate.stderr}`.trim());
rmSync(escapedPath, { force: true });
let writeEscape = '';
try { writeT4Matrix(root, matrix, escapedRel); } catch (error) { writeEscape = String(error?.message || error); }
check('M28b writeT4Matrix refuses a path outside the project',
  /inside the project/.test(writeEscape) && !existsSync(escapedPath), writeEscape || 'write succeeded');
rmSync(escapedPath, { force: true });

check('M29 documented K10 exceptions pin the measured harness version and the missing seam',
  [T4_K10_MEASURED.codex, T4_K10_MEASURED.opencode].every((e) => typeof e.version === 'string' && e.version.length > 0 && typeof e.seam === 'string' && e.seam.length > 0)
    && T4_K10_MEASURED.codex.version.includes('0.180.0')
    && T4_K10_MEASURED.opencode.version === '1.19.6'
    && Object.keys(T4_DOCUMENTED_EXCEPTIONS).sort().join(',') === 'codex/K10,opencode/K10',
  JSON.stringify(T4_K10_MEASURED));
const capOk = probeExceptionCapability('codex', { version: 'codex-cli 0.180.0' });
check('M29b a matching measured version confirms the documented exception',
  capOk.state === 'documented-unsupported' && capOk.key === 'codex/K10' && capOk.missingEvent === 'Stop', JSON.stringify(capOk));
const capChanged = probeExceptionCapability('opencode', { version: '1.20.0' });
check('M29c a changed harness version marks the exception needs-reprobe, never silently unsupported',
  capChanged.state === 'needs-reprobe' && capChanged.expected === '1.19.6' && capChanged.observed === '1.20.0', JSON.stringify(capChanged));
const capMissing = probeExceptionCapability('codex', { version: '' });
check('M29d an unavailable version is unproven, not a capability verdict',
  capMissing.state === 'unproven' && /version/i.test(capMissing.reason), JSON.stringify(capMissing));
const capOther = probeExceptionCapability('claude', { version: '2.1.316' });
check('M29e a harness with no documented exception is not-exception', capOther.state === 'not-exception', JSON.stringify(capOther));
const releaseDoc = readFileSync(new URL('../docs/maintainer-release.md', import.meta.url), 'utf8');
check('M30 maintainer release docs carry an independent smoke/full verification recipe',
  /independent verification/i.test(releaseDoc)
    && /--template smoke/.test(releaseDoc) && /--mode smoke/.test(releaseDoc)
    && /--probe-capability/.test(releaseDoc) && /K1, K4, K6, K7/.test(releaseDoc),
  'missing independent recipe or smoke commands');

rmSync(root, { recursive: true, force: true });
process.exit(failures ? 1 : 0);
