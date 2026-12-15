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
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT, installClaudeFixture, installCodexFixture } from './test-fixtures/readiness.mjs';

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
  const reg = read(registryFile, {});
  reg[basename(src)] = { source: src };
  write(registryFile, reg);
  console.log('Successfully added marketplace: ' + basename(src));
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
  const shimPath = join(binDir, 'droid');
  writeFileSync(shimPath, shim);
  chmodSync(shimPath, 0o755);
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
  installClaudeFixture(home);
  installCodexFixture(home);
  // Droid presence, the T06-honest shape: independent evidence a real adopter
  // machine carries — a .factory dir with non-TNA content of its own — plus the
  // CLI resolvable on PATH (the shim in fixtures, the real binary in the wild).
  mkdirSync(join(home, '.factory'), { recursive: true });
  writeFileSync(join(home, '.factory', 'settings.json'), JSON.stringify({ theme: 'adopter-owned' }) + '\n');
  const shimBin = join(tmp, 'bin');
  plantDroidShim(shimBin);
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
    cwd: proj, home, extraEnv: { PATH: `${shimBin}:${process.env.PATH ?? ''}` },
  });
  // The doctor inspection runs with the same PATH composition: detection at
  // inspection time must resolve exactly what install time resolved.

  check('C1 control install exits 0', install.code === 0, install.out.slice(-300));

  const userRuntimeDoctor = join(home, '.tna', 'plugin', 'scripts', 'doctor.mjs');
  check('C2 control the user-runtime position carries a doctor copy', existsSync(userRuntimeDoctor));
  const doctor = run(process.execPath, [userRuntimeDoctor], { cwd: proj, home, extraEnv: { PATH: `${shimBin}:${process.env.PATH ?? ''}` } });
  const rows = matrixRows(doctor.out);
  // Doctor exits non-zero while any installation gap exists — the gap IS the
  // failure these witnesses measure, so the control is matrix output presence,
  // never the exit code.
  check('C3 control user-runtime doctor produces matrix output', Object.keys(rows).length >= 3, JSON.stringify(rows));

  check('C4 control devin verifies full from the adopter position', rows.devin === 'full', JSON.stringify(rows));

  check('W1 claude byte currency verifies full from the adopter position', rows.claude === 'full',
    `rows.claude=${rows.claude} unverified=${unverifiedCount(doctor.out, 'claude')}`);
  check('W2 opencode byte currency verifies full from the adopter position', rows.opencode === 'full',
    `rows.opencode=${rows.opencode} unverified=${unverifiedCount(doctor.out, 'opencode')}`);
  check('W3 codex byte currency verifies full from the adopter position', rows.codex === 'full',
    `rows.codex=${rows.codex} unverified=${unverifiedCount(doctor.out, 'codex')}`);

  check('W4 droid installation produces a matrix row at all (T06 presence honesty)',
    'droid' in rows, `rows=${JSON.stringify(rows)} — no droid row: either phantom-honest absence or missing adapter`);
  check('W5 droid byte currency verifies full from the adopter position', rows.droid === 'full',
    `rows.droid=${rows.droid} unverified=${unverifiedCount(doctor.out, 'droid')}`);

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
}

console.log(failures ? `\n${failures} FAIL` : '\nALL PASS');
process.exit(failures ? 1 : 0);
