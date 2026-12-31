#!/usr/bin/env node
/**
 * Shared fixtures for the readiness seams. These builders create isolated
 * projects/HOME directories; they never touch the real user-level harness
 * configuration of the machine running the tests.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = join(HERE, '..', '..');
export const ALL_CONSENT = { floor: true, hooks: true, overlays: false, evidenceGate: true };
export const LAYER_KEYS = ['floor', 'mandatoryGate', 'veto', 'evidenceRecorder', 'doneGate', 'ledgerAppendOnly', 'outputTrim'];
export const ALL_ACTIVE = Object.fromEntries(LAYER_KEYS.map((k) => [k, 'active']));
export const ACTIVE_BUT_NO_FLOOR_OR_DONE = {
  floor: 'unsupported', mandatoryGate: 'active', veto: 'active',
  evidenceRecorder: 'active', doneGate: 'unsupported', ledgerAppendOnly: 'active', outputTrim: 'unsupported',
};
// Antigravity has every enforcement seam except a tool-output rewrite/wrapper
// field (probed 2026-12-28: no updatedInput/updatedToolOutput on the binary).
export const ACTIVE_BUT_OUTPUT_TRIM_UNSUPPORTED = {
  ...ALL_ACTIVE, outputTrim: 'unsupported',
};

const { inspectLayerReadiness, parseStamp } = await import('../onboarding.mjs');

export function baseFixture(prefix, setup) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const home = join(dir, 'home');
  mkdirSync(home, { recursive: true });
  writeFileSync(join(dir, 'AGENTS.md'), readFileSync(join(ROOT, 'AGENTS.md'), 'utf8'));
  writeFileSync(join(dir, 'WORKFLOW.md'), readFileSync(join(ROOT, 'WORKFLOW.md'), 'utf8'));
  writeFileSync(join(dir, '.gitignore'), '.trust/\n');
  setup?.(dir, home);
  return { dir, home };
}

export function runOnboarding(fx, { env = {} } = {}) {
  return spawnSync(process.execPath, [join(ROOT, 'scripts', 'onboarding.mjs'), '--from-chat', JSON.stringify({ components: ALL_CONSENT, workflowChoice: 'tna-chain', mapSkills: [] })], {
    cwd: fx.dir, input: '', encoding: 'utf8', timeout: 120000,
    env: { ...process.env, HOME: fx.home, USERPROFILE: fx.home, APPDATA: fx.home, CLAUDE_PLUGIN_ROOT: '', ...env },
  });
}

export function withHome(home, fn) {
  const old = {
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    APPDATA: process.env.APPDATA,
    XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
  };
  process.env.HOME = home; process.env.USERPROFILE = home; process.env.APPDATA = home;
  // GitHub's ubuntu runner sets XDG_CONFIG_HOME; without pinning it, global
  // OpenCode fixtures written under $HOME/.config are silently ignored.
  process.env.XDG_CONFIG_HOME = join(home, '.config');
  try { return fn(); } finally {
    for (const [k, v] of Object.entries(old)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
}

export function rowsFor(fx, harness) {
  return withHome(fx.home, () => {
    const stamp = parseStamp(readFileSync(join(fx.dir, '.trust', 'onboarding.json'), 'utf8'));
    return inspectLayerReadiness({ cwd: fx.dir, harness, components: stamp.components });
  });
}

export function copyCanonicalPlugin(destination) {
  mkdirSync(destination, { recursive: true });
  cpSync(join(ROOT, 'plugin'), destination, { recursive: true });
}

export function installClaudeFixture(home, { pluginEnabled = true } = {}) {
  const version = JSON.parse(readFileSync(join(ROOT, 'plugin', 'plugin.json'), 'utf8')).version;
  const installPath = join(home, '.claude', 'plugins', 'cache', 'trust-no-agent', 'trust-no-agent', version);
  copyCanonicalPlugin(installPath);
  mkdirSync(join(home, '.claude', 'plugins'), { recursive: true });
  writeFileSync(join(home, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({
    version: 2,
    plugins: {
      'trust-no-agent@trust-no-agent': [{ scope: 'user', installPath, version }],
    },
  }, null, 2) + '\n');
  if (pluginEnabled !== null) {
    writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({
      enabledPlugins: { 'trust-no-agent@trust-no-agent': pluginEnabled },
    }, null, 2) + '\n');
  }
}

// Independent intent literals for Codex's documented normalized-hook trust
// identity (event_name + normalized command handler, canonical JSON, sha256).
// They are frozen here so a wrong implementation cannot quietly teach the
// fixture its own output.
export const CODEX_VALID_TRUSTED_HASHES = {
  'session_start:0:0': 'sha256:64e837b388a6a092576793a830ae7798c71cdfbcaebfcd1aa146941a96241a2f',
  'user_prompt_submit:0:0': 'sha256:4315f9c2e5bd1ee3c3d9888bd3f240397353f2025828610036a3300013ead385',
  // pre_tool_use:0:0 re-frozen 2026-12-28: the statusMessage dropped the removed
  // sign-off half — the trust identity covers statusMessage; the other four
  // literals are untouched.
  'pre_tool_use:0:0': 'sha256:e161f0ddbf6efecd6569f926a25d4b92390fcc355cfb614dcba45faafee5638b',
  // pre_tool_use:1:0 re-frozen 2026-12-28: second PreToolUse group wires the
  // output-trim wrapper handler (probe-proven updatedInput on 0.180.0).
  'pre_tool_use:1:0': 'sha256:48f0514bcff677183a3257fc063516dbff73b1526cd24d5320d16607b1d7711c',
  'post_tool_use:0:0': 'sha256:332423d4442b84887f4b37cda08152965ca113d2ee3751c80dae0d4c3bb2dd4c',
};

export function installDroidFixture(home, { pluginVersion = null } = {}) {
  const version = pluginVersion ?? JSON.parse(readFileSync(join(ROOT, 'plugin', 'plugin.json'), 'utf8')).version;
  const marketplace = join(home, '.tna', 'marketplaces', 'trust-no-agent', 'payload');
  copyCanonicalPlugin(marketplace);
  cpSync(join(marketplace, 'hooks', 'droid.hooks.json'), join(marketplace, 'hooks', 'hooks.json'));
  const installPath = join(home, '.factory', 'plugins', 'cache', 'trust-no-agent', 'trust-no-agent', version);
  cpSync(marketplace, installPath, { recursive: true });
  const claudeManifest = join(installPath, '.claude-plugin');
  if (existsSync(claudeManifest)) {
    cpSync(claudeManifest, join(installPath, '.factory-plugin'), { recursive: true });
    rmSync(claudeManifest, { recursive: true, force: true });
  }
  const registry = join(home, '.factory', 'plugins', 'installed_plugins');
  mkdirSync(registry, { recursive: true });
  writeFileSync(join(registry, 'trust-no-agent-trust-no-agent-user-fixture.json'), JSON.stringify({
    schemaVersion: 1,
    pluginId: 'trust-no-agent@trust-no-agent',
    entry: { scope: 'user', installPath, version },
  }, null, 2) + '\n');
  return { marketplace, installPath };
}

export function installCodexFixture(home, { pluginEnabled = true, trustedHashes = CODEX_VALID_TRUSTED_HASHES } = {}) {
  const version = JSON.parse(readFileSync(join(ROOT, 'plugin', 'plugin.json'), 'utf8')).version;
  const installPath = join(home, '.codex', 'plugins', 'cache', 'trust-no-agent', 'trust-no-agent', version);
  copyCanonicalPlugin(installPath);
  mkdirSync(join(home, '.codex'), { recursive: true });
  const pluginTable = pluginEnabled === null ? '' : `[plugins."trust-no-agent@trust-no-agent"]\nenabled = ${pluginEnabled ? 'true' : 'false'}\n\n`;
  const entries = Object.entries(trustedHashes).map(([key, trustedHash]) =>
    `[hooks.state."trust-no-agent@trust-no-agent:hooks/codex.hooks.json:${key}"]\ntrusted_hash = "${trustedHash}"\n`
  ).join('\n');
  writeFileSync(join(home, '.codex', 'config.toml'), `# codex fixture config\n[features]\nplugins = true\nhooks = true\n\n${pluginTable}${entries}`);
}
