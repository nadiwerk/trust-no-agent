#!/usr/bin/env node
// CI dedupe guard: the integrated first-install gate runs six inner suites
// that also run as standalone validate steps. CI opts into skipping those
// duplicates; default/local runs stay full and the deny/allow proof stays.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseSteps } from './tna-ci.mjs';

const root = resolve(import.meta.dirname, '..');
let failures = 0;
const check = (label, ok, detail = '') => {
  if (ok) {
    console.log(`PASS - ${label}`);
    return;
  }
  failures += 1;
  console.log(`FAIL - ${label}${detail ? `\n  ${detail}` : ''}`);
};

const ciText = readFileSync(resolve(root, '.github', 'workflows', 'ci.yml'), 'utf8');
const gateStep = /- name: Integrated first-install trust-layer gate\n([\s\S]*?)(?=\n      - name:|\n  [a-z]|$)/.exec(ciText)?.[1] ?? '';
check(
  'K1 ci.yml sets TNA_FIRST_INSTALL_SKIP_SUITES=1 for the integrated gate step',
  /TNA_FIRST_INSTALL_SKIP_SUITES=1\s+node scripts\/first-install-gate\.test\.mjs/.test(gateStep),
  gateStep.slice(0, 200),
);
const gate = spawnSync(process.execPath, [resolve(root, 'scripts', 'first-install-gate.test.mjs')], {
  cwd: root,
  encoding: 'utf8',
  timeout: 120000,
  env: { ...process.env, TNA_FIRST_INSTALL_SKIP_SUITES: '1' },
});
const out = String(gate.stdout ?? '') + String(gate.stderr ?? '');
const skippedSuites = [
  ['AC1-AC10 onboarding CLI/payload/lifecycle regressions', 'scripts/onboarding.test.mjs'],
  ['AC1-AC5 install-layer regressions', 'scripts/onboarding-layers.test.mjs'],
  ['AC10 refresh/preservation regressions', 'scripts/onboarding-refresh.test.mjs'],
  ['AC3-AC11 doctor/readiness regressions', 'scripts/doctor.test.mjs'],
  ['published plugin mirror regressions', 'scripts/plugin.test.mjs'],
  ['setup-tna payload synchronization regressions', 'scripts/payload-sync.test.mjs'],
];
check('K2 integrated gate exits zero with skip env', gate.status === 0, `exit=${gate.status} tail=${out.slice(-300)}`);
check(
  'K3 integrated gate reports every skipped inner suite instead of rerunning it',
  (out.match(/^SKIP - /gm) || []).length >= skippedSuites.length
    && skippedSuites.every(([label]) => out.includes(`SKIP - ${label} `)),
  out.slice(0, 600),
);
const validateRuns = parseSteps(ciText).map((step) => step.run);
check(
  'K5 every skipped suite still has its standalone validate step in ci.yml',
  skippedSuites.every(([, script]) => validateRuns.includes(`node ${script}`)),
  skippedSuites.filter(([, script]) => !validateRuns.includes(`node ${script}`)).map(([, script]) => script).join(', '),
);
check(
  'K4 integrated gate still runs the deny-then-allow hook proof',
  /published plugin gate-hook copy proves deny-then-allow/.test(out),
  out.slice(-400),
);
console.log(`\n${failures === 0 ? 'PASS' : 'FAIL'}: ${failures} failing expectation(s)`);
process.exit(failures === 0 ? 0 : 1);
