#!/usr/bin/env node
/**
 * Fail-first pins for the Codex hook-trust writer (F6): the bundle content
 * hash must be byte-exact with codex's own algorithm (cross-checked against a
 * Python reference implementation derived from rust-v0.178.0 source), and the
 * config.toml writer must be idempotent, preserve foreign content and operator
 * overrides, and never duplicate sections. Run: node scripts/codex-hook-trust.test.mjs
 */
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

const {
  codexPluginContentHash,
  codexTrustEntries,
  writeCodexHookTrust,
} = await import('./codex-readiness.mjs').catch(() => ({}));

function makeFixture() {
  const root = mkdtempSync(join(tmpdir(), 'tna-f6-fixture-'));
  mkdirSync(join(root, 'hooks'), { recursive: true });
  mkdirSync(join(root, 'scripts'), { recursive: true });
  mkdirSync(join(root, 'skills', 'x'), { recursive: true });
  mkdirSync(join(root, '__pycache__'), { recursive: true });
  writeFileSync(join(root, 'hooks', 'codex.hooks.json'), '{"hooks":{"SessionStart":[{"hooks":[{"type":"command","command":"node \\"${PLUGIN_ROOT}/scripts/gate-hook.mjs\\"","timeout":15,"statusMessage":"s"}]}]}}');
  writeFileSync(join(root, 'scripts', 'gate-hook.mjs'), '// gate\n');
  writeFileSync(join(root, 'skills', 'x', 'SKILL.md'), '# x\n');
  writeFileSync(join(root, '__pycache__', 'z.pyc'), 'pyc');
  return root;
}

// ---- CT1. content hash byte-exact with the reference implementation ----
{
  const root = makeFixture();
  const hash = typeof codexPluginContentHash === 'function' ? codexPluginContentHash(root) : null;
  check('CT1 content hash matches the python reference vector', hash === 'sha256:a072268ffa4608b1629ffc1f01c10aa444d4b413c6a082bda471f0bc05481dbd', `got ${hash}`);
  rmSync(root, { recursive: true, force: true });
}

// ---- CT2. trust entries carry key, declaration hash, content hash ----
{
  const root = makeFixture();
  const entries = typeof codexTrustEntries === 'function' ? codexTrustEntries(root, 'trust-no-agent@trust-no-agent') : [];
  check('CT2 one entry for the fixture hook', entries.length === 1, `got ${entries.length}`);
  const entry = entries[0] ?? {};
  check('CT2 key format', entry.key === 'trust-no-agent@trust-no-agent:hooks/codex.hooks.json:session_start:0:0', entry.key);
  check('CT2 declaration hash present', typeof entry.trustedHash === 'string' && entry.trustedHash.startsWith('sha256:'), entry.trustedHash);
  check('CT2 content hash matches vector', entry.trustedContentHash === 'sha256:a072268ffa4608b1629ffc1f01c10aa444d4b413c6a082bda471f0bc05481dbd', entry.trustedContentHash);
  rmSync(root, { recursive: true, force: true });
}

// ---- CT3. writer appends sections to a bare config ----
{
  const root = makeFixture();
  const configFile = join(mkdtempSync(join(tmpdir(), 'tna-f6-config-')), 'config.toml');
  writeFileSync(configFile, 'model = "x"\n\n[plugins."trust-no-agent@trust-no-agent"]\nenabled = true\n');
  const result = typeof writeCodexHookTrust === 'function' ? writeCodexHookTrust({ installPath: root, pluginId: 'trust-no-agent@trust-no-agent', configFile }) : null;
  check('CT3 writer reports written', result?.written === 1, JSON.stringify(result));
  const text = readFileSync(configFile, 'utf8');
  check('CT3 section header present', text.includes('[hooks.state."trust-no-agent@trust-no-agent:hooks/codex.hooks.json:session_start:0:0"]'));
  check('CT3 trusted_hash line present', /trusted_hash = "sha256:[0-9a-f]{64}"/.test(text));
  check('CT3 trusted_content_hash line present', text.includes('trusted_content_hash = "sha256:a072268ffa4608b1629ffc1f01c10aa444d4b413c6a082bda471f0bc05481dbd"'));
  check('CT3 foreign content preserved', text.startsWith('model = "x"\n\n[plugins."trust-no-agent@trust-no-agent"]\nenabled = true\n'));
  rmSync(root, { recursive: true, force: true });
  rmSync(join(configFile, '..'), { recursive: true, force: true });
}

// ---- CT4. re-run is idempotent, preserves enabled override, no duplicates ----
{
  const root = makeFixture();
  const configFile = join(mkdtempSync(join(tmpdir(), 'tna-f6-config-')), 'config.toml');
  writeFileSync(configFile, 'model = "x"\n');
  writeCodexHookTrust({ installPath: root, pluginId: 'trust-no-agent@trust-no-agent', configFile });
  // operator adds an enabled override inside the section
  const key = 'trust-no-agent@trust-no-agent:hooks/codex.hooks.json:session_start:0:0';
  const withEnabled = readFileSync(configFile, 'utf8').replace(
    /(\[hooks\.state\.[`\w@:./"-]+\]\ntrusted_hash = "[^"]+"\n)/,
    '$1enabled = true\n',
  );
  writeFileSync(configFile, withEnabled);
  const before = readFileSync(configFile, 'utf8');
  writeCodexHookTrust({ installPath: root, pluginId: 'trust-no-agent@trust-no-agent', configFile });
  const after = readFileSync(configFile, 'utf8');
  const sectionCount = (after.match(/\[hooks\.state\./g) ?? []).length;
  check('CT4 no duplicate sections after re-run', sectionCount === 1, `got ${sectionCount}`);
  check('CT4 enabled override preserved', /enabled = true/.test(after));
  check('CT4 byte-identical second run', before === after);
  rmSync(root, { recursive: true, force: true });
  rmSync(join(configFile, '..'), { recursive: true, force: true });
}

// ---- CT5. content change updates trusted_content_hash in place ----
{
  const root = makeFixture();
  const configFile = join(mkdtempSync(join(tmpdir(), 'tna-f6-config-')), 'config.toml');
  writeFileSync(configFile, '');
  writeCodexHookTrust({ installPath: root, pluginId: 'trust-no-agent@trust-no-agent', configFile });
  writeFileSync(join(root, 'skills', 'x', 'SKILL.md'), '# x changed\n');
  writeCodexHookTrust({ installPath: root, pluginId: 'trust-no-agent@trust-no-agent', configFile });
  const text = readFileSync(configFile, 'utf8');
  check('CT5 stale content hash replaced', !text.includes('a072268ffa4608b1629ffc1f01c10aa444d4b413c6a082bda471f0bc05481dbd'));
  check('CT5 still exactly one section', (text.match(/\[hooks\.state\./g) ?? []).length === 1);
  check('CT5 new content hash present', /trusted_content_hash = "sha256:[0-9a-f]{64}"/.test(text));
  rmSync(root, { recursive: true, force: true });
  rmSync(join(configFile, '..'), { recursive: true, force: true });
}


// ---- CT7. plugin id derivation from cache path layout ----
{
  const { codexPluginIdFromCachePath } = await import('./codex-readiness.mjs');
  check('CT7 live-layout id', typeof codexPluginIdFromCachePath === 'function' && codexPluginIdFromCachePath('/home/u/.codex/plugins/cache/trust-no-agent/trust-no-agent/1.1.3') === 'trust-no-agent@trust-no-agent');
  check('CT7 installer-marketplace id', typeof codexPluginIdFromCachePath === 'function' && codexPluginIdFromCachePath('/home/u/.codex/plugins/cache/trust-no-agent-codex/trust-no-agent/1.1.4') === 'trust-no-agent@trust-no-agent-codex');
  check('CT7 garbage path degrades to null', typeof codexPluginIdFromCachePath === 'function' && codexPluginIdFromCachePath('/tmp/x') === null);
}

// ---- CT6. declaration hashes agree with the readiness read side ----
{
  const root = makeFixture();
  const entries = typeof codexTrustEntries === 'function' ? codexTrustEntries(root, 'trust-no-agent@trust-no-agent') : [];
  const { codexHookTrustRequirements } = await import('./codex-readiness.mjs');
  const reqs = codexHookTrustRequirements(root);
  check('CT6 declaration hash matches read-side currentHash', entries[0]?.trustedHash === reqs[0]?.currentHash, `${entries[0]?.trustedHash} vs ${reqs[0]?.currentHash}`);
  rmSync(root, { recursive: true, force: true });
}

// ---- CT8. CODEX_HOME selects the config and plugin cache when set ----
{
  const { codexHookStates, codexPluginEnablement } = await import('./codex-readiness.mjs');
  const { codexPluginCandidates } = await import('./plugin-readiness.mjs');
  const root = makeFixture();
  const fakeHome = mkdtempSync(join(tmpdir(), 'tna-f6-home-'));
  const codexHome = mkdtempSync(join(tmpdir(), 'tna-f6-codexhome-'));
  const oldHome = process.env.HOME;
  const oldCodexHome = process.env.CODEX_HOME;
  process.env.HOME = fakeHome;
  process.env.CODEX_HOME = codexHome;
  try {
    const result = writeCodexHookTrust({ installPath: root, pluginId: 'trust-no-agent@trust-no-agent' });
    const expected = join(codexHome, 'config.toml');
    check('CT8 writer targets CODEX_HOME/config.toml', result.file === expected && existsSync(expected), result.file);
    check('CT8 writer leaves HOME/.codex untouched when CODEX_HOME is set', !existsSync(join(fakeHome, '.codex', 'config.toml')));
    const states = codexHookStates();
    check('CT8 hook states read CODEX_HOME/config.toml', states.file === expected && states.states.size === 1, `${states.file} states=${states.states.size}`);
    const enable = codexPluginEnablement(process.cwd());
    check('CT8 plugin enablement reads CODEX_HOME/config.toml', enable.file === expected, enable.file);
    const candidate = join(codexHome, 'plugins', 'cache', 'mkt', 'trust-no-agent', '1.0.0');
    mkdirSync(join(candidate, '.codex-plugin'), { recursive: true });
    writeFileSync(join(candidate, '.codex-plugin', 'plugin.json'), '{}\n');
    writeFileSync(join(candidate, 'plugin.json'), JSON.stringify({ name: 'trust-no-agent' }));
    check('CT8 plugin candidates discover cache under CODEX_HOME', codexPluginCandidates().includes(candidate), JSON.stringify(codexPluginCandidates()));
  } finally {
    if (oldHome === undefined) delete process.env.HOME; else process.env.HOME = oldHome;
    if (oldCodexHome === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = oldCodexHome;
    rmSync(root, { recursive: true, force: true });
    rmSync(fakeHome, { recursive: true, force: true });
    rmSync(codexHome, { recursive: true, force: true });
  }
}

console.log(failures ? `\n${failures} FAIL` : '\nALL PASS');
process.exit(failures ? 1 : 0);
