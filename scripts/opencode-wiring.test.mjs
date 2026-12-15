#!/usr/bin/env node
/**
 * OpenCode wiring boundary: canonical ownership and setup prevention.
 * Run: node scripts/opencode-wiring.test.mjs
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { baseFixture, runOnboarding, withHome } from './test-fixtures/readiness.mjs';
import { installOpenCodeFixture } from './test-fixtures/harness-matrix.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const { detectHarnessFamilies, inspectLayerReadiness } = await import('./onboarding.mjs');

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

function rowsFor(fx) {
  return withHome(fx.home, () => inspectLayerReadiness({ cwd: fx.dir, harness: 'opencode' }));
}

function runDoctor(fx) {
  const r = spawnSync(process.execPath, [join(HERE, 'doctor.mjs')], {
    cwd: fx.dir, encoding: 'utf8', timeout: 120000,
    env: { ...process.env, HOME: fx.home, USERPROFILE: fx.home, APPDATA: fx.home, CLAUDE_PLUGIN_ROOT: '' },
  });
  return `${r.stdout ?? ''}${r.stderr ?? ''}`;
}


// ---- OW0. Root OpenCode config is project evidence for onboarding too ----
{
  const fx = baseFixture('tna-ow-config-only-detection-', (dir) => {
    writeFileSync(join(dir, 'opencode.json'), '{}\n');
  });
  check('OW0 root opencode.json makes onboarding treat the tree as an OpenCode project',
    detectHarnessFamilies(fx.dir).includes('opencode'), JSON.stringify(detectHarnessFamilies(fx.dir)));
  rmSync(fx.dir, { recursive: true, force: true });
}

// ---- OW1/OW2. Auto-discovery is canonical, but auto+explicit is duplicate wiring ----
{
  const fx = baseFixture('tna-ow-auto-only-', (dir) => {
    writeFileSync(join(dir, 'opencode.json'), '{}\n');
  });
  installOpenCodeFixture(ROOT, fx);
  const floor = rowsFor(fx).find((row) => row.key === 'floor');
  check('OW1 auto-discovery-only OpenCode wiring remains active', floor?.state === 'active', JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}

// ---- OW-Shim. F10/F9 loadability: a bare plugin DIRECTORY is not discovery (measured 2026-12-15)
{
  const fx = baseFixture('tna-ow-dir-no-shim-', (dir) => {
    writeFileSync(join(dir, 'opencode.json'), '{}\n');
  });
  installOpenCodeFixture(ROOT, fx);
  // The real install writes the discovery shim next to the dir — the fixture
  // mirrors a BROKEN install here: directory present, shim absent. On the
  // stable 1.19.x line opencode autodiscovers only direct .js/.ts files one
  // level inside .opencode/plugins/ — a bare directory loads nothing, so a
  // readiness verdict of active here is the phantom F10 names.
  rmSync(join(fx.dir, '.opencode', 'plugins', 'tna-gate.js'), { force: true });
  const floor = rowsFor(fx).find((row) => row.key === 'floor');
  check('OWS1 bare plugin directory without the discovery shim is NOT readiness-active',
    floor?.state !== 'active', JSON.stringify(floor));
  check('OWS2 the degraded verdict names the discovery shim as the missing piece',
    /tna-gate\.js|shim/i.test(String(floor?.reason ?? '')), JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}

{
  const fx = baseFixture('tna-ow-dir-with-shim-', (dir) => {
    writeFileSync(join(dir, 'opencode.json'), '{}\n');
  });
  installOpenCodeFixture(ROOT, fx);
  writeFileSync(join(fx.dir, '.opencode', 'plugins', 'tna-gate.js'),
    "export { default } from './tna-gate/index.js';\n");
  const floor = rowsFor(fx).find((row) => row.key === 'floor');
  check('OWS3 directory + discovery shim IS readiness-active (the real install shape)',
    floor?.state === 'active', JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}

{
  const fx = baseFixture('tna-ow-auto-plus-explicit-', (dir) => {
    writeFileSync(join(dir, 'opencode.json'), JSON.stringify({ plugins: ['./.opencode/plugins/tna-gate'] }, null, 2) + '\n');
  });
  installOpenCodeFixture(ROOT, fx);
  const rows = rowsFor(fx);
  const floor = rows.find((row) => row.key === 'floor');
  check('OW2 auto-discovery plus explicit registration is exact duplicate wiring',
    floor?.state === 'duplicate' && /duplicate/i.test(floor?.reason ?? ''), JSON.stringify(floor));
  const out = runDoctor(fx);
  check('OW2 doctor reports the duplicate registration instead of a correct active install',
    /duplicate/i.test(out) && !/opencode:\s*installation readiness full/i.test(out),
    out.split('\n').filter((l) => /opencode|duplicate|installation readiness/.test(l)).join(' | ').slice(-1400));
  rmSync(fx.dir, { recursive: true, force: true });
}


// ---- OW3. Setup must not create a duplicate when explicit wiring already exists ----
{
  const fx = baseFixture('tna-ow-explicit-setup-', (dir) => {
    const external = join(dir, 'plugins', 'tna-gate');
    mkdirSync(external, { recursive: true });
    cpSync(join(ROOT, '.opencode', 'plugins', 'tna-gate'), external, { recursive: true });
    writeFileSync(join(dir, 'opencode.json'), JSON.stringify({ plugins: ['./plugins/tna-gate'] }, null, 2) + '\n');
  });
  const install = runOnboarding(fx);
  const out = `${install.stdout ?? ''}${install.stderr ?? ''}`;
  check('OW3 setup skips canonical auto-discovery copy when explicit OpenCode wiring exists',
    install.status === 0 && !existsSync(join(fx.dir, '.opencode', 'plugins', 'tna-gate', 'index.js')) && /explicit|skip|duplicate/i.test(out),
    `status=${install.status} out=${out.slice(-800)}`);
  rmSync(fx.dir, { recursive: true, force: true });
}


// ---- OW4/OW5. TNA identity comes from payload content, not the adopter's directory name ----
{
  const fx = baseFixture('tna-ow-explicit-arbitrary-', (dir) => {
    const external = join(dir, 'vendor', 'gate');
    mkdirSync(external, { recursive: true });
    cpSync(join(ROOT, '.opencode', 'plugins', 'tna-gate'), external, { recursive: true });
    writeFileSync(join(dir, 'opencode.json'), JSON.stringify({ plugins: ['./vendor/gate'] }, null, 2) + '\n');
  });
  const floor = rowsFor(fx).find((row) => row.key === 'floor');
  check('OW4 sole explicit registration outside auto-discovery is canonical when byte-current',
    floor?.state === 'active', JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}

{
  const fx = baseFixture('tna-ow-arbitrary-duplicate-', (dir) => {
    const external = join(dir, 'vendor', 'gate');
    mkdirSync(external, { recursive: true });
    cpSync(join(ROOT, '.opencode', 'plugins', 'tna-gate'), external, { recursive: true });
    writeFileSync(join(dir, 'opencode.json'), JSON.stringify({ plugins: ['./vendor/gate'] }, null, 2) + '\n');
  });
  installOpenCodeFixture(ROOT, fx);
  const floor = rowsFor(fx).find((row) => row.key === 'floor');
  check('OW5 auto-discovery plus an arbitrarily named explicit TNA copy is duplicate wiring',
    floor?.state === 'duplicate', JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}


// ---- OW23. OpenCode family membership, not only primary-harness status, gates the plugin install ----
{
  const fx = baseFixture('tna-ow-multi-harness-', (dir) => {
    writeFileSync(join(dir, 'opencode.json'), '{}\n');
    mkdirSync(join(dir, '.pi'), { recursive: true });
    writeFileSync(join(dir, '.pi', 'settings.json'), '{}\n');
  });
  const install = runOnboarding(fx);
  check('OW23 setup installs the OpenCode veto when opencode config is present in a multi-harness tree',
    install.status === 0 && existsSync(join(fx.dir, '.opencode', 'plugins', 'tna-gate', 'index.js')),
    `status=${install.status} out=${`${install.stdout ?? ''}${install.stderr ?? ''}`.slice(-800)}`);
  rmSync(fx.dir, { recursive: true, force: true });
}


// ---- OW28. Setup must not add a third copy when foreign auto-discovery is already duplicated ----
{
  const fx = baseFixture('tna-ow-foreign-duplicate-setup-', (dir) => {
    writeFileSync(join(dir, 'opencode.json'), '{}\n');
  });
  for (const target of [
    join(fx.home, '.opencode', 'plugins', 'tna-gate'),
    join(fx.dir, '.opencode', 'plugin', 'tna-gate'),
  ]) {
    mkdirSync(target, { recursive: true });
    cpSync(join(ROOT, '.opencode', 'plugins', 'tna-gate'), target, { recursive: true });
  }
  const install = runOnboarding(fx);
  const out = `${install.stdout ?? ''}${install.stderr ?? ''}`;
  check('OW28 setup skips canonical copy when foreign auto-discovery is already duplicated',
    install.status === 0 && !existsSync(join(fx.dir, '.opencode', 'plugins', 'tna-gate', 'index.js')) && /duplicate/i.test(out),
    `status=${install.status} out=${out.slice(-1000)}`);
  rmSync(fx.dir, { recursive: true, force: true });
}


// ---- OW33. Ancestor .opencode auto-discovery is real foreign wiring for a nested project ----
{
  const outer = baseFixture('tna-ow-ancestor-auto-', () => {});
  const project = join(outer.dir, 'packages', 'app');
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, 'AGENTS.md'), '# nested project\n');
  writeFileSync(join(project, '.gitignore'), '.trust/\n');
  writeFileSync(join(project, 'opencode.json'), '{}\n');
  mkdirSync(join(outer.dir, '.opencode', 'plugins'), { recursive: true });
  cpSync(join(ROOT, '.opencode', 'plugins', 'tna-gate'), join(outer.dir, '.opencode', 'plugins', 'tna-gate'), { recursive: true });
  const nestedFx = { dir: project, home: outer.home };
  const install = runOnboarding(nestedFx);
  const out = `${install.stdout ?? ''}${install.stderr ?? ''}`;
  check('OW33 setup skips canonical copy when an ancestor .opencode plugin already auto-loads TNA',
    install.status === 0 && !existsSync(join(project, '.opencode', 'plugins', 'tna-gate', 'index.js')) && /ancestor/i.test(out) && !/global auto-discovery/i.test(out),
    `status=${install.status} out=${out.slice(-1000)}`);
  rmSync(outer.dir, { recursive: true, force: true });
}


// ---- OW41. Project-controlled wiring text cannot forge onboarding output lines ----
{
  const fx = baseFixture('tna-ow-output-injection-', (dir) => {
    writeFileSync(join(dir, 'opencode.json'), JSON.stringify({ plugins: ['trust-no-agent\nFORGED-LINE\u001b[31m'] }, null, 2) + '\n');
  });
  const install = runOnboarding(fx);
  const out = `${install.stdout ?? ''}${install.stderr ?? ''}`;
  check('OW41 OpenCode skip output sanitizes control characters from project config',
    install.status === 0 && !out.includes('\nFORGED-LINE') && !/[\u001b\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/.test(out),
    JSON.stringify(out.slice(-900)));
  rmSync(fx.dir, { recursive: true, force: true });
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
