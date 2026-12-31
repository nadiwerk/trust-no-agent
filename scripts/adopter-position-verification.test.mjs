#!/usr/bin/env node
/**
 * Adopter-position byte-currency verification witnesses (v1.1.4 T-C/T-A).
 *
 * Origin: the 2026-12-15 activation sweep proved the fixture suite blind by
 * construction — every fixture inspects through a repo-resident module where
 * canonicalPluginRoot trivially resolves, while real adopters inspect through
 * positions where no canonical payload exists beside the inspector: the bare
 * user-level runtime copy at ~/.tna/plugin/scripts (devin-position), or the
 * plugin payload itself where the inspector IS the installed tree and the
 * self-referential guard correctly fires. Result in the wild, measured on the
 * owner machine: claude verifies only from positions no adopter occupies, and
 * opencode can never verify at all — while every fixture stays green.
 *
 * These witnesses build the TRUE adopter layout — packaged cache copy, isolated
 * HOME, real install through the nested entrypoint, the realistic multi-harness
 * mix (devin + opencode + claude + codex, mirroring adopter machines) — then
 * run the doctor copy the install itself placed at the user-runtime position.
 * They assert the TARGET semantics: correct bytes must verify ACTIVE from the
 * position adopters actually use. Red today; T-A turns them green. Controls
 * must stay green throughout — a red control means the fixture broke, not the
 * mechanism.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, delimiter } from 'node:path';
import { ROOT, installCodexFixture } from './test-fixtures/readiness.mjs';

let failures = 0;
function check(name, cond, detail = '') {
  if (cond) { console.log(`ok - ${name}`); return; }
  failures += 1;
  console.log(`FAIL - ${name}${detail ? ` :: ${detail}` : ''}`);
}

function run(node, args, { cwd, home, extraEnv = {} }) {
  const r = spawnSync(node, args, {
    cwd, input: '', encoding: 'utf8', timeout: 120000,
    env: { ...process.env, HOME: home, USERPROFILE: home, APPDATA: home, CLAUDE_PLUGIN_ROOT: '', ...extraEnv },
  });
  return { code: r.status, out: `${r.stdout || ''}\n${r.stderr || ''}` };
}

function matrixRows(out) {
  const rows = {};
  for (const line of out.split('\n')) {
    const m = line.match(/^\s{2}(\w+): installation readiness (\w+)/);
    if (m) rows[m[1]] = m[2];
  }
  return rows;
}

function readinessBlock(out, harness) {
  const start = out.indexOf(`  ${harness}: installation readiness`);
  if (start === -1) return '';
  const rest = out.slice(start + 2);
  const end = rest.search(/\n  \w+: installation readiness/);
  return end === -1 ? rest : rest.slice(0, end);
}

function unverifiedCount(out, harness) {
  const start = out.indexOf(`  ${harness}: installation readiness`);
  if (start === -1) return -1;
  const rest = out.slice(start);
  const end = rest.search(/\n  \w+: installation readiness|\nPASS|\nWARN|\nFAIL/);
  return ((end === -1 ? rest : rest.slice(0, end)).match(/unverified/g) || []).length;
}

// ---- Droid CLI shim (T-B fixture contract). CI runners carry no droid
// binary, and the witness must stay hermetic: the shim implements exactly the
// CLI surface the 2026-12-15 probe measured on the real binary — marketplace
// add registers under the directory name, install copies the plugin source
// into ~/.factory/plugins/cache/<mkt>-<hash>/<plugin>-<hash>/<id>/ user-scope,
// list reports it. The shim is TEST-SIDE simulation of the transport; the
// real binary's semantics are proven by the live dogfood (spec AC7), never
// here. A shim that drifted from the real contract is exactly what the
// dogfood exists to catch.
// Portable executable shim: POSIX gets an extensionless script with +x;
// Windows needs a .cmd wrapper (PATHEXT resolution) that invokes node on the
// .js body — an extensionless shebang file is not spawnable from PATH there.
function plantExecutable(binDir, name, body) {
  if (process.platform === 'win32') {
    const js = join(binDir, `${name}.js`);
    writeFileSync(js, body);
    const cmd = join(binDir, `${name}.cmd`);
    writeFileSync(cmd, `@echo off\r\n"${process.execPath}" "${js}" %*\r\n`);
    return cmd;
  }
  const shimPath = join(binDir, name);
  writeFileSync(shimPath, body);
  chmodSync(shimPath, 0o755);
  return shimPath;
}

function plantDroidShim(binDir) {
  mkdirSync(binDir, { recursive: true });
  const shim = `#!/usr/bin/env node
// Fixture shim — implements the probe-measured droid plugin CLI contract
// (2026-12-15, real binary): marketplace registers under the directory
// basename; install copies source into the cache tree AND writes ONE json
// file per plugin into installed_plugins/ carrying pluginId + entry.installPath;
// uninstall removes that registration file; cache content is left behind,
// matching the real binary's behavior.
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join, basename, resolve } from 'node:path';
const home = homedir();
const factoryDir = join(home, '.factory');
const registryFile = join(factoryDir, 'plugin-marketplaces.json');
const read = (f, fb) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return fb; } };
const write = (f, d) => { mkdirSync(join(f, '..'), { recursive: true }); writeFileSync(f, JSON.stringify(d, null, 2)); };
const [, , ...args] = process.argv;
const hash = (s) => createHash('sha256').update(s).digest('hex').slice(0, 12);
if (args[0] === '--version' || args[0] === '-v') {
  console.log('droid/0.0.0-fixture-shim');
} else if (args[0] === 'plugin' && args[1] === 'marketplace' && args[2] === 'add') {
  const src = resolve(args[3]);
  const name = basename(src);
  // Measured on the real binary 2026-12-24: a leftover
  // known_marketplaces/<name>-<hash>.json makes marketplace add fail with
  // "already exists" while marketplace list reports nothing. The stale file
  // survives marketplace remove, so healing it is the installer's job.
  const staleDir = join(factoryDir, 'plugins', 'known_marketplaces');
  const stale = (() => { try { return readdirSync(staleDir).filter((f) => f.startsWith(name + '-')); } catch { return []; } })();
  if (stale.length) { console.error('Error: Marketplace "' + name + '" already exists'); process.exit(1); }
  const reg = read(registryFile, {});
  reg[name] = { source: src };
  write(registryFile, reg);
  console.log('Successfully added marketplace: ' + name);
} else if (args[0] === 'plugin' && args[1] === 'marketplace' && args[2] === 'remove') {
  const reg = read(registryFile, {});
  delete reg[args[3]];
  write(registryFile, reg);
  console.log('Successfully removed marketplace: ' + args[3]);
} else if (args[0] === 'plugin' && args[1] === 'marketplace' && args[2] === 'list') {
  const reg = read(registryFile, {});
  const names = Object.keys(reg);
  console.log(names.length ? names.join('\\n') : 'No marketplaces registered.');
} else if (args[0] === 'plugin' && (args[1] === 'install' || args[1] === 'i')) {
  const spec = args[2];
  const scopeIdx = args.indexOf('-s');
  const scope = scopeIdx === -1 ? 'user' : args[scopeIdx + 1];
  const [name, mkt] = spec.split('@');
  const reg = read(registryFile, {});
  const mktEntry = reg[mkt];
  if (!mktEntry) { console.error('Marketplace "' + mkt + '" not found. Add the marketplace first.'); process.exit(1); }
  const marketplace = JSON.parse(readFileSync(join(mktEntry.source, '.claude-plugin', 'marketplace.json'), 'utf8'));
  const plug = marketplace.plugins.find((p) => p.name === name);
  if (!plug) { console.error('Plugin not found: ' + name); process.exit(1); }
  const srcDir = resolve(mktEntry.source, plug.source);
  const id = hash(srcDir + Date.now()).slice(0, 8);
  const dest = scope === 'user'
    ? join(factoryDir, 'plugins', 'cache', mkt + '-' + hash(mktEntry.source), name + '-' + hash(srcDir), id)
    : join(process.cwd(), '.factory', 'plugins', 'cache', mkt + '-' + hash(mktEntry.source), name + '-' + hash(srcDir), id);
  mkdirSync(dest, { recursive: true });
  cpSync(srcDir, dest, { recursive: true });
  // Real-binary transformation measured on the owner machine 2026-12-15: the
  // cache copy carries .factory-plugin/ where the source carried
  // .claude-plugin/ — byte-identical contents, nothing else transformed.
  const claudeDir = join(dest, '.claude-plugin');
  const factoryDir2 = join(dest, '.factory-plugin');
  try {
    cpSync(claudeDir, factoryDir2, { recursive: true });
    rmSync(claudeDir, { recursive: true });
  } catch {}
  mkdirSync(join(factoryDir, 'plugins', 'installed_plugins'), { recursive: true });
  const regFile = join(factoryDir, 'plugins', 'installed_plugins', name + '-' + mkt + '-' + scope + '-' + hash(spec) + '.json');
  writeFileSync(regFile, JSON.stringify({
    schemaVersion: 1,
    pluginId: spec,
    entry: { scope, installPath: dest, version: id, source: mkt, installedAt: new Date().toISOString() },
  }, null, 2));
  console.log('Successfully installed ' + spec + ' (' + id + ')');
} else if (args[0] === 'plugin' && (args[1] === 'uninstall' || args[1] === 'remove')) {
  const spec = args[2];
  const regDir = join(factoryDir, 'plugins', 'installed_plugins');
  try {
    for (const f of readdirSync(regDir)) {
      if (!f.endsWith('.json')) continue;
      try {
        const parsed = JSON.parse(readFileSync(join(regDir, f), 'utf8'));
        if (parsed?.pluginId === spec) { rmSync(join(regDir, f)); console.log('Successfully uninstalled ' + spec); }
      } catch {}
    }
  } catch {}
} else if (args[0] === 'plugin' && args[1] === 'list') {
  const regDir = join(factoryDir, 'plugins', 'installed_plugins');
  let names = [];
  try { names = readdirSync(regDir).filter((f) => f.endsWith('.json')); } catch {}
  console.log(names.length ? names.join('\\n') : 'No plugins installed.');
} else {
  console.error('shim: unsupported invocation: ' + args.join(' '));
  process.exit(1);
}
`;
  const shimPath = plantExecutable(binDir, 'droid', shim);
  return shimPath;
}

// ---- Claude CLI shim (T-D fixture contract). Implements exactly the surface
// the 2026-12-15 probe measured on the real binary (HOME-isolated, toy
// marketplace): the marketplace registers under the marketplace.json NAME
// field (never the directory basename — measured with diffdir/name-field-wins);
// install copies the source verbatim into cache/<mkt>/<plugin>/<version>,
// writes a version-2 installed_plugins.json entry carrying installPath, and
// auto-enables in settings.json; install over an existing install is a NO-OP
// ("already installed"), so any refresh dance must uninstall first; uninstall
// drops the registry entry and the enablement key. The cache copy is verbatim
// — unlike droid there is no manifest transposition. The shim is TEST-SIDE
// simulation of the transport; the real binary's semantics are proven by the
// live dogfood, never here.
function plantClaudeShim(binDir) {
  mkdirSync(binDir, { recursive: true });
  const shim = `#!/usr/bin/env node
// Fixture shim — probe-measured claude plugin CLI contract (2026-12-15).
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
const home = homedir();
const claudeDir = join(home, '.claude');
const pluginsDir = join(claudeDir, 'plugins');
const registryFile = join(pluginsDir, 'installed_plugins.json');
const settingsFile = join(claudeDir, 'settings.json');
const mktFile = join(pluginsDir, 'fixture-marketplaces.json');
const read = (f, fb) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return fb; } };
const write = (f, d) => { mkdirSync(join(f, '..'), { recursive: true }); writeFileSync(f, JSON.stringify(d, null, 2) + '\\n'); };
const [, , ...args] = process.argv;
if (args[0] === '--version' || args[0] === '-v') {
  console.log('claude/0.0.0-fixture-shim');
} else if (args[0] === 'plugin' && args[1] === 'marketplace' && args[2] === 'add') {
  const src = resolve(args[3]);
  const manifest = JSON.parse(readFileSync(join(src, '.claude-plugin', 'marketplace.json'), 'utf8'));
  const reg = read(mktFile, {});
  reg[manifest.name] = { source: src };
  write(mktFile, reg);
  console.log('Successfully added marketplace: ' + manifest.name);
} else if (args[0] === 'plugin' && args[1] === 'marketplace' && (args[2] === 'remove' || args[2] === 'rm')) {
  const reg = read(mktFile, {});
  delete reg[args[3]];
  write(mktFile, reg);
  console.log('Successfully removed marketplace: ' + args[3]);
} else if (args[0] === 'plugin' && args[1] === 'marketplace' && args[2] === 'list') {
  const reg = read(mktFile, {});
  const names = Object.keys(reg);
  console.log(names.length ? names.join('\\n') : 'No marketplaces configured.');
} else if (args[0] === 'plugin' && (args[1] === 'install' || args[1] === 'i')) {
  const spec = args[2];
  const [name, mkt] = spec.split('@');
  const registry = read(registryFile, { version: 2, plugins: {} });
  if (registry.plugins[spec]?.length) {
    console.log('Plugin "' + spec + '" is already installed (scope: user)');
    process.exit(0);
  }
  const mktReg = read(mktFile, {});
  const mktEntry = mktReg[mkt];
  if (!mktEntry) { console.error('Marketplace "' + mkt + '" not found.'); process.exit(1); }
  const marketplace = JSON.parse(readFileSync(join(mktEntry.source, '.claude-plugin', 'marketplace.json'), 'utf8'));
  const plug = marketplace.plugins.find((p) => p.name === name);
  if (!plug) { console.error('Plugin not found: ' + name); process.exit(1); }
  const srcDir = resolve(mktEntry.source, plug.source);
  const version = JSON.parse(readFileSync(join(srcDir, 'plugin.json'), 'utf8')).version ?? '0.0.0';
  const dest = join(pluginsDir, 'cache', mkt, name, version);
  mkdirSync(dest, { recursive: true });
  cpSync(srcDir, dest, { recursive: true });
  const now = new Date().toISOString();
  registry.plugins[spec] = [{ scope: 'user', installPath: dest, version, installedAt: now, lastUpdated: now }];
  write(registryFile, registry);
  const settings = read(settingsFile, {});
  settings.enabledPlugins = { ...(settings.enabledPlugins ?? {}), [spec]: true };
  write(settingsFile, settings);
  console.log('Successfully installed plugin: ' + spec + ' (scope: user)');
} else if (args[0] === 'plugin' && (args[1] === 'uninstall' || args[1] === 'remove')) {
  const spec = args[2];
  const registry = read(registryFile, { version: 2, plugins: {} });
  if (!registry.plugins[spec]) { console.error('Plugin "' + spec + '" not found in installed plugins'); process.exit(1); }
  delete registry.plugins[spec];
  write(registryFile, registry);
  const settings = read(settingsFile, {});
  if (settings.enabledPlugins) { delete settings.enabledPlugins[spec]; write(settingsFile, settings); }
  try { rmSync(join(pluginsDir, 'cache', spec.split('@')[1], spec.split('@')[0]), { recursive: true }); } catch {}
  console.log('Successfully uninstalled plugin: ' + spec.split('@')[0] + ' (scope: user)');
} else {
  console.error('shim: unsupported invocation: ' + args.join(' '));
  process.exit(1);
}
`;
  const shimPath = plantExecutable(binDir, 'claude', shim);
  return shimPath;
}

// ---- The realistic multi-harness adopter scenario (mirrors the owner machine):
// devin marker + opencode marker in the project, claude/codex plugins in HOME,
// one install through the nested canonical entrypoint, then inspection from the
// user-runtime position the install itself creates.
{
  const tmp = mkdtempSync(join(tmpdir(), 'tna-adpos-'));
  const home = join(tmp, 'home');
  const proj = join(tmp, 'proj');
  mkdirSync(home, { recursive: true });
  mkdirSync(join(proj, '.devin'), { recursive: true });
  mkdirSync(join(proj, '.opencode'), { recursive: true });
  writeFileSync(join(proj, 'AGENTS.md'), '# fixture project\n');
  writeFileSync(join(proj, '.gitignore'), '.trust/\n');
  // Claude presence, mirroring the owner machine exactly (measured 2026-12-15):
  // a STALE plugin install delivered through the public marketplace channel —
  // same version directory as canonical (the dev tree is pre-release, so the
  // version number cannot distinguish them) but bytes that have drifted behind
  // the dev tree, registered as trust-no-agent@trust-no-agent and enabled.
  // The installer pass under test must converge this to currency — uninstall
  // the stale entry, synthesize the local marketplace, install through the CLI
  // — never leave the drift in place, never double-install.
  {
    const version = JSON.parse(readFileSync(join(ROOT, 'plugin', 'plugin.json'), 'utf8')).version;
    const stalePath = join(home, '.claude', 'plugins', 'cache', 'trust-no-agent', 'trust-no-agent', version);
    cpSync(join(ROOT, 'plugin'), stalePath, { recursive: true });
    // The measured owner-machine drift shape: files the dev tree carries are
    // absent (byte-verification.mjs did not exist at 1.1.3) and files both
    // carry have drifted content.
    writeFileSync(join(stalePath, 'scripts', 'gate-hook.mjs'), '// stale 1.1.3-era bytes — drifted behind the dev tree\n');
    rmSync(join(stalePath, 'scripts', 'byte-verification.mjs'));
    mkdirSync(join(home, '.claude', 'plugins'), { recursive: true });
    writeFileSync(join(home, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({
      version: 2,
      plugins: {
        'trust-no-agent@trust-no-agent': [{ scope: 'user', installPath: stalePath, version }],
      },
    }, null, 2) + '\n');
    writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({
      theme: 'adopter-owned',
      enabledPlugins: { 'trust-no-agent@trust-no-agent': true },
    }, null, 2) + '\n');
  }
  installCodexFixture(home);
  // Droid presence, the T06-honest shape: independent evidence a real adopter
  // machine carries — a .factory dir with non-TNA content of its own — plus the
  // CLI resolvable on PATH (the shim in fixtures, the real binary in the wild).
  mkdirSync(join(home, '.factory'), { recursive: true });
  writeFileSync(join(home, '.factory', 'settings.json'), JSON.stringify({ theme: 'adopter-owned' }) + '\n');
  // The measured owner-machine shape (2026-12-24): a stale registry entry that
  // `marketplace list` does not report, left behind by an earlier install.
  const staleRegistry = join(home, '.factory', 'plugins', 'known_marketplaces', 'trust-no-agent-stale1234567.json');
  mkdirSync(join(home, '.factory', 'plugins', 'known_marketplaces'), { recursive: true });
  writeFileSync(staleRegistry, JSON.stringify({ source: join(tmp, 'marketplace-that-moved') }) + '\n');
  const shimBin = join(tmp, 'bin');
  plantDroidShim(shimBin);
  plantClaudeShim(shimBin);
  // Independent opencode presence evidence, the T06-honest shape: a real adopter
  // has their own non-TNA opencode config — wiring-only presence is circular
  // residue by design and correctly prints no matrix row at all.
  mkdirSync(join(home, '.config', 'opencode'), { recursive: true });
  writeFileSync(join(home, '.config', 'opencode', 'opencode.json'), JSON.stringify({ theme: 'adopter-owned', model: 'fixture/model' }) + '\n');
  const cache = join(tmp, 'cache');
  cpSync(join(ROOT, 'plugin'), cache, { recursive: true });

  // The install runs with the shim dir FIRST on PATH — fixture droid wins over
  // any real binary, and detection exercises the same resolution path the wild
  // uses (a shim never planted on PATH proves nothing about PATH resolution).
  const install = run(process.execPath, [join(cache, '.agents', 'skills', 'setup-tna', 'scripts', 'onboarding.mjs'), '--yes'], {
    cwd: proj, home, extraEnv: { PATH: [shimBin, process.env.PATH ?? ''].join(delimiter) },
  });
  // The doctor inspection runs with the same PATH composition: detection at
  // inspection time must resolve exactly what install time resolved.

  check('C1 control install exits 0', install.code === 0, install.out.slice(-300));

  const userRuntimeDoctor = join(home, '.tna', 'plugin', 'scripts', 'doctor.mjs');
  check('C2 control the user-runtime position carries a doctor copy', existsSync(userRuntimeDoctor));
  const doctor = run(process.execPath, [userRuntimeDoctor], { cwd: proj, home, extraEnv: { PATH: [shimBin, process.env.PATH ?? ''].join(delimiter) } });
  const rows = matrixRows(doctor.out);
  // Doctor exits non-zero while any installation gap exists — the gap IS the
  // failure these witnesses measure, so the control is matrix output presence,
  // never the exit code.
  check('C3 control user-runtime doctor produces matrix output', Object.keys(rows).length >= 3, JSON.stringify(rows));

  check('C4 control devin verifies full from the adopter position', rows.devin === 'full', JSON.stringify(rows));

  const claudeBlockStart = doctor.out.indexOf('  claude: installation readiness');
  const claudeBlockRest = claudeBlockStart === -1 ? '' : doctor.out.slice(claudeBlockStart);
  const claudeBlockEnd = claudeBlockRest.search(/\n  \w+: installation readiness/);
  const claudeBlock = claudeBlockStart === -1 ? '(no claude block)' : (claudeBlockEnd === -1 ? claudeBlockRest : claudeBlockRest.slice(0, claudeBlockEnd)).slice(0, 900);
  check('W1 claude byte currency verifies full from the adopter position', rows.claude === 'full',
    `rows.claude=${rows.claude} unverified=${unverifiedCount(doctor.out, 'claude')}\n${claudeBlock}`);
  check('W1b claude mandatory output-trim layer grades active from the adopter position',
    /output-trim: active/.test(readinessBlock(doctor.out, 'claude')), readinessBlock(doctor.out, 'claude').slice(0, 500));
  check('W2 opencode byte currency verifies full from the adopter position', rows.opencode === 'full',
    `rows.opencode=${rows.opencode} unverified=${unverifiedCount(doctor.out, 'opencode')}`);
  check('W3 codex byte currency verifies full from the adopter position', rows.codex === 'full',
    `rows.codex=${rows.codex} unverified=${unverifiedCount(doctor.out, 'codex')}`);
  check('W3b codex mandatory output-trim layer grades active from the adopter position',
    /output-trim: active/.test(readinessBlock(doctor.out, 'codex')), readinessBlock(doctor.out, 'codex').slice(0, 500));

  check('W4 droid installation produces a matrix row at all (T06 presence honesty)',
    'droid' in rows, `rows=${JSON.stringify(rows)} — no droid row: either phantom-honest absence or missing adapter`);
  check('W5 droid byte currency verifies full from the adopter position', rows.droid === 'full',
    `rows.droid=${rows.droid} unverified=${unverifiedCount(doctor.out, 'droid')}`);
  check('W5b droid mandatory output-trim layer grades active from the adopter position',
    /output-trim: active/.test(readinessBlock(doctor.out, 'droid')), readinessBlock(doctor.out, 'droid').slice(0, 500));
  check('W5a the installer heals a stale known_marketplaces entry instead of failing on it',
    !existsSync(staleRegistry), `stale registry entry survived: ${staleRegistry}`);

  // Measured on the live binary 2026-12-15: droid parses EVERY top-level key of
  // hooks.json as an event name — a documentation 'description' key is rejected
  // with "Hook event is not supported" and the entry ignored. The manifest may
  // carry event keys only.
  const DROID_EVENTS = new Set(['PreToolUse', 'PostToolUse', 'Notification', 'UserPromptSubmit', 'Stop', 'SubagentStop', 'PreCompact', 'SessionStart', 'SessionEnd']);
  const manifestKeys = Object.keys(JSON.parse(readFileSync(join(ROOT, 'plugin', 'hooks', 'droid.hooks.json'), 'utf8')));
  const alienKeys = manifestKeys.filter((k) => !DROID_EVENTS.has(k));
  check('W6 droid manifest carries event keys only (droid rejects any other top-level key)',
    alienKeys.length === 0, `alien keys: ${alienKeys.join(', ')}`);

  // W7 — the dev-position consistency witness (measured live on the owner
  // machine 2026-12-15): when canonical DOES resolve beside the inspector —
  // the dev checkout, the packaged cache root — the direct tree comparison
  // runs against raw canonical, where the droid cache diverges BY DESIGN (the
  // hooks variant transformation plus the CLI's manifest transposition). The
  // byteCurrencyState short-circuit (drift is not unverified) then never
  // consults the verification record, and the layer reads missing in exactly
  // the positions with the most information — the inverse of honesty. The
  // verdict must be position-independent: active here too, anchored at the
  // marketplace payload the CLI actually consumed.
  const devLayer = spawnSync(process.execPath, ['-e', `
    import(${JSON.stringify(join(ROOT, 'scripts', 'plugin-readiness.mjs'))}).then((m) => {
      const r = m.pluginHarnessLayerState('veto', 'droid', ${JSON.stringify(join(ROOT))}, ${JSON.stringify(join(ROOT))});
      console.log(JSON.stringify(r));
    });
  `], {
    env: { ...process.env, HOME: home, USERPROFILE: home, APPDATA: home },
    encoding: 'utf8',
  });
  let layer = {};
  try { layer = JSON.parse(String(devLayer.stdout).trim().split('\n').pop()); } catch { /* reported below */ }
  check('W7 droid layer verdict is position-independent — active from the dev position too (transformation-aware anchor)',
    layer.state === 'active', `state=${layer.state} reason=${String(layer.reason || '').slice(0, 160)}`);

  // W8 — the single-installation invariant for claude (T-D). Two enabled
  // trust-no-agent registrations mean every hook fires twice — enforcement
  // noise at best, double-consumed one-shot approvals at worst. After the
  // installer pass converges the machine, exactly ONE trust-no-agent@*
  // registration may exist, it must be the installer-driven local-marketplace
  // one, and the stale public-channel entry must be gone — enablement keys
  // included.
  {
    const registry = JSON.parse(readFileSync(join(home, '.claude', 'plugins', 'installed_plugins.json'), 'utf8'));
    const ids = Object.keys(registry.plugins ?? {}).filter((k) => k.startsWith('trust-no-agent@'));
    const settings = JSON.parse(readFileSync(join(home, '.claude', 'settings.json'), 'utf8'));
    const enabledIds = Object.keys(settings.enabledPlugins ?? {}).filter((k) => k.startsWith('trust-no-agent@'));
    check('W8 exactly one claude registration, the installer-driven local one — no stale entry, no double hooks',
      ids.length === 1 && ids[0] === 'trust-no-agent@trust-no-agent-local'
        && enabledIds.length === 1 && enabledIds[0] === 'trust-no-agent@trust-no-agent-local',
      `registered=${JSON.stringify(ids)} enabled=${JSON.stringify(enabledIds)}`);
  }

  // W9 — refresh heals a pre-mandatory-layer droid plugin (cache and
  // marketplace manifests without the output-trim wrapper). Refresh synthesizes
  // the marketplace payload from canonical and reinstalls through the CLI shim.
  {
    const readDroidCache = () => {
      const dir = join(home, '.factory', 'plugins', 'installed_plugins');
      const file = readdirSync(dir).find((f) => f.endsWith('.json'));
      return { dir, registry: JSON.parse(readFileSync(join(dir, file), 'utf8')) };
    };
    const before = readDroidCache();
    const cacheHook = join(before.registry.entry.installPath, 'hooks', 'hooks.json');
    const mktHook = join(home, '.tna', 'marketplaces', 'trust-no-agent', 'payload', 'hooks', 'hooks.json');
    for (const file of [cacheHook, mktHook]) {
      const doc = JSON.parse(readFileSync(file, 'utf8'));
      doc.PreToolUse = doc.PreToolUse.map((g) => ({ ...g, hooks: (g.hooks ?? []).filter((h) => !/output-trim\.mjs/.test(String(h.command ?? ''))) }));
      writeFileSync(file, JSON.stringify(doc));
    }
    const staleCheck = run(process.execPath, [join(cache, '.agents', 'skills', 'setup-tna', 'scripts', 'onboarding.mjs'), '--refresh'], {
      cwd: proj, home, extraEnv: { PATH: [shimBin, process.env.PATH ?? ''].join(delimiter) },
    });
    const after = readDroidCache();
    const healedHook = join(after.registry.entry.installPath, 'hooks', 'hooks.json');
    const healed = existsSync(healedHook) ? readFileSync(healedHook, 'utf8') : '';
    check('W9 --refresh restores the output-trim wrapper in the droid plugin cache',
      staleCheck.code === 0 && /output-trim\.mjs/.test(healed),
      `code=${staleCheck.code} hook=${healed.slice(0, 240)} out=${staleCheck.out.slice(-240)}`);
    const healedDoctor = run(process.execPath, [userRuntimeDoctor], { cwd: proj, home, extraEnv: { PATH: [shimBin, process.env.PATH ?? ''].join(delimiter) } });
    check('W9b refreshed droid still grades installation readiness full with output-trim active',
      /droid: installation readiness full/.test(healedDoctor.out) && /output-trim: active/.test(readinessBlock(healedDoctor.out, 'droid')),
      readinessBlock(healedDoctor.out, 'droid').slice(0, 500));
  }
}

console.log(failures ? `\n${failures} FAIL` : '\nALL PASS');
process.exit(failures ? 1 : 0);
