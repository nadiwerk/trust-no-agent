#!/usr/bin/env node
/**
 * Correct-install readiness matrix across supported harnesses. Run:
 * node scripts/readiness-correct-install.test.mjs
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  ROOT,
  ALL_ACTIVE,
  ACTIVE_BUT_NO_FLOOR_OR_DONE,
  LAYER_KEYS,
  baseFixture,
  runOnboarding,
  rowsFor,
  withHome,
  installClaudeFixture,
  installCodexFixture,
} from './test-fixtures/readiness.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const { parseStamp } = await import('./onboarding.mjs');

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

function checkCorrectInstall(label, fx, harness, expected, installOut = '') {
  const rows = rowsFor(fx, harness);
  const states = Object.fromEntries(rows.map((r) => [r.key, r.state]));
  for (const key of LAYER_KEYS) {
    check(`${label} ${key} is ${expected[key]}`, states[key] === expected[key], JSON.stringify(states));
  }
  check(`${label} receipt reports full installation readiness with live proof separate`,
    /installation readiness:\s*full/.test(installOut) && /live host proof:\s*unattested/.test(installOut),
    installOut.slice(-700));
}

// ---- RV5. Correct-install readiness matrix across the supported harnesses ----
// These fixtures are correct installs by the documented install contract, not
// by copying current doctor output. Plugin-style fixtures copy the canonical
// payload and add the harness's registration/trust evidence; adapter-style
// fixtures are produced by onboarding itself in an isolated HOME.
const correctFixtures = [
  ['pi', () => baseFixture('tna-rv5-pi-', (dir) => mkdirSync(join(dir, '.pi'), { recursive: true })), 'pi', ALL_ACTIVE],
  ['omp', () => baseFixture('tna-rv5-omp-', (dir) => mkdirSync(join(dir, '.omp'), { recursive: true })), 'omp', ALL_ACTIVE],
  ['dsh', () => baseFixture('tna-rv5-dsh-', (dir) => mkdirSync(join(dir, '.dsh'), { recursive: true })), 'dsh', ALL_ACTIVE],
  ['devin', () => baseFixture('tna-rv5-devin-', (dir) => mkdirSync(join(dir, '.devin'), { recursive: true })), 'devin', ALL_ACTIVE],
  ['antigravity', () => baseFixture('tna-rv5-agy-', (dir, home) => mkdirSync(join(home, '.gemini', 'config'), { recursive: true })), 'antigravity', ACTIVE_BUT_NO_FLOOR_OR_DONE],
  ['gemini', () => baseFixture('tna-rv5-gemini-', (dir, home) => { mkdirSync(join(home, '.gemini'), { recursive: true }); writeFileSync(join(home, '.gemini', 'settings.json'), '{}\n'); }), 'gemini', ACTIVE_BUT_NO_FLOOR_OR_DONE],
  ['opencode', () => baseFixture('tna-rv5-opencode-', (dir) => mkdirSync(join(dir, '.opencode'), { recursive: true })), 'opencode', ALL_ACTIVE],
  ['claude', () => baseFixture('tna-rv5-claude-', (dir, home) => installClaudeFixture(home)), 'claude', ALL_ACTIVE],
  ['codex', () => baseFixture('tna-rv5-codex-', (dir, home) => installCodexFixture(home)), 'codex', { ...ALL_ACTIVE, doneGate: 'unsupported' }],
];

for (const [label, make, harness, expected] of correctFixtures) {
  const fx = make();
  const install = runOnboarding(fx);
  const out = `${install.stdout ?? ''}${install.stderr ?? ''}`;
  check(`${label} correct-fixture onboarding exits 0`, install.status === 0, out.slice(-500));
  if (install.status === 0) checkCorrectInstall(label, fx, harness, expected, out);
  rmSync(fx.dir, { recursive: true, force: true });
}

// ---- RV7. A plugin-payload inspector recognizes its own canonical root ----
{
  const fx = baseFixture('tna-rv7-claude-payload-', (dir, home) => installClaudeFixture(home));
  const install = runOnboarding(fx);
  const version = JSON.parse(readFileSync(join(ROOT, 'plugin', 'plugin.json'), 'utf8')).version;
  const installPath = join(fx.home, '.claude', 'plugins', 'cache', 'trust-no-agent', 'trust-no-agent', version);
  check('RV7a fixture install for the payload-inspector case exits 0', install.status === 0, `${install.stdout ?? ''}${install.stderr ?? ''}`.slice(-400));
  const nested = await import(pathToFileURL(join(installPath, 'scripts', 'onboarding.mjs')).href + '?rv7=' + Date.now());
  const rows = withHome(fx.home, () => {
    const stamp = parseStamp(readFileSync(join(fx.dir, '.trust', 'onboarding.json'), 'utf8'));
    return nested.inspectLayerReadiness({ cwd: fx.dir, harness: 'claude', components: stamp.components });
  });
  const states = Object.fromEntries(rows.map((r) => [r.key, r.state]));
  check('RV7b a payload inspecting itself never proves byte currency self-referentially',
    states.floor === 'unverified' && states.veto === 'unverified' && states.ledgerAppendOnly === 'unverified',
    JSON.stringify(rows));
  check('RV7c the unverified reason names the self-reference exactly, not a missing readiness branch',
    rows.find((r) => r.key === 'floor')?.reason?.includes('self-referential')
    && !rows.find((r) => r.key === 'floor')?.reason?.includes('not present beside this inspector'),
    JSON.stringify(rows));
  rmSync(fx.dir, { recursive: true, force: true });
}


console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
