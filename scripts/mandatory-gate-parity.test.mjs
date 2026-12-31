#!/usr/bin/env node
/**
 * T01 parity: the canonical MANDATORY classifier and the three adapter copies
 * must carry the same keyword table. The adapters are self-contained on
 * purpose (they are copied into harnesses without scripts/), so a shared
 * import is impossible; this test makes drift visible instead.
 *
 * Run: node scripts/mandatory-gate-parity.test.mjs
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FILES = [
  'scripts/mandatory-gate.mjs',
  'veto-hooks/omp/tna-discipline.ts',
  'veto-hooks/pi/tna-discipline.ts',
  'veto-hooks/dsh/tna-discipline.mjs',
];

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

function domains(file) {
  const text = readFileSync(join(ROOT, file), 'utf8');
  const matches = [...text.matchAll(/['"]root-cause['"]\s*:\s*\[([\s\S]*?)\]/g)];
  const match = matches[matches.length - 1];
  if (!match) return null;
  return [...match[1].matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]).sort();
}

const canonical = domains(FILES[0]);
check('canonical root-cause table is readable', Array.isArray(canonical) && canonical.length > 0);
for (const file of FILES.slice(1)) {
  const actual = domains(file);
  check(`${file} carries the canonical root-cause table`,
    Array.isArray(actual) && JSON.stringify(actual) === JSON.stringify(canonical),
    `canonical=${JSON.stringify(canonical)} actual=${JSON.stringify(actual)}`);
}

process.exit(failures ? 1 : 0);
