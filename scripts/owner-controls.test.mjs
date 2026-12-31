#!/usr/bin/env node
/**
 * R15 — owner controls stay with the owner. The approval modules are removed;
 * these checks prove no retired token or consent artifact survives in shipped
 * surfaces, and the denial escape hatch still belongs to the operator.
 *
 * Run: node scripts/owner-controls.test.mjs
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { withEscape } from './denial-template.mjs';

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

const root = process.cwd();

// C1 — the typed token is gone from every shipped surface.
const hits = [];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.git' || name === '.trust') continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p);
    else if (/\.(?:mjs|js|ts|md|json|yml|yaml)$/.test(name) && !/(?:\.test\.|fixtures|CHANGELOG)/.test(p)) {
      for (const line of readFileSync(p, 'utf8').split('\n')) {
        if (line.includes('TNA-APPROVE') && !/(gone|retired|removed|no longer|no token)/i.test(line)) {
          hits.push(`${p.slice(root.length + 1)}: ${line.trim().slice(0, 80)}`);
        }
      }
    }
  }
};
walk(root);
check('C1 no shipped file mentions the retired TNA-APPROVE token', hits.length === 0, hits.slice(0, 5).join(', '));

// C2 — the approval modules are absent from the shipped runtime surface.
const removed = ['action-approval.mjs', 'would-deny.mjs', 'release-surface.mjs'];
const stillShipped = [];
for (const dir of ['scripts', 'plugin/scripts', '.opencode/plugins/tna-gate']) {
  for (const name of removed) {
    if (existsSync(join(root, dir, name))) stillShipped.push(`${dir}/${name}`);
  }
}
check('C2 no approval module remains in the shipped runtime', stillShipped.length === 0, stillShipped.join(', '));

// C3 — the escape hatch remains operator-owned: a denial never offers a bypass.
const denial = withEscape('commit denied: test evidence is stale');
check('C3 the denial contract names the operator as the decider',
  /wait for the operator/i.test(denial) && /never rephrase/i.test(denial), denial);
check('C3b an explicit false-positive report is preserved without duplicating the hatch',
  withEscape('False positive? operator review requested') === 'False positive? operator review requested');

process.exit(failures ? 1 : 0);
