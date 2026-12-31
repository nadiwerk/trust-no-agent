#!/usr/bin/env node
/**
 * Fail-first test for packaged-install entrypoint honesty (v1.1.2 hardening T02,
 * upstream gap report 2026-12-13).
 *
 * The packaged plugin-cache layout is NOT the source-checkout layout:
 *   <cache>/scripts/onboarding.mjs                     (visible root entrypoint)
 *   <cache>/skills/<skill>/SKILL.md                    (flat runtime shape)
 *   <cache>/.agents/skills/setup-tna/                  (the complete nested payload)
 *   <cache>/veto-hooks                                 (ABSENT — nested only)
 *   <cache>/.opencode/plugins/tna-gate                 (ABSENT — nested only)
 *
 * Measured on the v1.1.1 devin plugin cache (ed26de6):
 *   - the root entrypoint hard-fails with misleading "missing required source"
 *     errors for bytes that are present in the nested payload, and never names
 *     the canonical entrypoint — reaching a working install required manual repair;
 *   - doctor run from the cache root reports 'source-missing' for correctly
 *     installed adapters because shippedHash cannot resolve the nested payload.
 *
 * Required invariant:
 *   - one canonical documented packaged-install entrypoint;
 *   - any other visible onboarding entrypoint re-dispatches to it or fails
 *     loudly naming the correct command — never a misleading missing-file error;
 *   - a packaged install/refresh never silently copies zero skills;
 *   - doctor and onboarding share payload resolution: a correct packaged install
 *     is never reported source-missing merely because the payload is nested.
 *
 * Seam: installer/doctor CLIs as subprocesses against temporary git repositories
 * with isolated HOME, using a fixture that replicates the measured cache layout.
 *
 * Zero dependencies. Run: node scripts/packaged-entrypoint.test.mjs
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const PAYLOAD_SOURCE = join(ROOT, 'skills', 'meta', 'setup-tna');
const ALL = JSON.stringify({ components: { floor: true, hooks: true, overlays: false, evidenceGate: true }, workflowChoice: 'tna-chain', mapSkills: [] });

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

function run(cmd, args, { cwd, home }) {
  const r = spawnSync(cmd, args, {
    cwd, encoding: 'utf8', timeout: 120000,
    env: { ...process.env, HOME: home, USERPROFILE: home, APPDATA: home, CLAUDE_PLUGIN_ROOT: '' },
  });
  return { status: r.status, stdout: String(r.stdout ?? ''), stderr: String(r.stderr ?? ''), out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

/** A fixture replicating the measured packaged plugin-cache layout. */
function fixtureCache(prefix = 'tna-pkg-cache-', { nested = true } = {}) {
  const cache = mkdtempSync(join(tmpdir(), prefix));
  cpSync(join(ROOT, 'plugin', 'scripts'), join(cache, 'scripts'), { recursive: true });
  for (const skill of readdirSync(join(ROOT, 'plugin', 'skills'))) {
    // In the real cache the flat skills include setup-tna itself — a complete
    // payload copy. A genuinely broken package lacks every payload mirror.
    if (!nested && skill === 'setup-tna') continue;
    cpSync(join(ROOT, 'plugin', 'skills', skill), join(cache, 'skills', skill), { recursive: true });
  }
  if (nested) {
    cpSync(PAYLOAD_SOURCE, join(cache, '.agents', 'skills', 'setup-tna'), { recursive: true });
  }
  return { cache, cleanup: () => rmSync(cache, { recursive: true, force: true }) };
}

function fixtureRepo(prefix = 'tna-pkg-proj-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const home = join(dir, 'home');
  mkdirSync(home, { recursive: true });
  mkdirSync(join(dir, '.pi'), { recursive: true });
  writeFileSync(join(dir, '.pi', 'settings.json'), '{}\n');
  writeFileSync(join(dir, 'AGENTS.md'), readFileSync(join(ROOT, 'AGENTS.md'), 'utf8'));
  writeFileSync(join(dir, 'WORKFLOW.md'), readFileSync(join(ROOT, 'WORKFLOW.md'), 'utf8'));
  writeFileSync(join(dir, '.gitignore'), '.trust/\n');
  const init = spawnSync('git', ['init', '-q'], { cwd: dir, encoding: 'utf8' });
  if (init.status !== 0) throw new Error(`git init failed: ${init.stderr}`);
  return { dir, cwd: dir, home, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/** Relative-path → bytes map of a tree, for byte-exact install comparison. */
function treeMap(base) {
  const out = {};
  if (!existsSync(base)) return out;
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (entry.isFile()) out[relative(base, p)] = readFileSync(p, 'utf8');
    }
  };
  walk(base);
  return out;
}

// ---- W1/W2: the root packaged entrypoint installs correctly and says how ----
{
  const fx = fixtureRepo('tna-pkg-proj-root-');
  const cx = fixtureCache();
  const r = run(process.execPath, [join(cx.cache, 'scripts', 'onboarding.mjs'), '--from-chat', ALL], fx);

  check('W1a the packaged root entrypoint install exits zero',
    r.status === 0, `status=${r.status} :: ${r.out.slice(-400)}`);
  check('W1b pi veto adapter bytes land through the root entrypoint',
    existsSync(join(fx.dir, '.pi', 'extensions', 'tna-veto.ts')),
    readdirSync(join(fx.dir, '.pi')).join(','));
  check('W1c canonical skills land in the harness discovery dir or .agents',
    existsSync(join(fx.dir, '.pi', 'skills', 'expect-fail', 'SKILL.md'))
      || existsSync(join(fx.dir, '.agents', 'skills', 'expect-fail', 'SKILL.md')),
    '.pi/skills and .agents/skills both lack expect-fail');
  check('W2 the root entrypoint names the canonical nested entrypoint it resolves through',
    new RegExp(`.agents[/\\\\]skills[/\\\\]setup-tna[/\\\\]scripts[/\\\\]onboarding\\.mjs`).test(r.out),
    r.out.slice(-500));
  fx.cleanup();
  cx.cleanup();
}

// ---- W3: the root packaged entrypoint re-dispatches refresh too ----
{
  const fx = fixtureRepo('tna-pkg-proj-refresh-');
  const cx = fixtureCache();
  const nested = join(cx.cache, '.agents', 'skills', 'setup-tna', 'scripts', 'onboarding.mjs');
  const first = run(process.execPath, [nested, '--from-chat', ALL], fx);
  const refresh = run(process.execPath, [join(cx.cache, 'scripts', 'onboarding.mjs'), '--refresh'], fx);

  check('W3a nested first install succeeds (fixture control)', first.status === 0, first.out.slice(-300));
  check('W3b the packaged root entrypoint refresh exits zero',
    refresh.status === 0, `status=${refresh.status} :: ${refresh.out.slice(-400)}`);
  check('W3c the root refresh output names the canonical nested entrypoint',
    new RegExp(`.agents[/\\\\]skills[/\\\\]setup-tna[/\\\\]scripts[/\\\\]onboarding\\.mjs`).test(refresh.out),
    refresh.out.slice(-500));
  fx.cleanup();
  cx.cleanup();
}

// ---- W4: a broken package without nested payload fails honestly ----
{
  const fx = fixtureRepo('tna-pkg-proj-broken-');
  const cx = fixtureCache('tna-pkg-cache-broken-', { nested: false });
  const r = run(process.execPath, [join(cx.cache, 'scripts', 'onboarding.mjs'), '--from-chat', ALL], fx);

  check('W4a a package with flat-only skills and no nested payload exits nonzero',
    r.status !== 0, `status=${r.status}`);
  check('W4b the failure names the incomplete payload layout rather than mislabeling files missing',
    /incomplete|not a complete|canonical payload|\.agents[/\\\\]skills[/\\\\]setup-tna/i.test(r.out),
    r.out.slice(-500));
  check('W4c nothing was written to the project by the failed install',
    !existsSync(join(fx.dir, '.pi', 'extensions', 'tna-veto.ts'))
      && !existsSync(join(fx.dir, '.agents', 'skills', 'expect-fail')),
    'install residue present');
  fx.cleanup();
  cx.cleanup();
}

// ---- W5: doctor resolves the nested payload — no false source-missing ----
{
  const fx = fixtureRepo('tna-pkg-proj-doctor-');
  const cx = fixtureCache();
  const nested = join(cx.cache, '.agents', 'skills', 'setup-tna', 'scripts', 'onboarding.mjs');
  const inst = run(process.execPath, [nested, '--from-chat', ALL], fx);
  const doc = run(process.execPath, [join(cx.cache, 'scripts', 'doctor.mjs')], fx);

  check('W5a nested install succeeds (fixture control)', inst.status === 0, inst.out.slice(-300));
  check('W5b doctor from the packaged root never reports source-missing for a correct nested-payload install',
    !/source-missing|shipped source not found/.test(doc.out),
    (doc.out.match(/.*source-missing.*|.*shipped source not found.*/g) || []).slice(0, 2).join(' | ').slice(0, 400));
  check('W5c doctor does not report adapter drift defects for byte-exact installed adapters',
    !/DIFFERS from the shipped copy/.test(doc.out),
    doc.out.slice(-700));
  fx.cleanup();
  cx.cleanup();
}

// ---- W6: root-entrypoint install state is byte-identical to nested-install state ----
{
  const fxRoot = fixtureRepo('tna-pkg-proj-viaroot-');
  const fxNested = fixtureRepo('tna-pkg-proj-vianested-');
  const cx = fixtureCache();
  const root = run(process.execPath, [join(cx.cache, 'scripts', 'onboarding.mjs'), '--from-chat', ALL], fxRoot);
  const nested = run(process.execPath, [join(cx.cache, '.agents', 'skills', 'setup-tna', 'scripts', 'onboarding.mjs'), '--from-chat', ALL], fxNested);

  const surface = (dir) => ({
    pi: treeMap(join(dir, '.pi')),
    agents: treeMap(join(dir, '.agents')),
  });
  const a = surface(fxRoot.dir);
  const b = surface(fxNested.dir);
  const sameKeys = JSON.stringify(Object.keys(a.pi).sort()) === JSON.stringify(Object.keys(b.pi).sort())
    && JSON.stringify(Object.keys(a.agents).sort()) === JSON.stringify(Object.keys(b.agents).sort());
  const sameBytes = sameKeys
    && Object.entries(a.pi).every(([k, v]) => b.pi[k] === v)
    && Object.entries(a.agents).every(([k, v]) => b.agents[k] === v);

  check('W6a both installs succeed', root.status === 0 && nested.status === 0,
    `root=${root.status} nested=${nested.status}`);
  check('W6b the root entrypoint install lands byte-identical harness surface to the canonical nested install',
    sameKeys && sameBytes,
    `pi keys root=${Object.keys(a.pi).length} nested=${Object.keys(b.pi).length} agents root=${Object.keys(a.agents).length} nested=${Object.keys(b.agents).length}`);
  fxRoot.cleanup();
  fxNested.cleanup();
  cx.cleanup();
}

// ---- W7 control: the canonical nested entrypoint still works directly ----
{
  const fx = fixtureRepo('tna-pkg-proj-control-');
  const cx = fixtureCache();
  const r = run(process.execPath, [join(cx.cache, '.agents', 'skills', 'setup-tna', 'scripts', 'onboarding.mjs'), '--from-chat', ALL], fx);
  check('W7 the nested canonical entrypoint installs directly (no regress)',
    r.status === 0 && existsSync(join(fx.dir, '.pi', 'extensions', 'tna-veto.ts')),
    `status=${r.status} :: ${r.out.slice(-300)}`);
  fx.cleanup();
  cx.cleanup();
}

// ---- W8: the OpenCode plugin payload is found from the packaged source ----
{
  const fx = fixtureRepo('tna-pkg-proj-opencode-');
  rmSync(join(fx.dir, '.pi'), { recursive: true, force: true });
  mkdirSync(join(fx.dir, '.opencode'), { recursive: true });
  writeFileSync(join(fx.dir, 'opencode.json'), '{}\n');
  const cx = fixtureCache();
  const r = run(process.execPath, [join(cx.cache, 'scripts', 'onboarding.mjs'), '--from-chat', ALL], fx);

  check('W8a the packaged root entrypoint install in an opencode project exits zero',
    r.status === 0, `status=${r.status} :: ${r.out.slice(-400)}`);
  check('W8b the opencode veto plugin payload lands in the project from the nested packaged source',
    existsSync(join(fx.dir, '.opencode', 'plugins', 'tna-gate', 'index.js')),
    existsSync(join(fx.dir, '.opencode')) ? readdirSync(join(fx.dir, '.opencode')).join(',') : 'no .opencode');
  check('W8c the opencode family never mislabels the nested plugin payload as a missing source',
    !/missing required adapter source — opencode/.test(r.out), r.out.slice(-400));
  fx.cleanup();
  cx.cleanup();
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
