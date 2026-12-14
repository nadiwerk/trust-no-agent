#!/usr/bin/env node
/**
 * Fail-first test for OpenCode plugin payload migration (v1.1.3 hardening T02,
 * upstream P0 report 2026-12-14).
 *
 * Measured upstream: an adopter's .opencode/plugins/tna-gate stayed at v1.1.1
 * bytes through the official v1.1.2 packaged refresh — exit 0, while doctor
 * still reported drift. Root cause verified first-hand: openCodeVetoInstallPlan
 * returns keep whenever the destination exists — before any hash comparison,
 * with no ownership-registry migration and no customization classification —
 * and no registry resource exists for the plugin payload at all.
 *
 * Required invariants (upstream report verbatim):
 *   - installer-owned old bytes refresh to the shipped bytes;
 *   - canonical new bytes plus a stale recorded hash re-register/heal;
 *   - bytes differing from both references are preserved as customized;
 *   - the plugin payload gains ownership metadata after install/refresh;
 *   - explicit-registration duplicate protection does not regress;
 *   - the migration is visible in refresh accounting.
 *
 * Zero dependencies. Run: node scripts/opencode-plugin-refresh.test.mjs
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

function run(node, args, { cwd, home }) {
  const r = spawnSync(node, args, {
    cwd, input: '', encoding: 'utf8', timeout: 180000,
    env: { ...process.env, HOME: home, USERPROFILE: home, APPDATA: home, CLAUDE_PLUGIN_ROOT: '' },
  });
  return { status: r.status, out: `${r.stdout ?? ''}\n${r.stderr ?? ''}` };
}

const nested = (cache) => join(cache, '.agents', 'skills', 'setup-tna');
const pluginDest = (proj) => join(proj, '.opencode', 'plugins', 'tna-gate');

function opencodeAdopter(tmp) {
  const proj = join(tmp, 'proj');
  const home = join(tmp, 'home');
  mkdirSync(join(proj, 'scripts', 'hooks'), { recursive: true });
  mkdirSync(home, { recursive: true });
  writeFileSync(join(proj, 'opencode.json'), '{}\n');
  writeFileSync(join(proj, 'README.md'), '# adopter fixture\n');
  for (const h of ['pre-commit', 'commit-msg']) writeFileSync(join(proj, 'scripts', 'hooks', h), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  spawnSync('git', ['init', '-q', '.'], { cwd: proj });
  spawnSync('git', ['add', '.'], { cwd: proj });
  return { proj, home };
}

const tmp = mkdtempSync(join(tmpdir(), 'tna-ocrefresh-'));
try {
  const cacheNew = join(tmp, 'cache-new');
  const cacheOld = join(tmp, 'cache-old');
  cpSync(join(ROOT, 'plugin'), cacheNew, { recursive: true });
  cpSync(join(ROOT, 'plugin'), cacheOld, { recursive: true });
  appendFileSync(join(nested(cacheOld), '.opencode', 'plugins', 'tna-gate', 'tna-gate.mjs'), '\n// fixture-old-bytes\n');

  const { proj, home } = adopterFixture();
  function adopterFixture() { return opencodeAdopter(tmp); }

  // Install the OLD release — the plugin copy lands with old bytes.
  const install = run(process.execPath, [join(nested(cacheOld), 'scripts', 'onboarding.mjs'), '--yes'], { cwd: proj, home });
  check('P1 install exits 0', install.status === 0, install.out.slice(-300));
  const dest = pluginDest(proj);
  const gateFile = join(dest, 'tna-gate.mjs');
  check('OC1 fresh install copies the plugin payload', existsSync(gateFile), '');

  // OC1b — ownership metadata: the plugin payload gains a registry record.
  const registryPath = join(home, '.tna', 'ownership.json');
  const reg1 = existsSync(registryPath) ? JSON.parse(readFileSync(registryPath, 'utf8')) : { resources: {} };
  check('OC1b ownership registry contains the plugin payload after install', Boolean(reg1.resources?.[`dir:${dest}`]), Object.keys(reg1.resources || {}).filter((k) => k.includes('opencode')).join(',') || 'no opencode keys');

  // OC2 — refresh from the NEW payload: installer-owned stale bytes upgrade.
  const refresh = run(process.execPath, [join(nested(cacheNew), 'scripts', 'onboarding.mjs'), '--refresh'], { cwd: proj, home });
  check('P2 refresh exits 0', refresh.status === 0, refresh.out.slice(-300));
  const bytesAfter = existsSync(gateFile) ? readFileSync(gateFile, 'utf8') : '';
  check('OC2 installer-owned stale plugin bytes refresh to the shipped bytes', bytesAfter.length > 0 && !bytesAfter.includes('fixture-old-bytes'), 'old marker still present — keep-blind');

  // OC6 — the migration is visible in refresh accounting.
  const migrationLines = refresh.out.split('\n').filter((l) => /tna-gate|veto plugin/i.test(l) && /refresh|re-register|current|customized/i.test(l));
  check('OC6 the plugin migration is visible in refresh accounting', migrationLines.length >= 1, refresh.out.split('\n').filter((l) => /veto plugin/i.test(l)).join(' | ') || 'no veto plugin lines at all');

  // OC3 — canonical bytes + stale recorded hash re-register without rewrite.
  if (existsSync(registryPath)) {
    const reg = JSON.parse(readFileSync(registryPath, 'utf8'));
    const key = `dir:${dest}`;
    const rec = reg.resources?.[key];
    if (rec) {
      const trueHash = rec.hash;
      rec.hash = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
      writeFileSync(registryPath, JSON.stringify(reg, null, 2));
      const bytesBefore = readFileSync(gateFile, 'utf8');
      run(process.execPath, [join(nested(cacheNew), 'scripts', 'onboarding.mjs'), '--refresh'], { cwd: proj, home });
      const reg2 = JSON.parse(readFileSync(registryPath, 'utf8'));
      check('OC3 canonical bytes + stale recorded hash re-register onto the true hash', reg2.resources?.[key]?.hash === trueHash, `healed=${(reg2.resources?.[key]?.hash || '').slice(0, 12)}`);
      check('OC3 healing never rewrites the canonical bytes', readFileSync(gateFile, 'utf8') === bytesBefore, '');
    } else {
      check('OC3 ownership record exists for the plugin copy', false, 'no record — cannot test healing');
    }
  }

  // OC4 — customized bytes are preserved AND reported.
  if (existsSync(gateFile)) {
    appendFileSync(gateFile, '\n// user-customization\n');
    const refresh3 = run(process.execPath, [join(nested(cacheNew), 'scripts', 'onboarding.mjs'), '--refresh'], { cwd: proj, home });
    check('OC4 customized plugin bytes are preserved', readFileSync(gateFile, 'utf8').includes('user-customization'), '');
    const customLines = refresh3.out.split('\n').filter((l) => /veto plugin|tna-gate/i.test(l) && /modified|customized/i.test(l));
    check('OC4 the customization is reported in refresh accounting', customLines.length >= 1, 'no customized/modified mention');
  }

  // OC7 — the provenance bridge: a pre-ownership copy whose bytes match a
  // known historic release is provably installer-owned, so refresh replaces
  // it without a registry record. Unit-level because CI checkouts carry no
  // git tags (fetch-depth 2) — the mechanism is exercised with the fixture's
  // own synthetic "old release" bytes injected as a known hash; the shipped
  // constants themselves were measured from the real v1.1.1/v1.1.2 git tags.
  {
    const { openCodeVetoInstallPlan, KNOWN_TNA_GATE_TREE_HASHES } = await import('./opencode-wiring.mjs');
    const { dirHash } = await import('./ownership-registry.mjs');
    const fx3 = join(tmp, 'proj-bridge');
    mkdirSync(join(fx3, '.opencode', 'plugins', 'tna-gate'), { recursive: true });
    writeFileSync(join(fx3, '.opencode', 'plugins', 'tna-gate', 'tna-gate.mjs'), '// synthetic v-old release bytes\n');
    const oldHash = dirHash(join(fx3, '.opencode', 'plugins', 'tna-gate'));
    const injected = new Map([[oldHash, 'v-old-fixture']]);
    const noRegistry = { resources: {} };
    const planBridge = openCodeVetoInstallPlan(fx3, ROOT, { refresh: true, registry: noRegistry, knownHashes: injected });
    check('OC7a bytes matching a known release hash refresh even without a registry record',
      planBridge.action === 'refresh', JSON.stringify(planBridge));
    check('OC7b the bridge message names the provenance',
      /provenance by release hash/.test(planBridge.message ?? ''), planBridge.message ?? '');
    const planUnknown = openCodeVetoInstallPlan(fx3, ROOT, { refresh: true, registry: noRegistry });
    check('OC7c unregistered bytes matching NO known release are never clobbered — adoption path named',
      planUnknown.action === 'keep' && /remove it and re-run/.test(planUnknown.message ?? ''), JSON.stringify(planUnknown));
    check('OC7d the shipped constants carry the measured v1.1.1 and v1.1.2 provenance entries',
      [...KNOWN_TNA_GATE_TREE_HASHES.values()].includes('v1.1.1') && [...KNOWN_TNA_GATE_TREE_HASHES.values()].includes('v1.1.2')
        && [...KNOWN_TNA_GATE_TREE_HASHES.keys()].every((k) => /^[0-9a-f]{64}$/.test(k)),
      JSON.stringify([...KNOWN_TNA_GATE_TREE_HASHES.values()]));
    // First-install semantics never change: no refresh flag means keep, even for stale bytes.
    const planNoRefresh = openCodeVetoInstallPlan(fx3, ROOT, { refresh: false, registry: noRegistry });
    check('OC7e without the refresh flag an existing copy is still left untouched',
      planNoRefresh.action === 'keep', JSON.stringify(planNoRefresh));
    rmSync(fx3, { recursive: true, force: true });
  }

  // OC5 — explicit registration still prevents the auto-discovery copy (control).
  {
    const fx2 = join(tmp, 'proj-explicit');
    const home2 = join(tmp, 'home2');
    mkdirSync(join(fx2, 'scripts', 'hooks'), { recursive: true });
    mkdirSync(home2, { recursive: true });
    writeFileSync(join(fx2, 'opencode.json'), JSON.stringify({ plugins: ['./vendor/tna-gate'] }, null, 2) + '\n');
    writeFileSync(join(fx2, 'README.md'), '# fixture\n');
    for (const h of ['pre-commit', 'commit-msg']) writeFileSync(join(fx2, 'scripts', 'hooks', h), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    spawnSync('git', ['init', '-q', '.'], { cwd: fx2 });
    spawnSync('git', ['add', '.'], { cwd: fx2 });
    const install2 = run(process.execPath, [join(nested(cacheNew), 'scripts', 'onboarding.mjs'), '--yes'], { cwd: fx2, home: home2 });
    check('OC5 explicit registration still prevents the duplicate auto-discovery copy', !existsSync(join(fx2, '.opencode', 'plugins', 'tna-gate')), install2.out.split('\n').filter((l) => /veto plugin/i.test(l)).join(' | '));
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

if (failures) { console.log(`\nFAIL: ${failures} expectation(s)`); process.exit(1); }
console.log('\nAll opencode-plugin-refresh expectations hold.');
