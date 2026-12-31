#!/usr/bin/env node
/**
 * Fail-first test for install-state honesty (v1.1.x hardening ticket 03).
 *
 * Pins three independent installer/reporting contracts:
 *   AC7  — hooks consent without repository hook sources is recorded as an
 *          explicit machine-readable absent state, never implied coverage.
 *   AC8  — onboarding and doctor output distinguish harness-level enforcement
 *          from repository git-hook enforcement (active vs absent).
 *   AC10 — a self-contained packaged payload stamps its own release version
 *          in both onboarding.json and .trust/tna-version, for install AND
 *          refresh, without a source checkout CHANGELOG beside it.
 *
 * Seam: installer/doctor CLIs as subprocesses against temporary git repositories
 * with isolated HOME. The payload test copies only skills/meta/setup-tna — the
 * distributed install surface — and never reads the repo checkout from inside
 * the fixture.
 *
 * Zero dependencies. Run: node scripts/onboarding-install-state.test.mjs
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseStamp } from './onboarding.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const ONB = join(HERE, 'onboarding.mjs');
const DOCTOR = join(HERE, 'doctor.mjs');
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

function fixtureRepo(prefix, { repositoryHooks = false, harnessMarker = '.pi' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const home = join(dir, 'home');
  mkdirSync(home, { recursive: true });
  mkdirSync(join(dir, harnessMarker), { recursive: true });
  if (harnessMarker === '.pi') writeFileSync(join(dir, '.pi', 'settings.json'), '{}\n');
  if (harnessMarker === '.opencode') writeFileSync(join(dir, 'opencode.json'), '{}\n');
  writeFileSync(join(dir, 'AGENTS.md'), readFileSync(join(ROOT, 'AGENTS.md'), 'utf8'));
  writeFileSync(join(dir, 'WORKFLOW.md'), readFileSync(join(ROOT, 'WORKFLOW.md'), 'utf8'));
  writeFileSync(join(dir, '.gitignore'), '.trust/\n');
  const init = spawnSync('git', ['init', '-q'], { cwd: dir, encoding: 'utf8' });
  if (init.status !== 0) throw new Error(`git init failed: ${init.stderr}`);
  if (repositoryHooks) {
    mkdirSync(join(dir, 'scripts', 'hooks'), { recursive: true });
    writeFileSync(join(dir, 'scripts', 'hooks', 'pre-commit'), '#!/bin/sh\nexit 0\n');
    if (repositoryHooks !== 'partial') writeFileSync(join(dir, 'scripts', 'hooks', 'commit-msg'), '#!/bin/sh\nexit 0\n');
    if (repositoryHooks !== 'nonexec' && process.platform !== 'win32') {
      chmodSync(join(dir, 'scripts', 'hooks', 'pre-commit'), 0o755);
      if (repositoryHooks !== 'partial') chmodSync(join(dir, 'scripts', 'hooks', 'commit-msg'), 0o755);
    }
  }
  return { dir, cwd: dir, home, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function stampOf(dir) {
  try { return JSON.parse(readFileSync(join(dir, '.trust', 'onboarding.json'), 'utf8')); }
  catch { return null; }
}

// ---- Stamp boundary: repository-hook coverage is a closed machine enum ----
// .trust/onboarding.json is local input, not trusted terminal output. Control
// characters in a coverage reason must never survive parsing into doctor or
// refresh receipts, and an unknown state must not round-trip as if it were
// part of the schema.
{
  const components = { floor: true, hooks: true, overlays: false, evidenceGate: true };
  const poisonedReason = 'scripts/hooks is absent\n\u001b[31mFORGED-LINE\u0085\u202a\u2028';
  const parsed = parseStamp(JSON.stringify({
    schema: 1,
    components,
    did: { repositoryHooks: { state: 'absent', reason: poisonedReason, hooksPathSet: false } },
  }));
  const reason = parsed?.did?.repositoryHooks?.reason ?? '';
  check('AC7c repository-hook coverage reasons cannot carry control characters out of the stamp boundary',
    !/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/.test(reason), JSON.stringify(reason));

  const malformed = parseStamp(JSON.stringify({
    schema: 1,
    components,
    did: { repositoryHooks: { state: 'active\nforged', reason: 'forged', hooksPathSet: true } },
  }));
  check('AC7d unknown repository-hook coverage states do not survive the stamp boundary',
    malformed?.did?.repositoryHooks?.state !== 'active\nforged',
    JSON.stringify(malformed?.did?.repositoryHooks ?? null));
}

// ---- AC7/AC8 absent: consented repository hooks are honestly absent ----
{
  const fx = fixtureRepo('tna-install-state-absent-');
  const r = run(process.execPath, [ONB, '--from-chat', ALL], fx);
  const stamp = stampOf(fx.dir);
  const coverage = stamp?.did?.repositoryHooks;

  check('AC7a onboarding succeeds without repository hook sources', r.status === 0, r.out.slice(-500));
  check('AC7b the stamp records machine-readable repository-hook absence',
    coverage?.state === 'absent' && /scripts\/hooks/.test(String(coverage?.reason ?? '')),
    JSON.stringify(coverage ?? null));
  check('AC8a the onboarding receipt names harness-level enforcement as active',
    /harness-level enforcement:\s*active/i.test(r.out), r.out.slice(-700));
  check('AC8b the onboarding receipt names repository git-hook enforcement as absent',
    /repository git-hook enforcement:\s*absent/i.test(r.out), r.out.slice(-700));

  const d = run(process.execPath, [DOCTOR], fx);
  check('AC8c doctor distinguishes harness-level enforcement as active',
    /harness-level enforcement active/i.test(d.out), d.out.slice(-1200));
  check('AC8d doctor names repository git-hook enforcement absent',
    /repository git-hook enforcement:\s*absent/i.test(d.out), d.out.slice(-1200));
  check('AC8e doctor does not contradict explicit absence with a silent-gap hook warning',
    !/no git hook found — nothing runs before a commit/i.test(d.out), d.out.slice(-1200));
  fx.cleanup();
}

// ---- AC8 active: a repository carrying hook sources is reported as active ----
{
  const fx = fixtureRepo('tna-install-state-active-', { repositoryHooks: true });
  const r = run(process.execPath, [ONB, '--from-chat', ALL], fx);
  const stamp = stampOf(fx.dir);
  const coverage = stamp?.did?.repositoryHooks;

  check('AC8f onboarding succeeds with repository hook sources', r.status === 0, r.out.slice(-500));
  check('AC8g the stamp records machine-readable repository-hook activation',
    coverage?.state === 'active' && coverage?.hooksPathSet === true,
    JSON.stringify(coverage ?? null));
  check('AC8h the onboarding receipt names repository git-hook enforcement as active',
    /repository git-hook enforcement:\s*active/i.test(r.out), r.out.slice(-700));

  const d = run(process.execPath, [DOCTOR], fx);
  check('AC8i doctor names repository git-hook enforcement active',
    /repository git-hook enforcement:\s*active/i.test(d.out), d.out.slice(-1200));

  if (process.platform !== 'win32') {
    chmodSync(join(fx.dir, 'scripts', 'hooks', 'pre-commit'), 0o644);
    chmodSync(join(fx.dir, 'scripts', 'hooks', 'commit-msg'), 0o644);
    const drifted = run(process.execPath, [DOCTOR], fx);
    check('AC8k doctor does not call a non-executable recorded hook layer active',
      /repository git-hook enforcement: active recorded, but no complete hook currently resolves/.test(drifted.out),
      drifted.out.slice(-1200));
    check('AC8n doctor does not report non-executable hook files as active git hooks',
      !/git hooks active \(core\.hooksPath=scripts\/hooks\)/.test(drifted.out),
      drifted.out.slice(-1200));
    // A custom hook in .git/hooks is not proof that the installer-wired
    // scripts/hooks layer is still active. This scenario runs BEFORE the
    // refresh below: the stamp still records active, so doctor must report
    // the stamp/filesystem disagreement instead of laundering the state
    // through hooksWired. (Pre-T04 ordering ran it after the refresh — back
    // then refresh never touched the stamp; now refresh re-evaluates and
    // heals it, which is exactly what AC8p pins.)
    const unsetHooksPath = spawnSync('git', ['config', '--unset', 'core.hooksPath'], { cwd: fx.dir, encoding: 'utf8' });
    writeFileSync(join(fx.dir, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\n# unrelated project hook\nexit 0\n');
    const customHookDoctor = run(process.execPath, [DOCTOR], fx);
    check('AC8j a custom hook does not masquerade as the recorded scripts/hooks layer',
      unsetHooksPath.status === 0 && /repository git-hook enforcement: active recorded, but no complete hook currently resolves/i.test(customHookDoctor.out),
      customHookDoctor.out.slice(-1200));

    const refresh = run(process.execPath, [ONB, '--refresh'], fx);
    check('AC8p refresh re-evaluates instead of repeating the recorded active state',
      !/Repository git-hook enforcement:\s*active\s*$/im.test(refresh.out)
        && /Repository git-hook enforcement: absent — scripts\/hooks is not executable/i.test(refresh.out),
      refresh.out.slice(-1000));
    check('AC8q the re-evaluated stamp heals to absent with the precise reason',
      stampOf(fx.dir)?.did?.repositoryHooks?.state === 'absent'
        && /not executable/.test(stampOf(fx.dir)?.did?.repositoryHooks?.reason ?? ''),
      JSON.stringify(stampOf(fx.dir)?.did?.repositoryHooks ?? null));
  }
  fx.cleanup();
}

// ---- AC8 opencode: consent alone is not proof of harness-level enforcement ----
{
  const fx = fixtureRepo('tna-install-state-opencode-', { harnessMarker: '.opencode' });
  const r = run(process.execPath, [ONB, '--from-chat', ALL], fx);
  check('AC8l onboarding succeeds for an opencode fixture', r.status === 0, r.out.slice(-700));
  check('AC8m the receipt claims active harness-level enforcement only when readiness is mechanically active',
    /Harness-level enforcement:\s*active\s*$/im.test(r.out) && /installation readiness:\s*full/i.test(r.out),
    r.out.slice(-1200));
  const refresh = run(process.execPath, [ONB, '--refresh'], fx);
  check('AC8o refresh claims active harness-level enforcement only when readiness is mechanically active',
    refresh.status === 0 && /Harness-level enforcement:\s*active\s*$/im.test(refresh.out) && /installation readiness:\s*full/i.test(refresh.out),
    `status=${refresh.status} ${refresh.out.slice(-1000)}`);
  fx.cleanup();
}

// ---- AC7 partial: one hook file is not the repository evidence-hook layer ----
{
  const fx = fixtureRepo('tna-install-state-partial-', { repositoryHooks: 'partial' });
  const r = run(process.execPath, [ONB, '--from-chat', ALL], fx);
  const stamp = stampOf(fx.dir);
  const coverage = stamp?.did?.repositoryHooks;
  const hooksPath = spawnSync('git', ['config', '--get', 'core.hooksPath'], { cwd: fx.dir, encoding: 'utf8' });

  check('AC7e a partial scripts/hooks tree is recorded as absent, never active',
    r.status === 0 && coverage?.state === 'absent' && /incomplete|requires pre-commit and commit-msg/i.test(String(coverage?.reason ?? '')),
    `status=${r.status} coverage=${JSON.stringify(coverage ?? null)}`);
  check('AC7f onboarding never points core.hooksPath at an incomplete hooks directory',
    hooksPath.status !== 0 || hooksPath.stdout.trim() === '',
    `hooksPath=${hooksPath.stdout.trim()}`);
  fx.cleanup();
}

// ---- AC7 nonexec: present but non-executable hooks are not active enforcement on POSIX ----
if (process.platform !== 'win32') {
  const fx = fixtureRepo('tna-install-state-nonexec-', { repositoryHooks: 'nonexec' });
  const r = run(process.execPath, [ONB, '--from-chat', ALL], fx);
  const stamp = stampOf(fx.dir);
  const coverage = stamp?.did?.repositoryHooks;
  const hooksPath = spawnSync('git', ['config', '--get', 'core.hooksPath'], { cwd: fx.dir, encoding: 'utf8' });

  check('AC7g non-executable repository hooks are recorded as absent, never active',
    r.status === 0 && coverage?.state === 'absent' && /not executable/i.test(String(coverage?.reason ?? '')),
    `status=${r.status} coverage=${JSON.stringify(coverage ?? null)}`);
  check('AC7h onboarding never points core.hooksPath at hooks Git cannot execute',
    hooksPath.status !== 0 || hooksPath.stdout.trim() === '',
    `hooksPath=${hooksPath.stdout.trim()}`);
  fx.cleanup();
}

// ---- AC10: packaged payload version identity survives install and refresh ----
{
  const payloadHome = mkdtempSync(join(tmpdir(), 'tna-install-state-payload-home-'));
  const payload = join(payloadHome, 'setup-tna');
  cpSync(PAYLOAD_SOURCE, payload, { recursive: true });

  const changelog = readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8');
  const expectedVersion = (/^## \[(\d+\.\d+\.\d+)\]/m.exec(changelog) || [])[1] || '';
  check('AC10-pre the source checkout provides the expected packaged release version', /^\d+\.\d+\.\d+$/.test(expectedVersion), expectedVersion);
  check('AC10-pre the copied payload has no source CHANGELOG to read', !existsSync(join(payload, 'CHANGELOG.md')));

  const fx = fixtureRepo('tna-install-state-payload-project-');
  const payloadOnboarding = join(payload, 'scripts', 'onboarding.mjs');
  const first = run(process.execPath, [payloadOnboarding, '--from-chat', ALL], fx);
  let stamp = stampOf(fx.dir);
  let installVersion = existsSync(join(fx.dir, '.trust', 'tna-version'))
    ? readFileSync(join(fx.dir, '.trust', 'tna-version'), 'utf8').trim()
    : '';

  check('AC10a packaged payload onboarding exits zero', first.status === 0, first.out.slice(-500));
  check('AC10b onboarding stamp records the packaged release version',
    stamp?.routerVersion === expectedVersion && stamp.routerVersion !== '',
    `stamp=${stamp?.routerVersion} expected=${expectedVersion}`);
  check('AC10c first install writes the exact packaged release version to .trust/tna-version',
    installVersion === expectedVersion && installVersion !== '',
    `installVersion=${installVersion} expected=${expectedVersion}`);
  check('AC10d the receipt does not report an unknown router version',
    !/router unknown/i.test(first.out), first.out.slice(-500));

  const refresh = run(process.execPath, [payloadOnboarding, '--refresh'], fx);
  stamp = stampOf(fx.dir);
  installVersion = existsSync(join(fx.dir, '.trust', 'tna-version'))
    ? readFileSync(join(fx.dir, '.trust', 'tna-version'), 'utf8').trim()
    : '';

  check('AC10e packaged payload refresh exits zero', refresh.status === 0, refresh.out.slice(-500));
  check('AC10f refresh preserves the packaged release version in the onboarding stamp',
    stamp?.routerVersion === expectedVersion && stamp.routerVersion !== '',
    `stamp=${stamp?.routerVersion} expected=${expectedVersion}`);
  check('AC10g refresh writes the exact packaged release version to .trust/tna-version',
    installVersion === expectedVersion && installVersion !== '',
    `installVersion=${installVersion} expected=${expectedVersion}`);

  const undo = run(process.execPath, [payloadOnboarding, '--undo'], fx);
  check('AC10h --undo removes the installer-owned version marker instead of leaving install residue',
    undo.status === 0 && !existsSync(join(fx.dir, '.trust', 'tna-version')),
    `status=${undo.status} marker=${existsSync(join(fx.dir, '.trust', 'tna-version'))} out=${undo.out.slice(-300)}`);

  fx.cleanup();
  rmSync(payloadHome, { recursive: true, force: true });
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
