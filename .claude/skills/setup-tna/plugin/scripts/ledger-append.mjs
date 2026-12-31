#!/usr/bin/env node
/**
 * ledger-append.mjs — R9: the one writer for the private ledger.
 *
 * Reads the entry from stdin, validates it with the same `validateLedgerAppend`
 * the write gate uses, and appends atomically. A rejected entry writes nothing
 * (the ledger is append-only, so a bad partition is permanent) and exits 1
 * with the named fix.
 *
 *   node scripts/ledger-append.mjs < entry.md
 *   node scripts/ledger-append.mjs --check < entry.md   # validate only
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { validateLedgerAppend } from './gate-veto.mjs';
import { ledgerIndexLine } from './receipt-contract.mjs';

const ROOT = process.cwd();
// One ledger, always: the private `.trust` ledger. Falling back to a
// repo-root progress.txt when `.trust` was absent created a second ledger one
// directory up, then split later appends between the two.
const LEDGER = join(ROOT, '.trust', 'progress.txt');
const checkOnly = process.argv.includes('--check');

let input = '';
process.stdin.on('data', (c) => { input += c; });
process.stdin.on('end', () => {
  try {
    const verdict = validateLedgerAppend(input, { cwd: ROOT });
    if (!verdict.ok) {
      process.stderr.write(`${verdict.reason}\n`);
      process.exit(1);
    }
    if (checkOnly) {
      process.stdout.write(`${verdict.reason}\n`);
      process.exit(0);
    }
    if (!input.trim()) process.exit(0);
    mkdirSync(join(ROOT, '.trust'), { recursive: true });
    const body = input.startsWith('\n') ? input : `\n${input}`;
    appendFileSync(LEDGER, body.endsWith('\n') ? body : `${body}\n`, 'utf8');
    const indexLine = ledgerIndexLine(input);
    if (indexLine) {
      const indexPath = join(ROOT, '.trust', 'index.md');
      const current = existsSync(indexPath) ? readFileSync(indexPath, 'utf8') : '# Ledger index\n\n';
      if (!current.split('\n').includes(indexLine)) {
        const prefix = current.endsWith('\n') ? current : `${current}\n`;
        writeFileSync(indexPath, `${prefix}${indexLine}\n`, 'utf8');
      }
    }
    process.stdout.write(`ledger appended: ${LEDGER} (${verdict.reason})\n`);
    process.exit(0);
  } catch (error) {
    process.stderr.write(`ledger append failed: ${error.message}\n`);
    process.exit(1);
  }
});
