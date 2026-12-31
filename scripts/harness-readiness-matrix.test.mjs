#!/usr/bin/env node
/**
 * Exact readiness matrix for absent, installed-but-unwired, installed-and-wired,
 * drifted, and correct harness installs. Run:
 * node scripts/harness-readiness-matrix.test.mjs
 */
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ALL_ACTIVE,
  ACTIVE_BUT_NO_FLOOR_OR_DONE,
  ACTIVE_BUT_OUTPUT_TRIM_UNSUPPORTED,
  LAYER_KEYS,
  baseFixture,
  withHome,
  installClaudeFixture,
  installCodexFixture,
  installDroidFixture,
  CODEX_VALID_TRUSTED_HASHES,
} from './test-fixtures/readiness.mjs';
import {
  installPiFixture,
  installOmpFixture,
  installDshFixture,
  installUserLevelFixture,
  installOpenCodeFixture,
} from './test-fixtures/harness-matrix.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const { inspectLayerReadiness, installationReadinessVerdict } = await import('./onboarding.mjs');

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
  ...(active.outputTrim === 'active' ? { outputTrim: 'active' } : {}),
});
const copiedDrift = (active) => ({
  ...active,
  veto: 'drift', evidenceRecorder: 'drift', ledgerAppendOnly: 'drift',
  ...(active.outputTrim === 'active' ? { outputTrim: 'drift' } : {}),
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
    const active = harness === 'gemini'
      ? ACTIVE_BUT_NO_FLOOR_OR_DONE
      : harness === 'antigravity' ? ACTIVE_BUT_OUTPUT_TRIM_UNSUPPORTED : ALL_ACTIVE;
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

// ---- output-trim is a required readiness layer ----
{
  const absent = baseFixture('tna-matrix-output-trim-absent-');
  const absentRow = withHome(absent.home, () => inspectLayerReadiness({ cwd: absent.dir, harness: 'claude' }))
    .find((row) => row.key === 'outputTrim');
  check('output-trim absent claude install is missing', absentRow?.label === 'output-trim' && absentRow?.state === 'missing',
    JSON.stringify(absentRow));
  rmSync(absent.dir, { recursive: true, force: true });
}
{
  const fx = baseFixture('tna-matrix-output-trim-claude-');
  installClaudeFixture(fx.home, { pluginEnabled: true });
  const row = withHome(fx.home, () => inspectLayerReadiness({ cwd: fx.dir, harness: 'claude' }))
    .find((r) => r.key === 'outputTrim');
  check('output-trim claude wired install is active', row?.state === 'active', JSON.stringify(row));
  mkdirSync(join(fx.dir, '.trust'), { recursive: true });
  writeFileSync(join(fx.dir, '.trust', 'output-trim.json'), JSON.stringify({ enabled: false }));
  const off = withHome(fx.home, () => inspectLayerReadiness({ cwd: fx.dir, harness: 'claude' }))
    .find((r) => r.key === 'outputTrim');
  check('output-trim kill switch turns the claude layer missing', off?.state === 'missing', JSON.stringify(off));
  rmSync(fx.dir, { recursive: true, force: true });
}
{
  const fx = baseFixture('tna-matrix-output-trim-opencode-');
  installOpenCodeFixture(ROOT, fx, {});
  const row = withHome(fx.home, () => inspectLayerReadiness({ cwd: fx.dir, harness: 'opencode' }))
    .find((r) => r.key === 'outputTrim');
  check('output-trim opencode wired install is active', row?.state === 'active', JSON.stringify(row));
  mkdirSync(join(fx.home, '.config', 'opencode'), { recursive: true });
  writeFileSync(join(fx.home, '.config', 'opencode', '.output-trim-active'), 'off\n');
  const off = withHome(fx.home, () => inspectLayerReadiness({ cwd: fx.dir, harness: 'opencode' }))
    .find((r) => r.key === 'outputTrim');
  check('output-trim opencode flag off turns the layer missing', off?.state === 'missing', JSON.stringify(off));
  rmSync(fx.dir, { recursive: true, force: true });
}

// ---- output-trim on the copied adapters (omp/pi/dsh) ----
{
  const adapters = [
    ['pi', (fx, opts) => installPiFixture(ROOT, fx, opts)],
    ['omp', (fx, opts) => installOmpFixture(ROOT, fx, opts)],
    ['dsh', (fx, opts) => installDshFixture(ROOT, fx, opts)],
  ];
  for (const [harness, install] of adapters) {
    const absent = baseFixture(`tna-matrix-output-trim-${harness}-absent-`);
    const absentRow = withHome(absent.home, () => inspectLayerReadiness({ cwd: absent.dir, harness }))
      .find((r) => r.key === 'outputTrim');
    check(`output-trim ${harness} absent install is missing`, absentRow?.state === 'missing', JSON.stringify(absentRow));
    rmSync(absent.dir, { recursive: true, force: true });

    const fx = baseFixture(`tna-matrix-output-trim-${harness}-wired-`);
    install(fx, {});
    const row = withHome(fx.home, () => inspectLayerReadiness({ cwd: fx.dir, harness }))
      .find((r) => r.key === 'outputTrim');
    check(`output-trim ${harness} wired adapter is active`, row?.state === 'active', JSON.stringify(row));
    mkdirSync(join(fx.dir, '.trust'), { recursive: true });
    writeFileSync(join(fx.dir, '.trust', 'output-trim.json'), JSON.stringify({ enabled: false }));
    const rowsOff = withHome(fx.home, () => inspectLayerReadiness({ cwd: fx.dir, harness }));
    const offRow = rowsOff.find((r) => r.key === 'outputTrim');
    check(`output-trim ${harness} kill switch turns the layer missing`, offRow?.state === 'missing', JSON.stringify(offRow));
    const verdict = installationReadinessVerdict(rowsOff);
    check(`output-trim ${harness} kill switch makes installation readiness partial`,
      verdict.state === 'partial' && verdict.blockers.some((b) => b.includes('output-trim=missing')),
      JSON.stringify(verdict));
    rmSync(fx.dir, { recursive: true, force: true });

    const drifted = baseFixture(`tna-matrix-output-trim-${harness}-drift-`);
    install(drifted, { drift: true });
    const driftRow = withHome(drifted.home, () => inspectLayerReadiness({ cwd: drifted.dir, harness }))
      .find((r) => r.key === 'outputTrim');
    check(`output-trim ${harness} drifted adapter is drift`, driftRow?.state === 'drift', JSON.stringify(driftRow));
    rmSync(drifted.dir, { recursive: true, force: true });
  }
}
// Devin's wrapper-at-source seam is wired through its user-level hook adapter.
{
  const absent = baseFixture('tna-matrix-output-trim-devin-absent-');
  const absentRow = withHome(absent.home, () => inspectLayerReadiness({ cwd: absent.dir, harness: 'devin' }))
    .find((r) => r.key === 'outputTrim');
  check('output-trim devin absent install is missing', absentRow?.state === 'missing', JSON.stringify(absentRow));
  rmSync(absent.dir, { recursive: true, force: true });

  const fx = baseFixture('tna-matrix-output-trim-devin-wired-');
  installUserLevelFixture(fx, 'devin', {});
  const row = withHome(fx.home, () => inspectLayerReadiness({ cwd: fx.dir, harness: 'devin' }))
    .find((r) => r.key === 'outputTrim');
  check('output-trim devin wired install is active', row?.state === 'active', JSON.stringify(row));
  rmSync(fx.dir, { recursive: true, force: true });

  const drifted = baseFixture('tna-matrix-output-trim-devin-drift-');
  installUserLevelFixture(drifted, 'devin', { drift: true });
  const driftRow = withHome(drifted.home, () => inspectLayerReadiness({ cwd: drifted.dir, harness: 'devin' }))
    .find((r) => r.key === 'outputTrim');
  check('output-trim devin drifted adapter is drift', driftRow?.state === 'drift', JSON.stringify(driftRow));
  rmSync(drifted.dir, { recursive: true, force: true });
}
// Codex and Droid wrapper-at-source seams are probe-proven on the installed CLIs.
{
  const absent = baseFixture('tna-matrix-output-trim-codex-absent-');
  const absentRow = withHome(absent.home, () => inspectLayerReadiness({ cwd: absent.dir, harness: 'codex' }))
    .find((r) => r.key === 'outputTrim');
  check('output-trim codex absent install is missing', absentRow?.state === 'missing', JSON.stringify(absentRow));
  rmSync(absent.dir, { recursive: true, force: true });

  const fx = baseFixture('tna-matrix-output-trim-codex-wired-', (dir, home) => installCodexFixture(home));
  const row = withHome(fx.home, () => inspectLayerReadiness({ cwd: fx.dir, harness: 'codex' }))
    .find((r) => r.key === 'outputTrim');
  check('output-trim codex wired install is active', row?.state === 'active', JSON.stringify(row));
  mkdirSync(join(fx.dir, '.trust'), { recursive: true });
  writeFileSync(join(fx.dir, '.trust', 'output-trim.json'), JSON.stringify({ enabled: false }));
  const offRow = withHome(fx.home, () => inspectLayerReadiness({ cwd: fx.dir, harness: 'codex' }))
    .find((r) => r.key === 'outputTrim');
  check('output-trim codex kill switch turns the layer missing', offRow?.state === 'missing', JSON.stringify(offRow));
  rmSync(fx.dir, { recursive: true, force: true });

  const stale = baseFixture('tna-matrix-output-trim-codex-stale-', (dir, home) => installCodexFixture(home, {
    trustedHashes: { ...CODEX_VALID_TRUSTED_HASHES, 'pre_tool_use:1:0': 'sha256:0000000000000000000000000000000000000000000000000000000000000000' },
  }));
  const staleRow = withHome(stale.home, () => inspectLayerReadiness({ cwd: stale.dir, harness: 'codex' }))
    .find((r) => r.key === 'outputTrim');
  check('output-trim codex stale hook trust is not active', staleRow?.state === 'missing', JSON.stringify(staleRow));
  rmSync(stale.dir, { recursive: true, force: true });
}
{
  const absent = baseFixture('tna-matrix-output-trim-droid-absent-');
  const absentRow = withHome(absent.home, () => inspectLayerReadiness({ cwd: absent.dir, harness: 'droid' }))
    .find((r) => r.key === 'outputTrim');
  check('output-trim droid absent install is missing', absentRow?.state === 'missing', JSON.stringify(absentRow));
  rmSync(absent.dir, { recursive: true, force: true });

  const fx = baseFixture('tna-matrix-output-trim-droid-wired-', (dir, home) => installDroidFixture(home));
  const row = withHome(fx.home, () => inspectLayerReadiness({ cwd: fx.dir, harness: 'droid' }))
    .find((r) => r.key === 'outputTrim');
  check('output-trim droid wired install is active', row?.state === 'active', JSON.stringify(row));
  rmSync(fx.dir, { recursive: true, force: true });

  // Drifted cache bytes cannot claim active; the installed manifest is stale.
  const drifted = baseFixture('tna-matrix-output-trim-droid-drift-', (dir, home) => installDroidFixture(home));
  const { installPath } = installDroidFixture(drifted.home);
  writeFileSync(join(installPath, 'hooks', 'hooks.json'), JSON.stringify({ PreToolUse: [{ matcher: '', hooks: [{ type: 'command', command: 'node gate.mjs', timeout: 15 }] }] }));
  const driftRow = withHome(drifted.home, () => inspectLayerReadiness({ cwd: drifted.dir, harness: 'droid' }))
    .find((r) => r.key === 'outputTrim');
  check('output-trim droid drifted install is drift', driftRow?.state === 'drift', JSON.stringify(driftRow));
  rmSync(drifted.dir, { recursive: true, force: true });

  // Current bytes with no output-trim handler in the manifest are missing wiring.
  const unwired = baseFixture('tna-matrix-output-trim-droid-unwired-', (dir, home) => {
    const { marketplace, installPath } = installDroidFixture(home);
    for (const root of [marketplace, installPath]) {
      const file = join(root, 'hooks', 'hooks.json');
      const doc = JSON.parse(readFileSync(file, 'utf8'));
      doc.PreToolUse = doc.PreToolUse.map((g) => ({ ...g, hooks: (g.hooks ?? []).filter((h) => !/output-trim\.mjs/.test(String(h.command ?? ''))) }));
      writeFileSync(file, JSON.stringify(doc));
    }
  });
  const unwiredRow = withHome(unwired.home, () => inspectLayerReadiness({ cwd: unwired.dir, harness: 'droid' }))
    .find((r) => r.key === 'outputTrim');
  check('output-trim droid manifest without the handler is missing', unwiredRow?.state === 'missing', JSON.stringify(unwiredRow));
  rmSync(unwired.dir, { recursive: true, force: true });
}
// Harnesses with no output-rewrite seam stay unsupported rather than missing.
for (const harness of ['gemini', 'antigravity']) {
  const fx = baseFixture(`tna-matrix-output-trim-${harness}-`);
  const row = withHome(fx.home, () => inspectLayerReadiness({ cwd: fx.dir, harness }))
    .find((r) => r.key === 'outputTrim');
  check(`output-trim ${harness} reports unsupported`, row?.state === 'unsupported', JSON.stringify(row));
  rmSync(fx.dir, { recursive: true, force: true });
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
