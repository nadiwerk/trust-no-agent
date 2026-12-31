#!/usr/bin/env node
/**
 * Plugin registration/enablement/trust correctness seams for Claude and Codex.
 * Run: node scripts/plugin-readiness-registration.test.mjs
 */
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  CODEX_VALID_TRUSTED_HASHES,
  baseFixture,
  runOnboarding,
  rowsFor,
  withHome,
  installClaudeFixture,
  installCodexFixture,
} from './test-fixtures/readiness.mjs';

const { claudePluginEnablement } = await import('./plugin-readiness.mjs');
const { codexCommandHookHash } = await import('./codex-readiness.mjs');
const { inspectLayerReadiness } = await import('./onboarding.mjs');

let failures = 0;
// Read-side probe that does not depend on the onboarding stamp — installer-run
// tests use rowsFor; pre-installer doctrine probes use this.
const preRowsFor = (fx, harness) => withHome(fx.home, () => inspectLayerReadiness({ cwd: fx.dir, harness }));
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

// ---- RV11. Plugin enablement and current Codex hook trust are part of correctness ----
{
  const fx = baseFixture('tna-rv11-codex-implicit-', (dir, home) => installCodexFixture(home, { pluginEnabled: null }));
  const install = runOnboarding(fx);
  check('RV11a fixture install for implicit Codex enablement exits 0', install.status === 0, `${install.stdout ?? ''}${install.stderr ?? ''}`.slice(-300));
  const rows = rowsFor(fx, 'codex');
  const floor = rows.find((r) => r.key === 'floor');
  check('RV11b an installed Codex plugin without explicit effective enablement is not called active',
    floor?.state !== 'active' && /enabled|enablement/i.test(floor?.reason || ''),
    JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}
{
  const staleHashes = Object.fromEntries(Object.entries(CODEX_VALID_TRUSTED_HASHES).map(([key]) => [key, 'sha256:0000000000000000000000000000000000000000000000000000000000000000']));
  const fx = baseFixture('tna-rv11-codex-stale-trust-', (dir, home) => installCodexFixture(home, { trustedHashes: staleHashes }));
  // Read-side doctrine first: before any installer run, a stale trusted_hash
  // must grade as not-active — the doctor path never converges anything.
  const preRows = preRowsFor(fx, 'codex');
  const preFloor = preRows.find((r) => r.key === 'floor');
  check('RV11d a trusted_hash that does not match the current normalized hook definition is not active',
    preFloor?.state !== 'active' && /hash|modified|stale|current/i.test(preFloor?.reason || ''),
    JSON.stringify(preFloor));
  const install = runOnboarding(fx);
  check('RV11c fixture install for stale Codex trust exits 0', install.status === 0, `${install.stdout ?? ''}${install.stderr ?? ''}`.slice(-300));
  // Installer doctrine since F6 (2026-12-16): convergence persists correct hook
  // trust for the byte-current payload — stale entries are healed, disclosed in
  // the installer output; the operator disable path is enabled=false, which the
  // writer preserves.
  const rows = rowsFor(fx, 'codex');
  const floor = rows.find((r) => r.key === 'floor');
  const outputTrim = rows.find((r) => r.key === 'outputTrim');
  check('RV11e onboarding convergence heals stale hook trust for the byte-current payload, including output-trim',
    floor?.state === 'active' && outputTrim?.state === 'active' && /hook trust/i.test(`${install.stdout ?? ''}${install.stderr ?? ''}`),
    JSON.stringify({ floor, outputTrim, out: `${install.stdout ?? ''}${install.stderr ?? ''}`.slice(-200) }));
  rmSync(fx.dir, { recursive: true, force: true });
}
// Hosts without the codex binary (the GitHub ubuntu runner is one) still carry
// an installed payload. Convergence heals its trust without the CLI: the trust
// writer reads the installed bytes, so absence of the binary cannot justify
// leaving enforcement stale.
if (process.platform !== 'win32') {
  const staleHashes = Object.fromEntries(Object.entries(CODEX_VALID_TRUSTED_HASHES).map(([key]) => [key, 'sha256:0000000000000000000000000000000000000000000000000000000000000000']));
  const fx = baseFixture('tna-rv11-codex-no-cli-', (dir, home) => installCodexFixture(home, { trustedHashes: staleHashes }));
  const install = runOnboarding(fx, { env: { PATH: `${dirname(process.execPath)}:/usr/bin:/bin` } });
  const rows = rowsFor(fx, 'codex');
  const states = Object.fromEntries(rows.map((r) => [r.key, r.state]));
  const out = `${install.stdout ?? ''}${install.stderr ?? ''}`;
  check('RV11f a binary-less Codex install still converges hook trust for the byte-current payload',
    install.status === 0 && states.floor === 'active' && states.veto === 'active' && /Codex hook trust: persisted/i.test(out),
    JSON.stringify({ status: install.status, states, out: out.slice(-300) }));
  rmSync(fx.dir, { recursive: true, force: true });
}


// ---- RV12. Claude payload presence is not enablement ----
{
  const fx = baseFixture('tna-rv12-claude-not-enabled-', (dir, home) => installClaudeFixture(home, { pluginEnabled: null }));
  const install = runOnboarding(fx);
  check('RV12a fixture install for Claude without enablement exits 0', install.status === 0, `${install.stdout ?? ''}${install.stderr ?? ''}`.slice(-300));
  const rows = rowsFor(fx, 'claude');
  const floor = rows.find((r) => r.key === 'floor');
  check('RV12b an installed Claude plugin missing enabledPlugins registration is not called active',
    floor?.state !== 'active' && /enabledPlugins/i.test(floor?.reason || ''),
    JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}


// ---- RV13. Claude effective enablement follows user → project → local precedence ----
{
  const fx = baseFixture('tna-rv13-claude-project-enable-', (dir, home) => {
    installClaudeFixture(home, { pluginEnabled: false });
    mkdirSync(join(dir, '.claude'), { recursive: true });
    writeFileSync(join(dir, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { 'trust-no-agent@trust-no-agent': true } }, null, 2) + '\n');
  });
  const install = runOnboarding(fx);
  check('RV13a fixture install for project-enabled Claude plugin exits 0', install.status === 0, `${install.stdout ?? ''}${install.stderr ?? ''}`.slice(-300));
  const rows = rowsFor(fx, 'claude');
  check('RV13b project-scope enabledPlugins=true overrides a user-scope false',
    rows.find((r) => r.key === 'floor')?.state === 'active',
    JSON.stringify(rows.find((r) => r.key === 'floor')));
  rmSync(fx.dir, { recursive: true, force: true });
}
{
  const fx = baseFixture('tna-rv13-claude-local-disable-', (dir, home) => {
    installClaudeFixture(home, { pluginEnabled: true });
    mkdirSync(join(dir, '.claude'), { recursive: true });
    writeFileSync(join(dir, '.claude', 'settings.local.json'), JSON.stringify({ enabledPlugins: { 'trust-no-agent@trust-no-agent': false } }, null, 2) + '\n');
  });
  const install = runOnboarding(fx);
  check('RV13c fixture install for locally disabled Claude plugin exits 0', install.status === 0, `${install.stdout ?? ''}${install.stderr ?? ''}`.slice(-300));
  const rows = rowsFor(fx, 'claude');
  const floor = rows.find((r) => r.key === 'floor');
  check('RV13d local-scope enabledPlugins=false overrides a user-scope true',
    floor?.state !== 'active' && /local|disabled/i.test(floor?.reason || ''),
    JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}


// ---- RV14. Codex trust is per hook handler, not a blanket event truth ----
{
  const mixedHashes = {
    ...CODEX_VALID_TRUSTED_HASHES,
    'pre_tool_use:0:0': 'sha256:0000000000000000000000000000000000000000000000000000000000000000',
  };
  const fx = baseFixture('tna-rv14-codex-per-handler-', (dir, home) => installCodexFixture(home, { trustedHashes: mixedHashes }));
  // Read-side doctrine first: trust grading is per handler before any installer
  // run — one valid key must not launder a stale sibling.
  const preRows = preRowsFor(fx, 'codex');
  const preStates = Object.fromEntries(preRows.map((r) => [r.key, r.state]));
  const preVeto = preRows.find((r) => r.key === 'veto');
  check('RV14b a valid SessionStart trust does not launder a stale PreToolUse trust',
    preStates.floor === 'active' && preStates.veto !== 'active' && /stale|current normalized/i.test(preVeto?.reason || ''),
    JSON.stringify(preRows));
  const install = runOnboarding(fx);
  check('RV14a fixture install for mixed Codex trust exits 0', install.status === 0, `${install.stdout ?? ''}${install.stderr ?? ''}`.slice(-300));
  const rows = rowsFor(fx, 'codex');
  const states = Object.fromEntries(rows.map((r) => [r.key, r.state]));
  check('RV14c onboarding convergence heals the stale handler trust alongside the valid one',
    states.floor === 'active' && states.veto === 'active',
    JSON.stringify(rows));
  rmSync(fx.dir, { recursive: true, force: true });
}

// ---- RV15. Codex normalization matches independently measured hook hashes ----
// AgEnD pinned this value against real Codex `hooks/list currentHash` output
// on 0.169.0 and 0.174.0. The literal is external evidence, not a value
// recomputed from this implementation.
check('RV15a Codex normalized hook hashing matches a real currentHash vector',
  typeof codexCommandHookHash === 'function' &&
  codexCommandHookHash('pre_tool_use', { matcher: 'Bash' }, {
    type: 'command',
    command: "'/usr/bin/node' '/tmp/x/danger-guard.js'",
    timeout: 10,
  }) === 'sha256:5b2835b6beff02e0fdc440359db0f932ac94773e57b36f96a1faab2eed7e5ff0',
  typeof codexCommandHookHash === 'function' ? codexCommandHookHash('pre_tool_use', { matcher: 'Bash' }, { type: 'command', command: "'/usr/bin/node' '/tmp/x/danger-guard.js'", timeout: 10 }) : 'missing export');

// ---- RV16. Claude managed settings outrank user/project/local enablement ----
// Session-only --settings/--add-dir sources are not static installation state.
// File-based managed settings are static state and force-enable or block the
// plugin above every writable user/project scope.
{
  const fx = baseFixture('tna-rv16-managed-block-', (dir) => {
    mkdirSync(join(dir, '.claude'), { recursive: true });
    writeFileSync(join(dir, '.claude', 'settings.local.json'), JSON.stringify({ enabledPlugins: { 'trust-no-agent@trust-no-agent': true } }) + '\n');
  });
  mkdirSync(join(fx.home, '.claude'), { recursive: true });
  writeFileSync(join(fx.home, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { 'trust-no-agent@trust-no-agent': true } }) + '\n');
  const managed = join(fx.dir, 'managed-settings.json');
  writeFileSync(managed, JSON.stringify({ enabledPlugins: { 'trust-no-agent@trust-no-agent': false } }) + '\n');
  const verdict = typeof claudePluginEnablement === 'function'
    ? withHome(fx.home, () => claudePluginEnablement(fx.dir, { managedFile: managed }))
    : null;
  check('RV16a managed enabledPlugins=false blocks a locally enabled Claude plugin',
    verdict?.state === 'disabled' && /managed/.test(verdict.reason ?? ''), JSON.stringify(verdict));
  rmSync(fx.dir, { recursive: true, force: true });
}
{
  const fx = baseFixture('tna-rv16-managed-force-', (dir) => {
    mkdirSync(join(dir, '.claude'), { recursive: true });
    writeFileSync(join(dir, '.claude', 'settings.local.json'), JSON.stringify({ enabledPlugins: { 'trust-no-agent@trust-no-agent': false } }) + '\n');
  });
  const managed = join(fx.dir, 'managed-settings.json');
  writeFileSync(managed, JSON.stringify({ enabledPlugins: { 'trust-no-agent@trust-no-agent': true } }) + '\n');
  const verdict = typeof claudePluginEnablement === 'function'
    ? withHome(fx.home, () => claudePluginEnablement(fx.dir, { managedFile: managed }))
    : null;
  check('RV16b managed enabledPlugins=true force-enables over a local false',
    verdict?.state === 'enabled' && verdict?.scope === 'managed', JSON.stringify(verdict));
  rmSync(fx.dir, { recursive: true, force: true });
}

// ---- RV17. Trusted Codex project config participates in effective enablement ----
function codexRows(fx) {
  return withHome(fx.home, () => inspectLayerReadiness({ cwd: fx.dir, harness: 'codex' }));
}
function trustProject(fx) {
  appendFileSync(join(fx.home, '.codex', 'config.toml'), `\n[projects."${fx.dir}"]\ntrust_level = "trusted"\n`);
}
function writeCodexProjectConfig(fx, enabled) {
  mkdirSync(join(fx.dir, '.codex'), { recursive: true });
  writeFileSync(join(fx.dir, '.codex', 'config.toml'), `[plugins."trust-no-agent@trust-no-agent"]\nenabled = ${enabled ? 'true' : 'false'}\n`);
}
{
  const fx = baseFixture('tna-rv17-project-disable-', (dir, home) => installCodexFixture(home));
  trustProject(fx);
  writeCodexProjectConfig(fx, false);
  const floor = codexRows(fx).find((row) => row.key === 'floor');
  check('RV17a a trusted project enabledPlugins=false overrides user-level enablement',
    floor?.state !== 'active' && /disabled|project/i.test(floor?.reason ?? ''), JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}
{
  const fx = baseFixture('tna-rv17-project-enable-', (dir, home) => installCodexFixture(home, { pluginEnabled: false }));
  trustProject(fx);
  writeCodexProjectConfig(fx, true);
  const floor = codexRows(fx).find((row) => row.key === 'floor');
  check('RV17b a trusted project enabledPlugins=true overrides a user-level false',
    floor?.state === 'active', JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}
{
  const fx = baseFixture('tna-rv17-untrusted-', (dir, home) => installCodexFixture(home));
  writeCodexProjectConfig(fx, false);
  const floor = codexRows(fx).find((row) => row.key === 'floor');
  check('RV17c an untrusted project config cannot override user-level enablement',
    floor?.state === 'active', JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}

{
  const fx = baseFixture('tna-rv17-feature-gate-', (dir, home) => installCodexFixture(home, { pluginEnabled: false }));
  const userConfig = join(fx.home, '.codex', 'config.toml');
  writeFileSync(userConfig, readFileSync(userConfig, 'utf8').replace('hooks = true', 'hooks = false'));
  trustProject(fx);
  writeCodexProjectConfig(fx, true);
  const floor = codexRows(fx).find((row) => row.key === 'floor');
  check('RV17d a project plugin enablement flag does not erase an effective hooks feature gate',
    floor?.state !== 'active' && /features|disabled/i.test(floor?.reason ?? ''), JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}

// ---- RV18. Explicit harness-level disablement is a visible choice, not an installation defect ----
for (const harness of ['claude', 'codex']) {
  const installFixture = harness === 'claude' ? installClaudeFixture : installCodexFixture;
  const fx = baseFixture(`tna-rv18-${harness}-disabled-`, (dir, home) => installFixture(home, { pluginEnabled: false }));
  const floor = withHome(fx.home, () => inspectLayerReadiness({ cwd: fx.dir, harness })).find((row) => row.key === 'floor');
  check(`RV18 ${harness} explicit enabled=false is classified declined, not missing`,
    floor?.state === 'declined' && /disabled/i.test(floor?.reason ?? ''), JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
