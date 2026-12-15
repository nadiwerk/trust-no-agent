#!/usr/bin/env node
/**
 * OpenCode config precedence, ancestor/custom discovery, and terminal boundary.
 * Run: node scripts/opencode-wiring-precedence.test.mjs
 */
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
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


// ---- OW24/OW25. Direct files inside auto-discovery roots are foreign wiring ----
{
  const fx = baseFixture('tna-ow-direct-file-only-', (dir) => {
    writeFileSync(join(dir, 'opencode.json'), '{}\n');
  });
  const pluginDir = join(fx.dir, '.opencode', 'plugins');
  mkdirSync(pluginDir, { recursive: true });
  cpSync(join(ROOT, '.opencode', 'plugins', 'tna-gate', 'index.js'), join(pluginDir, 'tna-gate.js'));
  const floor = rowsFor(fx).find((row) => row.key === 'floor');
  check('OW24 sole direct-file auto-discovery copy is named non-canonical foreign wiring',
    floor?.state === 'unverified' && /direct file|non-canonical|foreign/i.test(floor?.reason ?? ''), JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}

{
  const fx = baseFixture('tna-ow-direct-file-duplicate-', (dir) => {
    writeFileSync(join(dir, 'opencode.json'), '{}\n');
  });
  installOpenCodeFixture(ROOT, fx);
  cpSync(join(ROOT, '.opencode', 'plugins', 'tna-gate', 'index.js'), join(fx.dir, '.opencode', 'plugins', 'tna-gate.js'));
  const floor = rowsFor(fx).find((row) => row.key === 'floor');
  // Doctrine correction (F9/F10, measured 2026-12-15): on the stable line the
  // direct file is the ONLY thing opencode discovers — the directory never
  // loads without a thin shim. A full-copy file at the shim path therefore is
  // not a second executing gate (no duplicate execution is possible); it is
  // foreign/corrupted ownership that has displaced the canonical shim — the
  // inert-directory residue beside it changes nothing. The honest verdict is
  // the non-canonical-foreign naming, not duplicate.
  check('OW25 full copy displacing the shim is named non-canonical foreign ownership',
    floor?.state === 'unverified' && /foreign|non-canonical/i.test(floor?.reason ?? ''), JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}


// ---- OW26/OW27. A bare plugin id is a control entry when the plugin is already loaded ----
{
  const fx = baseFixture('tna-ow-id-control-', (dir) => {
    writeFileSync(join(dir, 'opencode.json'), JSON.stringify({ plugins: ['tna-gate'] }, null, 2) + '\n');
  });
  installOpenCodeFixture(ROOT, fx);
  const floor = rowsFor(fx).find((row) => row.key === 'floor');
  check('OW26 bare tna-gate beside auto-discovery is a re-enable/control entry, not duplicate registration',
    floor?.state === 'active', JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}

{
  const fx = baseFixture('tna-ow-id-reenable-', (dir) => {
    writeFileSync(join(dir, 'opencode.json'), JSON.stringify({ plugins: ['-*', 'tna-gate'] }, null, 2) + '\n');
  });
  installOpenCodeFixture(ROOT, fx);
  const floor = rowsFor(fx).find((row) => row.key === 'floor');
  check('OW27 a later bare tna-gate re-enables auto-discovery after wildcard disable',
    floor?.state === 'active', JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}


// ---- OW29. JSONC string scanning honors escaped quotes before treating // as a comment ----
{
  const fx = baseFixture('tna-ow-jsonc-escaped-quote-', (dir) => {
    writeFileSync(join(dir, 'opencode.json'), '{"note":"escaped \\" then // is still string data","plugins":["./vendor/gate"]}\n');
  });
  const vendor = join(fx.dir, 'vendor', 'gate');
  mkdirSync(vendor, { recursive: true });
  cpSync(join(ROOT, '.opencode', 'plugins', 'tna-gate'), vendor, { recursive: true });
  const floor = rowsFor(fx).find((row) => row.key === 'floor');
  check('OW29 valid JSONC escaped quotes do not turn string data into comments',
    floor?.state === 'active', JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}


// ---- OW30/OW31. Positive wildcard selectors control loaded plugins; they are not registrations ----
{
  const fx = baseFixture('tna-ow-positive-wildcard-', (dir) => {
    writeFileSync(join(dir, 'opencode.json'), JSON.stringify({ plugins: ['-*', '*'] }, null, 2) + '\n');
  });
  installOpenCodeFixture(ROOT, fx);
  const floor = rowsFor(fx).find((row) => row.key === 'floor');
  check('OW30 a later positive wildcard re-enables auto-discovery after wildcard disable',
    floor?.state === 'active', JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}

{
  const fx = baseFixture('tna-ow-selector-not-registration-', (dir) => {
    writeFileSync(join(dir, 'opencode.json'), JSON.stringify({ plugins: ['tna.*'] }, null, 2) + '\n');
  });
  installOpenCodeFixture(ROOT, fx);
  const floor = rowsFor(fx).find((row) => row.key === 'floor');
  check('OW31 an unmatched positive pattern selector is not an explicit TNA registration',
    floor?.state === 'active', JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}


// ---- OW32. Builtin namespace selectors are never package registrations ----
{
  const fx = baseFixture('tna-ow-builtin-selector-', (dir) => {
    writeFileSync(join(dir, 'opencode.json'), JSON.stringify({ plugins: ['opencode.tna-gate'] }, null, 2) + '\n');
  });
  installOpenCodeFixture(ROOT, fx);
  const floor = rowsFor(fx).find((row) => row.key === 'floor');
  check('OW32 an opencode.* selector containing tna-gate is not an explicit registration',
    floor?.state === 'active', JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}


// ---- OW34. In one directory opencode.json is lower precedence than opencode.jsonc ----
{
  const fx = baseFixture('tna-ow-json-before-jsonc-', (dir) => {
    writeFileSync(join(dir, 'opencode.json'), JSON.stringify({ plugins: ['-*'] }, null, 2) + '\n');
    writeFileSync(join(dir, 'opencode.jsonc'), JSON.stringify({ plugins: ['./vendor/gate'] }, null, 2) + '\n');
    const vendor = join(dir, 'vendor', 'gate');
    mkdirSync(vendor, { recursive: true });
    cpSync(join(ROOT, '.opencode', 'plugins', 'tna-gate'), vendor, { recursive: true });
  });
  const floor = rowsFor(fx).find((row) => row.key === 'floor');
  check('OW34 a positive entry in opencode.jsonc re-enables after opencode.json disable',
    floor?.state === 'active', JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}


// ---- OW35/OW36. Ancestor and custom-directory configs participate in registration ----
{
  const outer = baseFixture('tna-ow-ancestor-config-', (dir) => {
    writeFileSync(join(dir, 'opencode.json'), JSON.stringify({ plugins: ['./vendor/gate'] }, null, 2) + '\n');
    const vendor = join(dir, 'vendor', 'gate');
    mkdirSync(vendor, { recursive: true });
    cpSync(join(ROOT, '.opencode', 'plugins', 'tna-gate'), vendor, { recursive: true });
  });
  const project = join(outer.dir, 'packages', 'app');
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, 'opencode.json'), '{}\n');
  const floor = rowsFor({ dir: project, home: outer.home }).find((row) => row.key === 'floor');
  check('OW35 ancestor opencode.json explicit registration is inspected for a nested project',
    floor?.state === 'active', JSON.stringify(floor));
  rmSync(outer.dir, { recursive: true, force: true });
}

{
  const fx = baseFixture('tna-ow-custom-config-dir-', (dir) => {
    writeFileSync(join(dir, 'opencode.json'), '{}\n');
  });
  const custom = join(fx.dir, 'custom-config');
  mkdirSync(join(custom, 'vendor', 'gate'), { recursive: true });
  cpSync(join(ROOT, '.opencode', 'plugins', 'tna-gate'), join(custom, 'vendor', 'gate'), { recursive: true });
  writeFileSync(join(custom, 'opencode.json'), JSON.stringify({ plugins: ['./vendor/gate'] }, null, 2) + '\n');
  const oldCustom = process.env.OPENCODE_CONFIG_DIR;
  process.env.OPENCODE_CONFIG_DIR = custom;
  try {
    const floor = rowsFor(fx).find((row) => row.key === 'floor');
    check('OW36 OPENCODE_CONFIG_DIR explicit registration is inspected',
      floor?.state === 'active', JSON.stringify(floor));
  } finally {
    if (oldCustom === undefined) delete process.env.OPENCODE_CONFIG_DIR; else process.env.OPENCODE_CONFIG_DIR = oldCustom;
  }
  rmSync(fx.dir, { recursive: true, force: true });
}


// ---- OW37. Overlapping config directories are scanned once, not counted twice ----
{
  const fx = baseFixture('tna-ow-overlapping-config-dir-', (dir) => {
    writeFileSync(join(dir, 'opencode.json'), '{}\n');
  });
  installOpenCodeFixture(ROOT, fx);
  const oldCustom = process.env.OPENCODE_CONFIG_DIR;
  process.env.OPENCODE_CONFIG_DIR = join(fx.dir, '.opencode');
  try {
    const floor = rowsFor(fx).find((row) => row.key === 'floor');
    check('OW37 OPENCODE_CONFIG_DIR overlapping .opencode does not duplicate one auto-discovery copy',
      floor?.state === 'active', JSON.stringify(floor));
  } finally {
    if (oldCustom === undefined) delete process.env.OPENCODE_CONFIG_DIR; else process.env.OPENCODE_CONFIG_DIR = oldCustom;
  }
  rmSync(fx.dir, { recursive: true, force: true });
}


// ---- OW38. Legacy global config.json still participates before opencode.json(c) ----
{
  const fx = baseFixture('tna-ow-global-legacy-config-', (dir) => {
    writeFileSync(join(dir, 'opencode.json'), '{}\n');
  });
  installOpenCodeFixture(ROOT, fx);
  const globalConfig = join(fx.home, '.config', 'opencode');
  mkdirSync(globalConfig, { recursive: true });
  writeFileSync(join(globalConfig, 'config.json'), JSON.stringify({ plugins: ['trust-no-agent'] }, null, 2) + '\n');
  const floor = rowsFor(fx).find((row) => row.key === 'floor');
  check('OW38 legacy global config.json explicit registration duplicates project auto-discovery',
    floor?.state === 'duplicate', JSON.stringify(floor));
  rmSync(fx.dir, { recursive: true, force: true });
}


// ---- OW39. OPENCODE_CONFIG is a direct config file between global and project ----
{
  const fx = baseFixture('tna-ow-custom-config-file-', (dir) => {
    writeFileSync(join(dir, 'opencode.json'), '{}\n');
  });
  installOpenCodeFixture(ROOT, fx);
  const custom = join(fx.dir, 'custom.json');
  writeFileSync(custom, JSON.stringify({ plugins: ['trust-no-agent'] }, null, 2) + '\n');
  const oldCustom = process.env.OPENCODE_CONFIG;
  process.env.OPENCODE_CONFIG = custom;
  try {
    const floor = rowsFor(fx).find((row) => row.key === 'floor');
    check('OW39 OPENCODE_CONFIG explicit registration duplicates project auto-discovery',
      floor?.state === 'duplicate', JSON.stringify(floor));
  } finally {
    if (oldCustom === undefined) delete process.env.OPENCODE_CONFIG; else process.env.OPENCODE_CONFIG = oldCustom;
  }
  rmSync(fx.dir, { recursive: true, force: true });
}


// ---- OW40. A relative OPENCODE_CONFIG path resolves from the inspected project ----
{
  const fx = baseFixture('tna-ow-custom-config-relative-', (dir) => {
    writeFileSync(join(dir, 'opencode.json'), '{}\n');
    writeFileSync(join(dir, 'custom.json'), JSON.stringify({ plugins: ['trust-no-agent'] }, null, 2) + '\n');
  });
  installOpenCodeFixture(ROOT, fx);
  const oldCustom = process.env.OPENCODE_CONFIG;
  process.env.OPENCODE_CONFIG = './custom.json';
  try {
    const floor = rowsFor(fx).find((row) => row.key === 'floor');
    check('OW40 relative OPENCODE_CONFIG resolves against the project under inspection',
      floor?.state === 'duplicate', JSON.stringify(floor));
  } finally {
    if (oldCustom === undefined) delete process.env.OPENCODE_CONFIG; else process.env.OPENCODE_CONFIG = oldCustom;
  }
  rmSync(fx.dir, { recursive: true, force: true });
}


// ---- OW42. A relative OPENCODE_CONFIG_DIR resolves from the inspected project ----
{
  const fx = baseFixture('tna-ow-custom-dir-relative-', (dir) => {
    writeFileSync(join(dir, 'opencode.json'), '{}\n');
    const custom = join(dir, 'custom-config');
    mkdirSync(join(custom, 'vendor', 'gate'), { recursive: true });
    cpSync(join(ROOT, '.opencode', 'plugins', 'tna-gate'), join(custom, 'vendor', 'gate'), { recursive: true });
    writeFileSync(join(custom, 'opencode.json'), JSON.stringify({ plugins: ['./vendor/gate'] }, null, 2) + '\n');
  });
  const oldCustom = process.env.OPENCODE_CONFIG_DIR;
  process.env.OPENCODE_CONFIG_DIR = './custom-config';
  try {
    const floor = rowsFor(fx).find((row) => row.key === 'floor');
    check('OW42 relative OPENCODE_CONFIG_DIR resolves against the project under inspection',
      floor?.state === 'active', JSON.stringify(floor));
  } finally {
    if (oldCustom === undefined) delete process.env.OPENCODE_CONFIG_DIR; else process.env.OPENCODE_CONFIG_DIR = oldCustom;
  }
  rmSync(fx.dir, { recursive: true, force: true });
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
