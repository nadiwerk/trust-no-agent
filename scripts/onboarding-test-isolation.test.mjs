#!/usr/bin/env node
/**
 * Fail-first guard for installer-test isolation.
 *
 * Origin 2026-12-12: `onboarding.test.mjs` spawned the installer without an
 * isolated HOME/USERPROFILE, so a full suite rewrote the real ~/.tna runtime,
 * the shared skill dirs, and the Devin config. The install spec already forbids
 * changing the user's actual home during verification.
 *
 * This test is deliberately source-level: it catches the omission at the test
 * seam before the child process can touch shared state. Doctor invocations are
 * read-only and skipped; installer/attestation invocations must carry `env`.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

/** Extract balanced spawnSync(...) call text from a source file. */
function spawnCalls(text) {
  const out = [];
  const re = /spawnSync\s*\(/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const start = m.index;
    let depth = 0;
    let end = start;
    for (let i = start; i < text.length; i++) {
      const ch = text[i];
      if (ch === '(') depth++;
      else if (ch === ')') {
        depth--;
        if (depth === 0) { end = i + 1; break; }
      }
    }
    const block = text.slice(start, end);
    const line = text.slice(0, start).split('\n').length;
    out.push({ block, line });
  }
  return out;
}

const isOnboardingInvocation = (block) => {
  if (!block.includes('process.execPath')) return false;
  if (block.includes('--input-type=module')) return false;
  if (block.includes('doctor.mjs')) return false;
  return /\b(?:ONBOARD2?|ONB)\b/.test(block) || /\bonboarding\.mjs\b/.test(block);
};

const files = readdirSync(HERE).filter((name) => name.endsWith('.test.mjs'));
const offenders = [];
for (const file of files) {
  const text = readFileSync(join(HERE, file), 'utf8');
  for (const { block, line } of spawnCalls(text)) {
    if (!isOnboardingInvocation(block)) continue;
    if (/\benv\s*(?::|,|\})/.test(block)) continue;
    offenders.push(`${file}:${line}`);
  }
}

check('I1 every onboarding installer invocation in tests passes an isolated env',
  offenders.length === 0, offenders.join(', '));

check('I2 the guard sees the real installer calls it is meant to protect',
  files.includes('onboarding.test.mjs') && files.some((f) => readFileSync(join(HERE, f), 'utf8').includes('onboarding.mjs')),
  'no onboarding test file found');

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
