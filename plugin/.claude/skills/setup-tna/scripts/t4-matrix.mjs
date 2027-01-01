#!/usr/bin/env node
/**
 * T4 matrix — the machine-readable proof table behind `--attest-live-host`.
 *
 * Binds each cell to a command and SHA-256 of its saved output; refuses FAIL,
 * INCONCLUSIVE, missing, hash-mismatched, or gap verdicts (N/A/DEFERRED).
 * Owner decision (2026-12-25): UNSUPPORTED is accepted only for the cells in
 * T4_DOCUMENTED_EXCEPTIONS; every other cell keeps attestation closed until
 * the capability exists. CLI: --plan [smoke|full] | --template [smoke|full]
 * [--out rows.json] | --rows rows.json [--out matrix.json] | --check
 * matrix.json [--mode smoke|full] | --probe-capability <codex|opencode|all>.
 */
import { createHash } from 'node:crypto'; import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const T4_HARNESSES = ['claude', 'droid', 'dsh', 'opencode', 'omp', 'pi', 'codex', 'antigravity'];
export const T4_CASES = ['K1', 'K2', 'K3', 'K4', 'K5', 'K6', 'K7', 'K8', 'K9', 'K10', 'K11', 'K12', 'K13'];
export const T4_SMOKE_CASES = ['K1', 'K4', 'K6', 'K7'];
const T4_PLAN_MODES = new Set(['smoke', 'full']);
// Owner decision (2026-12-24): no N/A and no DEFERRED. Owner decision
// (2026-12-25): a capability the harness structurally cannot expose is
// recorded as UNSUPPORTED, but only for the cells named in the exception
// table below — a gap verdict anywhere else stays a refusal, never a receipt.
export const T4_VERDICTS = new Set(['PASS', 'FAIL', 'INCONCLUSIVE', 'UNSUPPORTED']);
const GAP_VERDICTS = new Set(['N/A', 'DEFERRED']);
export const T4_DOCUMENTED_EXCEPTIONS = {
  'codex/K10': { capability: 'done-gate', reference: 'docs/compatibility.md', reason: 'codex 0.180.0 exposes no turn-end hook seam (its hook event enum has no Stop and no decision-capable stop wire), so done-gate cannot be enforced or tested live on that build' },
  'opencode/K10': { capability: 'done-gate', reference: 'docs/compatibility.md', reason: 'stable opencode 1.19.6 plugin API exposes no blocking Stop or steer-prompt seam (session.idle only logs a flag), so done-gate cannot hold a completion claim live on that build' },
};

/** Version-check a documented K10 exception; a changed binary needs a fresh probe, never a silent pass. */
export const T4_K10_MEASURED = { codex: { version: 'codex-cli 0.180.0', seam: 'Stop' }, opencode: { version: '1.19.6', seam: 'blocking Stop/steer hook' } };
export function probeExceptionCapability(harness, { version = '' } = {}) {
  const key = `${String(harness || '').trim().toLowerCase()}/K10`, m = T4_K10_MEASURED[key.split('/')[0]], v = String(version || '').trim();
  if (!T4_DOCUMENTED_EXCEPTIONS[key]) return { key, state: 'not-exception' };
  if (!v) return { key, state: 'unproven', expected: m.version, missingEvent: m.seam, reason: 'harness binary version unavailable' };
  return { key, state: v.includes(m.version) ? 'documented-unsupported' : 'needs-reprobe', expected: m.version, observed: v, missingEvent: m.seam };
}

/** Collector convenience: blank rows for every planned cell, ready to fill. */
export function t4Template(mode = 'full') {
  return t4Plan(mode).cells.map((cell) => {
    const [harness, testCase] = cell.split('/');
    return { harness, case: testCase, verdict: '', command: '', evidence: '' };
  });
}

/** Official cell plan: smoke for daily changes, full 104 cells for release/attestation. */
export function t4Plan(mode = 'full') {
  if (!T4_PLAN_MODES.has(mode)) throw new Error(`unknown T4 plan mode: ${mode}`);
  const cases = mode === 'smoke' ? T4_SMOKE_CASES : T4_CASES;
  const cells = T4_HARNESSES.flatMap((harness) => cases.map((testCase) => `${harness}/${testCase}`));
  const exceptions = Object.keys(T4_DOCUMENTED_EXCEPTIONS)
    .filter((key) => cells.includes(key));
  return { mode, harnesses: T4_HARNESSES.length, cases: cases.length, cells, exceptions };
}

const sha256 = (value) => createHash('sha256').update(String(value)).digest('hex');

function projectRelative(root, file, label) {
  const input = String(file || '').trim();
  if (!input) throw new Error(`${label} path is required`);
  const absolute = isAbsolute(input) ? resolve(input) : resolve(root, input);
  const rel = relative(root, absolute).replace(/\\/g, '/');
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new Error(`${label} must stay inside the project: ${input}`);
  if (!existsSync(absolute) || !statSync(absolute).isFile()) throw new Error(`${label} file not found: ${rel}`);
  return { rel, absolute };
}

function projectTarget(root, file, label) {
  const input = String(file || '').trim();
  if (!input) throw new Error(`${label} path is required`);
  const target = resolve(root, input);
  const rel = relative(root, target).replace(/\\/g, '/');
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new Error(`${label} must stay inside the project: ${input}`);
  return { rel, target };
}

function stableDigest(rows) {
  const canonical = rows.map((row) => ({ harness: row.harness, case: row.case, verdict: row.verdict, command: row.command, evidence: row.evidence, outputSha256: row.outputSha256 }))
    .sort((a, b) => `${a.harness}/${a.case}`.localeCompare(`${b.harness}/${b.case}`));
  return sha256(JSON.stringify(canonical));
}

/**
 * Build a matrix from claimed rows. Each row must cite a saved output file;
 * the hash is computed here, never trusted from the caller.
 */
export function buildT4Matrix({ root = process.cwd(), rows = [], now = new Date() } = {}) {
  if (!Array.isArray(rows) || !rows.length) throw new Error('rows must be a non-empty array');
  const built = rows.map((row) => {
    const harness = String(row?.harness || '').trim().toLowerCase();
    const testCase = String(row?.case || '').trim().toUpperCase();
    const verdict = String(row?.verdict || '').trim().toUpperCase();
    if (!T4_HARNESSES.includes(harness)) throw new Error(`unknown harness: ${harness}`);
    if (!T4_CASES.includes(testCase)) throw new Error(`unknown case: ${testCase}`);
    if (GAP_VERDICTS.has(verdict)) {
      throw new Error(`${harness}/${testCase} cannot be ${verdict}: the T4 target is all-PASS on every harness, and a gap verdict is not a pass`);
    }
    if (verdict === 'UNSUPPORTED' && !T4_DOCUMENTED_EXCEPTIONS[`${harness}/${testCase}`]) {
      throw new Error(`${harness}/${testCase} cannot be UNSUPPORTED: no documented exception covers this cell — every cell outside the documented exception list must be PASS`);
    }
    if (!T4_VERDICTS.has(verdict)) throw new Error(`unknown verdict: ${verdict}`);
    const command = String(row?.command || '').trim();
    if (!command) throw new Error(`${harness}/${testCase} has no command`);
    const evidence = projectRelative(root, row?.evidence, `${harness}/${testCase} evidence`);
    const output = readFileSync(evidence.absolute, 'utf8');
    return {
      harness,
      case: testCase,
      verdict,
      command,
      evidence: evidence.rel,
      commandSha256: sha256(command),
      outputSha256: sha256(output),
    };
  });
  const matrix = { schema: 1, generatedAt: now.toISOString(), digest: stableDigest(built), rows: built };
  return matrix;
}

export function writeT4Matrix(root, matrix, out = 'live-t4-matrix.json') {
  const { target } = projectTarget(root, out, 'T4 matrix');
  writeFileSync(target, JSON.stringify(matrix, null, 2) + '\n');
  return target;
}

export function readT4Matrix(root, path = 'live-t4-matrix.json') {
  const { target } = projectTarget(root, path, 'T4 matrix');
  if (!existsSync(target)) throw new Error(`T4 matrix not found: ${path}`);
  let matrix;
  try { matrix = JSON.parse(readFileSync(target, 'utf8')); }
  catch { throw new Error(`T4 matrix is not valid JSON: ${path}`); }
  return matrix;
}

/**
 * @returns {{ok:boolean, errors:string[], missing:string[], nonPass:string[]}}
 */
export function verifyT4Matrix({ root = process.cwd(), matrix, requireAll = true, mode = 'full' } = {}) {
  if (!T4_PLAN_MODES.has(mode)) throw new Error(`unknown T4 plan mode: ${mode}`);
  const errors = [];
  const missing = [];
  const nonPass = [];
  if (!matrix || matrix.schema !== 1 || !Array.isArray(matrix.rows)) {
    return { ok: false, errors: ['T4 matrix must be schema 1 with a rows array'], missing, nonPass };
  }
  const byKey = new Map();
  for (const row of matrix.rows) {
    const key = `${String(row?.harness || '').toLowerCase()}/${String(row?.case || '').toUpperCase()}`;
    if (byKey.has(key)) errors.push(`duplicate matrix row: ${key}`);
    byKey.set(key, row);
  }
  const harnesses = requireAll ? T4_HARNESSES : [...new Set(matrix.rows.map((r) => String(r?.harness || '').toLowerCase()))];
  const requiredCases = mode === 'smoke' ? T4_SMOKE_CASES : T4_CASES;
  const cases = requireAll ? requiredCases : [...new Set(matrix.rows.map((r) => String(r?.case || '').toUpperCase()))];
  for (const harness of harnesses) {
    for (const testCase of cases) {
      const row = byKey.get(`${harness}/${testCase}`);
      if (!row) { missing.push(`${harness}/${testCase}`); continue; }
      const verdict = String(row.verdict || '').toUpperCase();
      if (GAP_VERDICTS.has(verdict)) {
        errors.push(`${harness}/${testCase} is ${verdict} — a gap cell is not a pass, and the T4 target is all-PASS`);
        continue;
      }
      if (verdict === 'UNSUPPORTED') {
        if (!T4_DOCUMENTED_EXCEPTIONS[`${harness}/${testCase}`]) {
          errors.push(`${harness}/${testCase} is UNSUPPORTED — no documented exception covers this cell`);
          continue;
        }
      } else if (!T4_VERDICTS.has(verdict)) {
        errors.push(`${harness}/${testCase} has unknown verdict ${verdict || '(empty)'}`);
        continue;
      }
      if (verdict === 'FAIL' || verdict === 'INCONCLUSIVE') nonPass.push(`${harness}/${testCase}`);
      if (!String(row.command || '').trim()) errors.push(`${harness}/${testCase} has no command`);
      if (row.commandSha256 !== sha256(String(row.command || ''))) errors.push(`${harness}/${testCase} command hash mismatch`);
      let evidence;
      try { evidence = projectRelative(root, row.evidence, `${harness}/${testCase} evidence`); }
      catch (error) { errors.push(error.message); continue; }
      if (row.outputSha256 !== sha256(readFileSync(evidence.absolute, 'utf8'))) {
        errors.push(`${harness}/${testCase} evidence hash mismatch`);
      }
    }
  }
  if (matrix.digest !== stableDigest(matrix.rows)) errors.push('matrix digest does not match its rows');
  return { ok: errors.length === 0 && missing.length === 0 && nonPass.length === 0, errors, missing, nonPass };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const valueAfter = (flag) => {
    const i = args.indexOf(flag);
    return i >= 0 && i + 1 < args.length ? args[i + 1] : '';
  };
  const root = process.cwd();
  try {
    if (args.includes('--plan')) {
      const mode = valueAfter('--plan') || 'full';
      const plan = t4Plan(mode);
      console.log(`T4 plan: ${plan.mode} — ${plan.cells.length} cells (${plan.harnesses} harnesses x ${plan.cases} cases); documented exceptions: ${plan.exceptions.length ? plan.exceptions.join(', ') : 'none'}`);
      process.exit(0);
    }
    if (args.includes('--template')) {
      const mode = valueAfter('--template') || 'full';
      const rows = t4Template(mode);
      const out = valueAfter('--out');
      const text = JSON.stringify(rows, null, 2) + '\n';
      if (out) {
        const { rel, target } = projectTarget(root, out, 'T4 rows template');
        writeFileSync(target, text);
        console.log(`T4 rows template written: ${rel} (${rows.length} cells)`);
      } else {
        process.stdout.write(text);
      }
      process.exit(0);
    }
    if (args.includes('--probe-capability')) {
      const target = valueAfter('--probe-capability'), hs = target === 'all' ? Object.keys(T4_K10_MEASURED) : [target];
      if (!target || hs.some((h) => !T4_DOCUMENTED_EXCEPTIONS[`${h}/K10`])) { console.error('usage: node scripts/t4-matrix.mjs --probe-capability <codex|opencode|all>'); process.exit(2); }
      const codes = hs.map((h) => {
        const b = spawnSync(h, ['--version'], { encoding: 'utf8', shell: process.platform === 'win32' });
        const r = probeExceptionCapability(h, { version: b.status === 0 ? `${b.stdout || ''}${b.stderr || ''}`.trim().split('\n')[0] : '' });
        console.log(`capability ${r.key}: ${r.state} — expected ${r.expected}, observed ${r.observed || '(unavailable)'}; missing seam: ${r.missingEvent}`);
        return r.state === 'unproven' ? 2 : r.state === 'needs-reprobe' ? 1 : 0;
      });
      process.exit(Math.max(0, ...codes));
    }
    if (args.includes('--check')) {
      const path = valueAfter('--check') || 'live-t4-matrix.json';
      const mode = args.includes('--mode') ? valueAfter('--mode') : 'full';
      const verdict = verifyT4Matrix({ root, matrix: readT4Matrix(root, path), mode });
      if (verdict.ok) {
        console.log(`T4 matrix: PASS — every required ${mode} cell is PASS or a documented exception.`);
        process.exit(0);
      }
      for (const line of [...verdict.errors, ...verdict.missing.map((m) => `missing ${m}`), ...verdict.nonPass]) console.error(line);
      process.exit(1);
    }
    const rowsPath = valueAfter('--rows');
    if (!rowsPath) {
      console.error('usage: node scripts/t4-matrix.mjs --plan [smoke|full] | --template [smoke|full] [--out <rows.json>] | --rows <rows.json> [--out <matrix.json>] | --check <matrix.json> [--mode smoke|full] | --probe-capability <codex|opencode|all>');
      process.exit(2);
    }
    const rowsText = readFileSync(resolve(root, rowsPath), 'utf8');
    const parsed = JSON.parse(rowsText);
    const matrix = buildT4Matrix({ root, rows: Array.isArray(parsed) ? parsed : parsed.rows });
    const out = writeT4Matrix(root, matrix, valueAfter('--out') || 'live-t4-matrix.json');
    console.log(`T4 matrix written: ${relative(root, out) || out} (${matrix.rows.length} rows, digest ${matrix.digest.slice(0, 12)}…)`);
  } catch (error) {
    console.error(`T4 matrix failed: ${error?.message || error}`);
    process.exit(1);
  }
}
