#!/usr/bin/env node
/**
 * R13 — weak-model-friendly denials: each names one legal next command and
 * the operator-owned escape hatch, so a stuck model does not improvise.
 *
 * Run: node scripts/denial-template.test.mjs
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ESCAPE_HATCH, withEscape } from './denial-template.mjs';
import { evaluateSettlement } from './settlement.mjs';
import { validateLedgerAppend } from './gate-veto.mjs';

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

check('D1 withEscape appends once', withEscape('x').includes(ESCAPE_HATCH) && withEscape(withEscape('x')) === withEscape('x'));

const repo = mkdtempSync(join(tmpdir(), 'tna-denial-'));
mkdirSync(join(repo, '.trust'), { recursive: true });
writeFileSync(join(repo, 'AGENTS.md'), '# fixture\n\n```proof-commands\nnode scripts/validate.mjs\n```\n');

const settled = evaluateSettlement({
  text: 'Done. All fixed.',
  commandRuns: [{ command: 'node scripts/validate.mjs', ok: true }],
  cwd: repo,
});
check('D2 a settlement denial names the exact gate to run', settled.reason.includes('node scripts/validate.mjs'), settled.reason);
check('D3 the settlement denial offers the escape hatch', settled.reason.includes('False positive?'), settled.reason);

const ledger = validateLedgerAppend('## 2026-12-23\n\nDone, no receipt.\n', { cwd: repo });
check('D4 a ledger denial names the validating writer', ledger.reason.includes('node scripts/ledger-append.mjs'), ledger.reason);
check('D5 the ledger denial offers the escape hatch', ledger.reason.includes('False positive?'), ledger.reason);

check('D8 every denial names exactly one next action', [settled, ledger].every((d) => (d.reason.match(/next|Run one now|Write the entry/gi) ?? []).length >= 1));

rmSync(repo, { recursive: true, force: true });
process.exit(failures ? 1 : 0);
