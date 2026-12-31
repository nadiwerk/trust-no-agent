#!/usr/bin/env node
/**
 * OpenCode config shapes, global ownership, and documentation boundary.
 * Run: node scripts/opencode-wiring-config.test.mjs
 */
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { baseFixture, runOnboarding, withHome } from './test-fixtures/readiness.mjs';
import { installOpenCodeFixture } from './test-fixtures/harness-matrix.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const { inspectLayerReadiness } = await import('./onboarding.mjs');

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

function rowsFor(fx) {
  return withHome(fx.home, () => inspectLayerReadiness({ cwd: fx.dir, harness: 'opencode' }));
}

// ---- OW6-OW9. Registration forms and config layers are read literally ----
function explicitCopyFixture(prefix, configName, configText) {
  return baseFixture(prefix, (dir) => {
    const external = join(dir, 'vendor', 'gate');
    mkdirSync(external, { recursive: true });
    cpSync(join(ROOT, '.opencode', 'plugins', 'tna-gate'), external, { recursive: true });
    writeFileSync(join(dir, configName), configText);
  });
}

{
  const fx = explicitCopyFixture('tna-ow-exact-duplicates-', 'opencode.json', JSON.stringify({ plugins: ['./vendor/gate', './vendor/gate'] }, null, 2) + '\n');
  const floor = rowsFor(fx).find((row) => row.key === 'floor');
  check('OW6 repeated identical explicit entries are duplicate wiring, not a harmless no-op',
    floor?.state === 'duplicate', JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}

{
  const fx = explicitCopyFixture('tna-ow-jsonc-', 'opencode.jsonc', '// operator comment\n{"plugins":["./vendor/gate",],}\n');
  const floor = rowsFor(fx).find((row) => row.key === 'floor');
  check('OW7 JSONC comments and trailing commas in explicit wiring are understood',
    floor?.state === 'active', JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}

{
  const fx = explicitCopyFixture('tna-ow-legacy-', 'opencode.json', JSON.stringify({ plugin: ['./vendor/gate'] }, null, 2) + '\n');
  const floor = rowsFor(fx).find((row) => row.key === 'floor');
  check('OW8 legacy singular `plugin` registration is inspected for v2.0.x compatibility',
    floor?.state === 'active', JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}

{
  const fx = baseFixture('tna-ow-global-explicit-', (dir) => {
    writeFileSync(join(dir, 'opencode.json'), '{}\n');
  });
  installOpenCodeFixture(ROOT, fx);
  const globalConfig = join(fx.home, '.config', 'opencode');
  mkdirSync(globalConfig, { recursive: true });
  writeFileSync(join(globalConfig, 'opencode.json'), JSON.stringify({ plugins: ['trust-no-agent'] }, null, 2) + '\n');
  // Simulate a polluted host (GitHub's ubuntu runner sets XDG_CONFIG_HOME):
  // the fixture's $HOME/.config registration must win over the ambient root.
  const oldXdg = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = join(fx.dir, 'host-xdg');
  try {
    const floor = rowsFor(fx).find((row) => row.key === 'floor');
    check('OW9 project auto-discovery plus global explicit registration is duplicate wiring',
      floor?.state === 'duplicate', JSON.stringify(floor));
  } finally {
    if (oldXdg === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = oldXdg;
  }
  rmSync(fx.dir, { recursive: true, force: true });
}


// ---- OW10. Explicit file targets are skipped by OpenCode, so they are unregistered ----
{
  const fx = baseFixture('tna-ow-file-target-', (dir) => {
    const vendor = join(dir, 'vendor');
    mkdirSync(vendor, { recursive: true });
    cpSync(join(ROOT, '.opencode', 'plugins', 'tna-gate', 'index.js'), join(vendor, 'index.js'));
    writeFileSync(join(dir, 'opencode.json'), JSON.stringify({ plugins: ['./vendor/index.js'] }, null, 2) + '\n');
  });
  const floor = rowsFor(fx).find((row) => row.key === 'floor');
  check('OW10 explicit local file registration is unregistered because OpenCode only loads directories',
    floor?.state === 'unregistered' && /directories|file/i.test(floor?.reason ?? ''), JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}


// ---- OW11/OW12. OpenCode plugin control entries are ordered ----
{
  const fx = explicitCopyFixture('tna-ow-disabled-', 'opencode.json', JSON.stringify({ plugins: ['./vendor/gate', '-*'] }, null, 2) + '\n');
  const floor = rowsFor(fx).find((row) => row.key === 'floor');
  check('OW11 a later wildcard disable makes explicit wiring declined, not active',
    floor?.state === 'declined' && /disable|declined/i.test(floor?.reason ?? ''), JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}

{
  const fx = explicitCopyFixture('tna-ow-reenabled-', 'opencode.json', JSON.stringify({ plugins: ['-*', './vendor/gate'] }, null, 2) + '\n');
  const floor = rowsFor(fx).find((row) => row.key === 'floor');
  check('OW12 a later positive explicit registration reloads/re-enables after wildcard disable',
    floor?.state === 'active', JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}


// ---- OW13/OW14. Versioned entry shapes: legacy tuple and modern object ----
{
  const fx = explicitCopyFixture('tna-ow-legacy-tuple-', 'opencode.json', JSON.stringify({ plugin: [['./vendor/gate', { strict: true }]] }, null, 2) + '\n');
  const floor = rowsFor(fx).find((row) => row.key === 'floor');
  check('OW13 legacy tuple [spec, options] explicit registration is inspected',
    floor?.state === 'active', JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}

{
  const fx = explicitCopyFixture('tna-ow-modern-object-', 'opencode.json', JSON.stringify({ plugins: [{ package: './vendor/gate', options: { strict: true } }] }, null, 2) + '\n');
  const floor = rowsFor(fx).find((row) => row.key === 'floor');
  check('OW14 modern object package entry explicit registration is inspected',
    floor?.state === 'active', JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}


// ---- OW15/OW16. Global OpenCode config roots include XDG and ~/.opencode ----
{
  const fx = baseFixture('tna-ow-xdg-global-', (dir) => {
    writeFileSync(join(dir, 'opencode.json'), '{}\n');
  });
  installOpenCodeFixture(ROOT, fx);
  const xdg = join(fx.dir, 'xdg');
  mkdirSync(join(xdg, 'opencode'), { recursive: true });
  writeFileSync(join(xdg, 'opencode', 'opencode.json'), JSON.stringify({ plugins: ['trust-no-agent'] }, null, 2) + '\n');
  const floor = withHome(fx.home, () => {
    const oldXdg = process.env.XDG_CONFIG_HOME;
    process.env.XDG_CONFIG_HOME = xdg;
    try {
      return inspectLayerReadiness({ cwd: fx.dir, harness: 'opencode' }).find((row) => row.key === 'floor');
    } finally {
      if (oldXdg === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = oldXdg;
    }
  });
  check('OW15 XDG global explicit registration duplicates project auto-discovery',
    floor?.state === 'duplicate', JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}

{
  const fx = baseFixture('tna-ow-home-dot-opencode-', (dir) => {
    writeFileSync(join(dir, 'opencode.json'), '{}\n');
  });
  installOpenCodeFixture(ROOT, fx);
  mkdirSync(join(fx.home, '.opencode'), { recursive: true });
  writeFileSync(join(fx.home, '.opencode', 'opencode.json'), JSON.stringify({ plugins: ['trust-no-agent'] }, null, 2) + '\n');
  const floor = rowsFor(fx).find((row) => row.key === 'floor');
  check('OW16 ~/.opencode global explicit registration duplicates project auto-discovery',
    floor?.state === 'duplicate', JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}


// ---- OW17/OW18. Global auto-discovery is foreign ownership, never invisible ----
{
  const fx = baseFixture('tna-ow-global-auto-only-', (dir) => {
    writeFileSync(join(dir, 'opencode.json'), '{}\n');
  });
  const globalPlugin = join(fx.home, '.opencode', 'plugins', 'tna-gate');
  mkdirSync(globalPlugin, { recursive: true });
  cpSync(join(ROOT, '.opencode', 'plugins', 'tna-gate'), globalPlugin, { recursive: true });
  const floor = rowsFor(fx).find((row) => row.key === 'floor');
  check('OW17 sole global auto-discovery copy is named non-canonical foreign wiring',
    floor?.state === 'unverified' && /global auto|non-canonical|foreign/i.test(floor?.reason ?? ''), JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}

{
  const fx = baseFixture('tna-ow-global-auto-duplicate-', (dir) => {
    writeFileSync(join(dir, 'opencode.json'), '{}\n');
  });
  installOpenCodeFixture(ROOT, fx);
  const globalPlugin = join(fx.home, '.opencode', 'plugins', 'tna-gate');
  mkdirSync(globalPlugin, { recursive: true });
  cpSync(join(ROOT, '.opencode', 'plugins', 'tna-gate'), globalPlugin, { recursive: true });
  const floor = rowsFor(fx).find((row) => row.key === 'floor');
  check('OW18 project auto-discovery plus global auto-discovery is duplicate ownership',
    floor?.state === 'duplicate' && /global auto|duplicate/i.test(floor?.reason ?? ''), JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}


// ---- OW19. Setup migrates an installer-shaped global auto-discovery copy ----
// P1-1 (2026-12-22): OpenCode loads BOTH user and project dirs, so a legacy
// global copy left beside the project-local canonical copy is a second
// approval-consuming registration. Setup moves the installer-shaped global
// copy into a sibling plugins-tna-backup-<date> dir (never deletes) and then
// installs the canonical project-local plugin.
{
  const fx = baseFixture('tna-ow-global-auto-setup-', (dir) => {
    writeFileSync(join(dir, 'opencode.json'), '{}\n');
  });
  const globalPlugin = join(fx.home, '.opencode', 'plugins', 'tna-gate');
  mkdirSync(globalPlugin, { recursive: true });
  cpSync(join(ROOT, '.opencode', 'plugins', 'tna-gate'), globalPlugin, { recursive: true });
  const install = runOnboarding(fx);
  const out = `${install.stdout ?? ''}${install.stderr ?? ''}`;
  const backups = existsSync(join(fx.home, '.opencode'))
    ? readdirSync(join(fx.home, '.opencode')).filter((n) => n.startsWith('plugins-tna-backup-'))
    : [];
  check('OW19 setup moves the installer-shaped global auto-discovery copy to backup, then installs the project copy',
    install.status === 0 && backups.length === 1
      && !existsSync(join(fx.home, '.opencode', 'plugins', 'tna-gate', 'index.js'))
      && existsSync(join(fx.home, '.opencode', backups[0], 'tna-gate', 'index.js'))
      && existsSync(join(fx.dir, '.opencode', 'plugins', 'tna-gate', 'index.js'))
      && /moved .*plugins-tna-backup-/i.test(out),
    `status=${install.status} backups=${JSON.stringify(backups)} out=${out.slice(-1000)}`);
  rmSync(fx.dir, { recursive: true, force: true });
}


// ---- OW20/OW21. Legacy singular project auto-discovery is foreign ownership too ----
{
  const fx = baseFixture('tna-ow-singular-auto-only-', (dir) => {
    writeFileSync(join(dir, 'opencode.json'), '{}\n');
  });
  const legacyPlugin = join(fx.dir, '.opencode', 'plugin', 'tna-gate');
  mkdirSync(legacyPlugin, { recursive: true });
  cpSync(join(ROOT, '.opencode', 'plugins', 'tna-gate'), legacyPlugin, { recursive: true });
  const floor = rowsFor(fx).find((row) => row.key === 'floor');
  check('OW20 sole legacy singular project auto-discovery copy is named non-canonical',
    floor?.state === 'unverified' && /legacy singular|non-canonical|foreign/i.test(floor?.reason ?? ''), JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}

{
  const fx = baseFixture('tna-ow-singular-auto-duplicate-', (dir) => {
    writeFileSync(join(dir, 'opencode.json'), '{}\n');
  });
  installOpenCodeFixture(ROOT, fx);
  const legacyPlugin = join(fx.dir, '.opencode', 'plugin', 'tna-gate');
  mkdirSync(legacyPlugin, { recursive: true });
  cpSync(join(ROOT, '.opencode', 'plugins', 'tna-gate'), legacyPlugin, { recursive: true });
  const floor = rowsFor(fx).find((row) => row.key === 'floor');
  check('OW21 canonical plural plus legacy singular project auto-discovery is duplicate ownership',
    floor?.state === 'duplicate', JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}


// ---- OW22. The wiring boundary is documented, not only encoded ----
{
  const installDoc = readFileSync(join(ROOT, 'docs', 'installation.md'), 'utf8');
  const wiringDoc = readFileSync(join(ROOT, 'docs', 'opencode-wiring.md'), 'utf8');
  check('OW22 docs name canonical auto-discovery, explicit-only outside auto-discovery, and duplicate prevention',
    /project-local auto-discovery is canonical/i.test(wiringDoc)
      && /explicit registration\s+is canonical only/i.test(wiringDoc)
      && /skip|never create|duplicate/i.test(wiringDoc)
      && /opencode-wiring\.md/.test(installDoc),
    'missing OpenCode wiring boundary language or installation link');
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
