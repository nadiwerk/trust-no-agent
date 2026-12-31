#!/usr/bin/env node
/**
 * settlement-cli — the self-contained adapter's door to the ONE settlement
 * engine (scripts/settlement.mjs). stdin: {text?, messages?, commandRuns?,
 * cwd?, mode?}; stdout: the verdict JSON. Every error exits 0 with no output
 * so a missing engine can never wedge a session.
 */
import { evaluateSettlement } from './settlement.mjs';

let input = '';
process.stdin.on('data', (c) => { input += c; });
process.stdin.on('end', () => {
  try {
    const payload = JSON.parse(input || '{}');
    const verdict = evaluateSettlement(payload);
    process.stdout.write(JSON.stringify(verdict));
    process.exit(0);
  } catch {
    process.exit(0);
  }
});
