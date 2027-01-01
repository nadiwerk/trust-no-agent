#!/usr/bin/env node
/**
 * Fail-first test for the RECEIPT BRIDGE + strict no-ledger doctrine (xwf-04).
 *
 * Doctrine change (owner decision D1, 2026-12-04 — "bridge-first then strict"):
 * the receipt layer binds foreign workflows. Until now a project with no ledger
 * at all got a VACUOUS pass from vetoVerdict (null) — claim-honesty never
 * engaged. Strict: a commit with no valid receipted entry is denied, and the
 * denial teaches the bridge. The bridge makes compliance one command: it
 * re-runs the declared gates ITSELF (never attestation — same trust rule as
 * record-test-evidence), captures real output, validates the composed receipt,
 * and appends it.
 *
 * Seam: the CLI scripts/record-receipt.mjs against fixture projects in temp
 * dirs, plus vetoVerdict's no-ledger case. Zero dependencies.
 * Run: node scripts/record-receipt.test.mjs
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const HERE = dirname(fileURLToPath(import.meta.url));
const BRIDGE = join(HERE, 'record-receipt.mjs');

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

/** A minimal project: proof-commands declaring one test gate + one lint gate. */
function fixtureProject() {
  const dir = mkdtempSync(join(tmpdir(), 'rr-fixture-'));
  writeFileSync(join(dir, 'AGENTS.md'),
    '# fixture\n\n```proof-commands\nnode x.test.mjs\nnode lint.mjs\n```\n');
  writeFileSync(join(dir, 'x.test.mjs'), "console.log('3 pass 0 fail');\n");
  writeFileSync(join(dir, 'lint.mjs'), "console.log('0 problems');\n");
  return dir;
}

function run(args, cwd) {
  const r = spawnSync(process.execPath, [BRIDGE, ...args], { cwd, encoding: 'utf8' });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
}

// ---- B1. A passing run produces a valid receipted ledger entry ----
{
  const dir = fixtureProject();
  const r = run(['--claim', 'implemented the clamp helper', '--run', 'node x.test.mjs', '--next', 'wire it into the parser'], dir);
  const ledgerPath = join(dir, '.trust', 'progress.txt');
  check('B1 bridge exits 0 on a green gate', r.code === 0, `exit=${r.code} out=${r.out.slice(0, 200)}`);
  check('B1 ledger file created', existsSync(ledgerPath));
  if (existsSync(ledgerPath)) {
    const text = readFileSync(ledgerPath, 'utf8');
    const { vetoVerdict, validateReceipt, newestEntry, repoGateCommands } = await import('./receipt-enforcement.mjs');
    const e = newestEntry(text);
    const v = validateReceipt(e ? e.text : '', { gates: repoGateCommands({ root: dir }) });
    check('B1 composed receipt validates with zero errors', e !== null && v.errors.length === 0,
      `errors=${JSON.stringify(v.errors).slice(0, 250)}`);
    const verdict = vetoVerdict({ ledgerText: text, root: dir });
    check('B1 vetoVerdict allows the bridged entry', verdict && verdict.allow === true,
      JSON.stringify(verdict).slice(0, 200));
    check('B1 evidence cites the real run, not attestation',
      /node x\.test\.mjs/.test(text) && /exit 0/.test(text), text.slice(0, 200));
    check('B1 bridge writes the - Next: metadata line M7 requires beside the receipt Next block',
      /^- Next: wire it into the parser$/m.test(text), text.slice(0, 500));
  }
  rmSync(dir, { recursive: true, force: true });
}

// ---- B2. A red gate writes NOTHING and exits non-zero ----
{
  const dir = fixtureProject();
  writeFileSync(join(dir, 'x.test.mjs'), "console.log('1 fail'); process.exit(1);\n");
  const r = run(['--claim', 'implemented the clamp helper', '--run', 'node x.test.mjs'], dir);
  check('B2 bridge refuses a red gate (exit nonzero)', r.code !== 0, `exit=${r.code}`);
  check('B2 no ledger entry written for a red gate', !existsSync(join(dir, '.trust', 'progress.txt')),
    existsSync(join(dir, '.trust', 'progress.txt')) ? 'FILE EXISTS — counterfeit evidence!' : 'correctly absent');
  rmSync(dir, { recursive: true, force: true });
}

// ---- B3. A command outside the declared gates is refused ----
{
  const dir = fixtureProject();
  const r = run(['--claim', 'did things', '--run', 'node secret.mjs'], dir);
  check('B3 undeclared gate refused with the allowlist named', r.code !== 0 && /proof-commands|allowlist|declared/i.test(r.out),
    `exit=${r.code} out=${r.out.slice(0, 200)}`);
  rmSync(dir, { recursive: true, force: true });
}

// ---- B4. A test-shaped run also records fresh test evidence ----
{
  const dir = fixtureProject();
  run(['--claim', 'implemented the clamp helper', '--run', 'node x.test.mjs'], dir);
  const statePath = join(dir, '.trust', 'tna-gate-state.json');
  check('B4 test evidence recorded for a test-shaped gate run',
    existsSync(statePath) && JSON.parse(readFileSync(statePath, 'utf8')).testPassFresh === true,
    existsSync(statePath) ? readFileSync(statePath, 'utf8').slice(0, 150) : 'no state file');
  rmSync(dir, { recursive: true, force: true });
}

// ---- B5. STRICT: no ledger at all denies, teaching the bridge (doctrine-c) ----
{
  const { vetoVerdict } = await import('./receipt-enforcement.mjs');
  const dir = fixtureProject();
  const v = vetoVerdict({ ledgerText: '', root: dir });
  check('B5 no-ledger is a denial, not a vacuous pass', v !== null && v.allow === false,
    `got ${JSON.stringify(v)}`);
  check('B5 the denial teaches the bridge command', v && /record-receipt/.test(v.reason || ''),
    (v && v.reason || '').slice(0, 150));
  rmSync(dir, { recursive: true, force: true });
}

// ---- B6. Adopter root-ledger: the entry lands in root progress.txt, never a split ledger ----
// Origin 2026-12-08 (upgrade aftermath): docs/installation.md "The ledger
// contract" documents BOTH ledger shapes — upstream `.trust/progress.txt` and
// the adopter-router `progress.txt` at the project root — and gate-hook +
// doctor already resolve both. The bridge wrote only `.trust/progress.txt`,
// so a root-ledger adopter following the denial's own instruction got a thin
// NEW .trust ledger shadowing their real one — the exact split-brain the
// two-location contract exists to prevent.
{
  const dir = fixtureProject();
  writeFileSync(join(dir, 'progress.txt'), '## 2026-01-01 — pre-existing adopter ledger entry\n', 'utf8');
  const r = run(['--claim', 'implemented the clamp helper', '--run', 'node x.test.mjs'], dir);
  const rootLedger = join(dir, 'progress.txt');
  const trustLedger = join(dir, '.trust', 'progress.txt');
  check('B6 bridge exits 0 for a root-ledger adopter', r.code === 0, `exit=${r.code} out=${r.out.slice(0, 200)}`);
  check('B6 the entry lands in the ROOT ledger, appended after existing content',
    existsSync(rootLedger) && /pre-existing adopter ledger entry/.test(readFileSync(rootLedger, 'utf8')) && /implemented the clamp helper/.test(readFileSync(rootLedger, 'utf8')),
    existsSync(rootLedger) ? readFileSync(rootLedger, 'utf8').slice(0, 150) : 'no root ledger');
  check('B6 no shadowing .trust ledger is created',
    !existsSync(trustLedger), 'thin .trust ledger created — the split-brain bug');
  rmSync(dir, { recursive: true, force: true });
}

// ---- B7. Both ledgers present: .trust wins (same precedence as doctor/gate-hook) ----
{
  const dir = fixtureProject();
  writeFileSync(join(dir, 'progress.txt'), '## 2026-01-01 — root entry\n', 'utf8');
  mkdirSync(join(dir, '.trust'), { recursive: true });
  writeFileSync(join(dir, '.trust', 'progress.txt'), '## 2026-01-01 — trust entry\n', 'utf8');
  const r = run(['--claim', 'implemented the clamp helper', '--run', 'node x.test.mjs'], dir);
  const trustText = readFileSync(join(dir, '.trust', 'progress.txt'), 'utf8');
  const rootText = readFileSync(join(dir, 'progress.txt'), 'utf8');
  check('B7 .trust preferred when both exist (root untouched by the bridge)',
    r.code === 0 && /implemented the clamp helper/.test(trustText) && !/implemented the clamp helper/.test(rootText),
    `trust=${trustText.slice(-100)} root=${rootText.slice(-100)}`);
  rmSync(dir, { recursive: true, force: true });
}

// ---- B8. One-command closure: --loaded records the session skills ----
{
  const dir = fixtureProject();
  const r = run(['--claim', 'closed the unit', '--run', 'node x.test.mjs', '--loaded', 'expect-fail, receipts'], dir);
  const text = existsSync(join(dir, '.trust', 'progress.txt')) ? readFileSync(join(dir, '.trust', 'progress.txt'), 'utf8') : '';
  check('B8 --loaded records the Loaded line in the ledger entry',
    r.code === 0 && /- Loaded: expect-fail, receipts/.test(text), `exit=${r.code} text=${text.slice(0, 180)}`);
  rmSync(dir, { recursive: true, force: true });
}

// ---- B8b. Omitted --loaded never claims a skill that was not recorded ----
{
  const dir = fixtureProject();
  const r = run(['--claim', 'closed without loaded', '--run', 'node x.test.mjs'], dir);
  const text = existsSync(join(dir, '.trust', 'progress.txt')) ? readFileSync(join(dir, '.trust', 'progress.txt'), 'utf8') : '';
  check('B8b omitted --loaded records no skill as loaded',
    r.code === 0 && /- Loaded: \(not recorded\)/.test(text) && !/- Loaded: receipts/.test(text),
    `exit=${r.code} text=${text.slice(0, 200)}`);
  rmSync(dir, { recursive: true, force: true });
}

// ---- B9. One-command closure: --doctor gates the append, never after it ----
{
  const dir = fixtureProject();
  mkdirSync(join(dir, 'scripts'), { recursive: true });
  writeFileSync(join(dir, 'scripts', 'doctor.mjs'), "console.log('doctor green');\n");
  const r = run(['--claim', 'closed with doctor', '--run', 'node x.test.mjs', '--doctor'], dir);
  const text = existsSync(join(dir, '.trust', 'progress.txt')) ? readFileSync(join(dir, '.trust', 'progress.txt'), 'utf8') : '';
  check('B9 --doctor runs the project doctor before append and exits 0',
    r.code === 0 && /doctor green/.test(r.out) && /closed with doctor/.test(text),
    `exit=${r.code} out=${r.out.slice(-220)} ledger=${text.slice(0, 120)}`);
  const beforeBad = existsSync(join(dir, '.trust', 'progress.txt')) ? readFileSync(join(dir, '.trust', 'progress.txt'), 'utf8') : '';
  writeFileSync(join(dir, 'scripts', 'doctor.mjs'), "console.log('doctor found drift'); process.exit(1);\n");
  const bad = run(['--claim', 'closed with broken doctor', '--run', 'node x.test.mjs', '--doctor'], dir);
  const badLedger = existsSync(join(dir, '.trust', 'progress.txt')) ? readFileSync(join(dir, '.trust', 'progress.txt'), 'utf8') : '';
  check('B10 --doctor failure makes the closure command exit non-zero without appending an entry',
    bad.code !== 0 && /doctor exited|doctor found drift/.test(bad.out) && badLedger === beforeBad,
    `exit=${bad.code} out=${bad.out.slice(-220)}`);
  rmSync(dir, { recursive: true, force: true });
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
