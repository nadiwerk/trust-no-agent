#!/usr/bin/env node
/**
 * record-receipt — the receipt bridge (xwf-04, doctrine-c 2026-12-04).
 *
 * WHY THIS EXISTS
 * ---------------
 * The receipt layer only binds work whose newest ledger entry carries a valid
 * TNA-shaped receipt — a shape no foreign workflow
 * ever produces. Hand-writing the shape is friction measured in
 * minutes per commit; skipping it meant the honesty layer never engaged at
 * all. This bridge makes compliance one command:
 *
 *   node scripts/record-receipt.mjs --claim "implemented the clamp helper" \
 *       --run "node x.test.mjs" [--run "node lint.mjs"] [--next "..."] [--open "..."]
 *
 * THE RULE THIS MUST NEVER BREAK (same as record-test-evidence):
 * the evidence is never attestation. Every --run is EXECUTED by this script in
 * the project root; the receipt cites the exit code and output tail it
 * captured itself. A red gate writes nothing. There is no --result flag.
 *
 * What this does NOT weaken: the commit veto still independently requires
 * fresh test evidence through the recorder. The bridge solves the SHAPE
 * problem (a valid receipt for any workflow), never the truth problem — when
 * a --run is test-shaped it also writes test evidence, because this script
 * watched the runner itself, the same trust level as record-test-evidence --run.
 *
 * Exit 0 = receipt appended. Exit 1 = refused, with the reason named.
 * Zero dependencies beyond repo modules.
 */
import { existsSync, mkdirSync, appendFileSync, readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const HERE = dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const out = { runs: [], claim: '', open: '', next: '', ff: '', title: '', root: process.cwd() };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--run') out.runs.push(argv[++i] ?? '');
    else if (a === '--claim') out.claim = argv[++i] ?? '';
    else if (a === '--open') out.open = argv[++i] ?? '';
    else if (a === '--next') out.next = argv[++i] ?? '';
    else if (a === '--ff') out.ff = argv[++i] ?? '';
    else if (a === '--title') out.title = argv[++i] ?? '';
    else if (a === '--root') out.root = resolve(argv[++i] ?? process.cwd());
    else return { error: `unknown argument: ${a}` };
  }
  return out;
}

const fail = (msg) => { console.error(`record-receipt: refused — ${msg}`); process.exit(1); };

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.error) fail(args.error);
  if (!args.claim.trim()) fail('--claim is required — what was done, in one sentence');
  if (!args.runs.length) fail('at least one --run <gate command> is required — the evidence is the run, never the claim');

  const { resolveGateCommands, validateReceipt, repoGateCommands } = await import('./receipt-enforcement.mjs');
  const { recordedTestRun } = await import('./tna-gate.mjs');

  const resolved = resolveGateCommands({ root: args.root });
  if (!resolved.gates.size) fail(resolved.reason);

  for (const cmd of args.runs) {
    if (!resolved.gates.has(cmd))
      fail(`"${cmd}" is not in the project's declared gates — declare it in the AGENTS.md \`proof-commands\` block (or the CI workflow) first; only declared gates may anchor a receipt`);
  }

  // Execute each gate ourselves. Attestation is the counterfeit this bridge
  // exists to make unnecessary.
  const results = [];
  for (const cmd of args.runs) {
    const r = spawnSync(cmd, { cwd: args.root, shell: true, encoding: 'utf8', timeout: 600000 });
    const out = ((r.stdout || '') + (r.stderr || '')).trim();
    const tail = out.split('\n').filter(Boolean).slice(-2).join(' | ').replace(/\s+/g, ' ').slice(0, 160) || '(no output)';
    if (r.status !== 0)
      fail(`gate "${cmd}" exited ${r.status === null ? 'unknown' : r.status} — a red gate cannot anchor a receipt. Output tail: ${tail}`);
    results.push({ cmd, tail });
  }

  const now = new Date();
  const date = now.toISOString().slice(0, 10);
  const title = args.title || args.claim.replace(/\s+/g, ' ').slice(0, 70);
  const evidenceLines = results.map(({ cmd, tail }) => `${cmd} — exit 0: ${tail}`).join('\n');
  const ff = args.ff.trim() ||
    'n/a — recorded through the record-receipt bridge; the red-green order of the underlying work was not captured by this run';

  const entry = `\n## ${date} — ${title}\n\n${args.claim.trim()}\n- Harness: record-receipt bridge\n- Verification: ${results.length} gate(s) re-executed by the bridge at ${now.toISOString()}\n\n#### Receipt\n**Verdict**\n- constraints satisfied — ${args.claim.trim().replace(/\n/g, ' ')}\n- evidence fresh — every cited gate re-executed by record-receipt at ${now.toISOString()}, exit 0 each; timestamps are the run itself\n- scope held — this receipt covers the claimed unit only\n- subject verified — output captured from the runner processes themselves at run time, never caller attestation\n- fail-first proven — ${ff.replace(/\n/g, ' ')}\n\n**Evidence**\n${evidenceLines}\n\n**Open**\n${args.open.trim() || 'none recorded'}\n\n**Next**\n${args.next.trim() || 'none recorded'}\n`;

  // Fail-closed self-check: a receipt this bridge cannot validate must never
  // reach the ledger. Backticks are deliberately absent from the template —
  // any backticked span with a space reads as a command citation.
  const gates = repoGateCommands({ root: args.root });
  const receiptPart = entry.slice(entry.indexOf('#### Receipt'));
  const v = validateReceipt(receiptPart, { gates });
  if (v.errors.length)
  fail(`the composed receipt failed validation (this is a bridge defect — report it): ${v.errors[0]}`);

  // Two ledger locations are documented shapes (docs/installation.md "The
  // ledger contract"), and gate-hook + doctor resolve both — so the bridge
  // must append to the SAME ledger the veto reads. Writing only .trust gave
  // a root-ledger adopter a thin shadowing ledger that split their record
  // (B6 fail-first, 2026-12-08). Neither present: the upstream default.
  const { pickLedgerPath } = await import('./doctor-checks.mjs');
  const pick = pickLedgerPath({
    hasTrustLedger: existsSync(join(args.root, '.trust', 'progress.txt')),
    hasRootLedger: existsSync(join(args.root, 'progress.txt')),
  });
  const ledgerPath = join(args.root, pick.path ?? '.trust/progress.txt');
  mkdirSync(dirname(ledgerPath), { recursive: true });
  appendFileSync(ledgerPath, entry, 'utf8');
  const trustDir = join(args.root, '.trust');

  // A test-shaped gate run doubles as test evidence: this script watched the
  // runner exit 0 itself — the same trust level as record-test-evidence --run.
  for (const { cmd } of results) {
    if (!recordedTestRun(cmd)) continue;
    mkdirSync(trustDir, { recursive: true });
    const statePath = join(trustDir, 'tna-gate-state.json');
    const state = { testPassFresh: true, command: cmd, updatedAt: now.toISOString(), source: 'record-receipt' };
    const { writeFileSync } = await import('node:fs');
    writeFileSync(statePath, JSON.stringify(state, null, 2) + '\n', 'utf8');
  }

  console.log(`record-receipt: entry appended to ${ledgerPath} — ${results.length} gate(s) green, receipt valid`);
  process.exit(0);
}

main().catch((e) => fail(e.message));
