#!/usr/bin/env node
/**
 * skill-lazyload.test.mjs — thin-orchestrator contract for the two heaviest
 * always-loaded discipline skills (ticket B2, 2026-11).
 *
 * receipts (incl. its absorbed ledger depth) carries standing cost on every load. The expect-fail
 * pattern keeps the gate + eval-pinned contract in SKILL.md and pushes depth
 * to sibling files behind a one-line pointer. These checks pin the split:
 * the SKILL.md stays under a byte bound, each sub-file exists and is named
 * by a pointer line, and moved sections live in the sub-file, not the root.
 */
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
function check(name, cond, detail = '') {
  if (cond) console.log(`ok - ${name}`);
  else { console.log(`FAIL - ${name}${detail ? ' :: ' + detail : ''}`); failures++; }
}

const SPLITS = [
  {
    skill: 'skills/discipline/receipts',
    bound: 12000,  // L5: absorbed router-inherited closing rules (net system cost DOWN — always-on router bytes moved to binding-time skill bytes); re-pinned under the lightweight-arc blanket approval
    subs: {
      'claims-tables.md': [/## Common Failures/, /## Delivery claims/, /## Proof Command Template/],
      'anti-rationalization.md': [/## Red Flags/, /## Rationalization Table/, /## Key Patterns/],
      'ledger.md': [/## Log Format/, /## Recovery index/, /## Reflection at rotation/, /## Canonical ledger & worktree handoff/, /loggable only when every dimension is answered/],
      'ledger-ops.md': [/## Recipes/, /## Rulings/, /## Rotation/, /## Tracked ledgers/, /## Why append-only/],
    },
    kept: [/## Categorical gate \(deterministic picker\)/, /## Operational claims/, /## Labeled claims/, /## Lesson capture/, /fail-first proven/],
  },
];

for (const { skill, bound, subs, kept } of SPLITS) {
  const dir = join(ROOT, skill);
  const md = join(dir, 'SKILL.md');
  const text = existsSync(md) ? readFileSync(md, 'utf8') : '';
  const label = skill.split('/').pop();

  check(`${label}: SKILL.md under ${bound} chars`, text.length > 0 && text.length <= bound, `got ${text.length}`);
  for (const re of kept)
    check(`${label}: pinned contract stays in SKILL.md ${re.source.slice(0, 50)}`, re.test(text));

  for (const [file, markers] of Object.entries(subs)) {
    const p = join(dir, file);
    const st = existsSync(p) ? readFileSync(p, 'utf8') : '';
    check(`${label}: sub-file ${file} exists`, st.length > 0);
    check(`${label}: SKILL.md points at ${file}`, text.includes(file));
    for (const re of markers) {
      check(`${label}: ${file} carries ${re.source.slice(0, 44)}`, re.test(st));
      check(`${label}: SKILL.md no longer carries ${re.source.slice(0, 44)} inline`, !re.test(text));
    }
  }
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
