#!/usr/bin/env node
/**
 * Exact readiness matrix for absent, installed-but-unwired, installed-and-wired,
 * drifted, and correct harness installs. Run:
 * node scripts/harness-readiness-matrix.test.mjs
 */
import { appendFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ALL_ACTIVE,
  ACTIVE_BUT_NO_FLOOR_OR_DONE,
  LAYER_KEYS,
  baseFixture,
  withHome,
  installClaudeFixture,
  installCodexFixture,
} from './test-fixtures/readiness.mjs';
import {
  installPiFixture,
  installOmpFixture,
  installDshFixture,
  installUserLevelFixture,
  installOpenCodeFixture,
} from './test-fixtures/harness-matrix.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const { inspectLayerReadiness } = await import('./onboarding.mjs');

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

const CODEX_ACTIVE = { ...ALL_ACTIVE, doneGate: 'unsupported' };
const missingFrom = (active) => Object.fromEntries(LAYER_KEYS.map((k) => [k, active[k] === 'unsupported' ? 'unsupported' : 'missing']));
const unverifiedFrom = (active) => Object.fromEntries(LAYER_KEYS.map((k) => [k, active[k] === 'unsupported' ? 'unsupported' : 'unverified']));
const unregisteredFrom = (active) => Object.fromEntries(LAYER_KEYS.map((k) => [k, active[k] === 'unsupported' ? 'unsupported' : 'unregistered']));
const driftFrom = (active) => Object.fromEntries(LAYER_KEYS.map((k) => [k, active[k] === 'unsupported' ? 'unsupported' : 'drift']));
const copiedUnwired = (active) => ({
  ...missingFrom(active),
  veto: 'active', evidenceRecorder: 'active', ledgerAppendOnly: 'active',
});
const copiedDrift = (active) => ({
  ...active,
  veto: 'drift', evidenceRecorder: 'drift', ledgerAppendOnly: 'drift',
});

const HARNESSES = [
  {
    harness: 'pi', active: ALL_ACTIVE,
    install: (fx, opts) => installPiFixture(ROOT, fx, opts),
    unwired: copiedUnwired(ALL_ACTIVE), drifted: copiedDrift(ALL_ACTIVE),
  },
  {
    harness: 'omp', active: ALL_ACTIVE,
    install: (fx, opts) => installOmpFixture(ROOT, fx, opts),
    unwired: copiedUnwired(ALL_ACTIVE), drifted: copiedDrift(ALL_ACTIVE),
  },
  {
    harness: 'dsh', active: ALL_ACTIVE,
    install: (fx, opts) => installDshFixture(ROOT, fx, opts),
    unwired: unregisteredFrom(ALL_ACTIVE), drifted: copiedDrift(ALL_ACTIVE),
  },
  ...['devin', 'antigravity', 'gemini'].map((harness) => {
    const active = harness === 'devin' ? ALL_ACTIVE : ACTIVE_BUT_NO_FLOOR_OR_DONE;
    return {
      harness, active,
      install: (fx, opts) => installUserLevelFixture(fx, harness, opts),
      unwired: missingFrom(active), drifted: driftFrom(active),
    };
  }),
  {
    harness: 'opencode', active: ALL_ACTIVE,
    install: (fx, opts) => installOpenCodeFixture(ROOT, fx, opts),
    unwired: missingFrom(ALL_ACTIVE), drifted: driftFrom(ALL_ACTIVE),
  },
  {
    harness: 'claude', active: ALL_ACTIVE,
    install: (fx, opts) => {
      installClaudeFixture(fx.home, { pluginEnabled: opts.unwired ? null : true });
      if (opts.drift) {
        const version = JSON.parse(readFileSync(join(ROOT, 'plugin', 'plugin.json'), 'utf8')).version;
        appendFileSync(join(fx.home, '.claude', 'plugins', 'cache', 'trust-no-agent', 'trust-no-agent', version, 'plugin.json'), '\n');
      }
    },
    unwired: missingFrom(ALL_ACTIVE), drifted: driftFrom(ALL_ACTIVE),
  },
  {
    harness: 'codex', active: CODEX_ACTIVE,
    install: (fx, opts) => {
      installCodexFixture(fx.home, opts.unwired ? { pluginEnabled: null, trustedHashes: {} } : {});
      if (opts.drift) {
        const version = JSON.parse(readFileSync(join(ROOT, 'plugin', 'plugin.json'), 'utf8')).version;
        appendFileSync(join(fx.home, '.codex', 'plugins', 'cache', 'trust-no-agent', 'trust-no-agent', version, 'plugin.json'), '\n');
      }
    },
    unwired: unverifiedFrom(CODEX_ACTIVE), drifted: driftFrom(CODEX_ACTIVE),
  },
];

function statesFor(fx, harness) {
  return withHome(fx.home, () => Object.fromEntries(
    inspectLayerReadiness({ cwd: fx.dir, harness }).map((row) => [row.key, row.state])
  ));
}

function expectStates(label, actual, expected) {
  for (const key of LAYER_KEYS) {
    check(`${label} ${key} is ${expected[key]}`, actual[key] === expected[key], JSON.stringify(actual));
  }
}

for (const spec of HARNESSES) {
  const missing = missingFrom(spec.active);
  const cases = [
    ['absent', null, missing],
    ['installed-but-unwired', { unwired: true }, spec.unwired],
    ['installed-and-wired', {}, spec.active],
    ['drifted-adapter', { drift: true }, spec.drifted],
    ['correct-install', {}, spec.active],
  ];
  for (const [stateName, opts, expected] of cases) {
    const fx = baseFixture(`tna-matrix-${spec.harness}-${stateName}-`);
    if (opts) spec.install(fx, opts);
    const actual = statesFor(fx, spec.harness);
    expectStates(`${spec.harness} ${stateName}`, actual, expected);
    rmSync(fx.dir, { recursive: true, force: true });
  }
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
