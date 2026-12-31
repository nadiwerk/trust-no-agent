#!/usr/bin/env node
/**
 * Doctor-facing per-harness readiness matrix, dormant classification, and
 * correct-fresh-install noise control. Run:
 * node scripts/doctor-readiness-matrix.test.mjs
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, dirname, delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';
import { baseFixture, copyCanonicalPlugin, runOnboarding } from './test-fixtures/readiness.mjs';
import { installOpenCodeFixture, installPiFixture, installUserLevelFixture } from './test-fixtures/harness-matrix.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const DOCTOR = join(HERE, 'doctor.mjs');

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

function runDoctor(fx, envExtra = {}) {
  const r = spawnSync(process.execPath, [DOCTOR], {
    cwd: fx.dir, encoding: 'utf8', timeout: 120000,
    env: { ...process.env, HOME: fx.home, USERPROFILE: fx.home, APPDATA: fx.home, CLAUDE_PLUGIN_ROOT: '', ...envExtra },
  });
  return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

function section(out, harness) {
  const re = new RegExp(`\\n\\s*${harness}: installation readiness[^\\n]*\\n(?<body>(?:\\s{4,}[^\\n]*\\n)+)`);
  return re.exec(out)?.groups?.body ?? '';
}

// ---- HM1. Multi-harness truth is a matrix, not a primary-harness collapse ----
{
  const fx = baseFixture('tna-doctor-matrix-', (dir) => {
    spawnSync('git', ['init', '-q'], { cwd: dir });
    mkdirSync(join(dir, '.devin'), { recursive: true });
    mkdirSync(join(dir, '.opencode'), { recursive: true });
    writeFileSync(join(dir, 'opencode.json'), '{}\n');
    mkdirSync(join(dir, '.agents'), { recursive: true });
    writeFileSync(join(dir, '.agents', 'hooks.json'), '{}\n');
  });
  const install = runOnboarding(fx);
  check('HM1 setup onboarding exits 0', install.status === 0, `${install.stdout ?? ''}${install.stderr ?? ''}`.slice(-500));
  const r = runDoctor(fx);
  check('HM1a doctor exits successfully for the wired OpenCode+Devin fixture', r.status === 0, r.out.slice(-1200));
  check('HM1b doctor names a per-harness readiness matrix', /Harness readiness matrix:/i.test(r.out), r.out.slice(-1000));
  check('HM1c the primary harness is named without replacing the matrix', /primary harness:\s*opencode/i.test(r.out), r.out.slice(-1000));
  const openCode = section(r.out, 'opencode');
  const devin = section(r.out, 'devin');
  check('HM1d OpenCode readiness is reported independently', Boolean(openCode), r.out.slice(-1000));
  check('HM1e Devin readiness is reported independently', Boolean(devin), r.out.slice(-1000));
  check('HM1f OpenCode layer states are exact', /floor:\s*active/.test(openCode) && /done-gate:\s*active/.test(openCode), openCode);
  check('HM1g Devin layer states are exact', /floor:\s*active/.test(devin) && /done-gate:\s*active/.test(devin), devin);
  const antigravity = section(r.out, 'antigravity');
  check('HM1j antigravity readiness is reported independently', Boolean(antigravity), r.out.slice(-1000));
  check('HM1k supported antigravity floor and done-gate report active without blocking readiness',
    /floor:\s*active/.test(antigravity) && /done-gate:\s*active/.test(antigravity) && /installation readiness:\s*full/.test(antigravity),
    antigravity);
  const warnings = r.out.split('\n').filter((line) => line.startsWith('WARN'));
  check('HM1h correct fresh install carries no active-defect warning',
    !/harness-level enforcement defect|DIFFERS from the shipped copy|missing required registration/.test(r.out),
    warnings.join(' | '));
  check('HM1i remaining correct-install warnings are classified non-defect states or choices',
    warnings.every((line) => /adopter mode|declined at onboarding|dormant harness state|unsupported|historical/.test(line)),
    warnings.join(' | '));
  rmSync(fx.dir, { recursive: true, force: true });
}

// ---- HM2/HM3. Dormant residue is not an active defect; present-but-unwired is ----
function pathWithoutHarnessBinaries() {
  const names = ['devin', 'devin.exe', 'agy', 'agy.exe', 'antigravity', 'antigravity.exe', 'gemini', 'gemini.exe', 'omp', 'omp.exe', 'pi', 'pi.exe', 'dsh', 'dsh.exe', 'opencode', 'opencode.exe', 'claude', 'claude.exe', 'codex', 'codex.exe'];
  return String(process.env.PATH ?? '').split(delimiter).filter((dir) => !names.some((name) => existsSync(join(dir, name)))).join(delimiter);
}

{
  const fx = baseFixture('tna-doctor-dormant-', (dir) => {
    spawnSync('git', ['init', '-q'], { cwd: dir });
  });
  installUserLevelFixture(fx, 'devin', { unwired: true });
  rmSync(join(fx.home, 'devin', 'config.json'), { force: true });
  appendFileSync(join(fx.home, '.tna', 'plugin', 'scripts', 'gate-hook.mjs'), '\n// dormant drift\n');
  const r = runDoctor(fx, { PATH: pathWithoutHarnessBinaries() });
  check('HM2a dormant devin payload residue does not produce an active-defect warning',
    !/harness-level enforcement defect/.test(r.out),
    r.out.split('\n').filter((l) => /devin|defect|dormant/.test(l)).join(' | ').slice(-1000));
  check('HM2b dormant devin residue is classified as dormant, not hidden',
    /^\s*devin:\s*dormant\b/im.test(r.out),
    r.out.split('\n').filter((l) => /devin|dormant/.test(l)).join(' | ').slice(-1000));
  rmSync(fx.dir, { recursive: true, force: true });
}

{
  const fx = baseFixture('tna-doctor-unwired-', (dir) => {
    spawnSync('git', ['init', '-q'], { cwd: dir });
  });
  installUserLevelFixture(fx, 'devin', { unwired: true });
  const r = runDoctor(fx, { PATH: pathWithoutHarnessBinaries() });
  check('HM3 harness config present with missing registration produces a real defect',
    /harness-level enforcement defect/.test(r.out) && /devin/.test(r.out) && /missing required registration|PreToolUse|SessionStart/.test(r.out),
    r.out.split('\n').filter((l) => /devin|defect|registration/.test(l)).join(' | ').slice(-1000));
  rmSync(fx.dir, { recursive: true, force: true });
}

// ---- HM4/HM5. Installer-owned hook/plugin locations alone are residue, not harness presence ----
{
  const fx = baseFixture('tna-doctor-dormant-opencode-', (dir) => {
    spawnSync('git', ['init', '-q'], { cwd: dir });
  });
  installOpenCodeFixture(ROOT, fx);
  mkdirSync(join(fx.home, '.config', 'opencode', 'skills'), { recursive: true });
  const r = runDoctor(fx, { PATH: pathWithoutHarnessBinaries() });
  check('HM4 opencode plugin/skills residue without config or binary is dormant',
    /^\s*opencode:\s*dormant\b/im.test(r.out) && !/harness-level enforcement defect/.test(r.out),
    r.out.split('\n').filter((l) => /opencode|defect|dormant/.test(l)).join(' | ').slice(-1200));
  rmSync(fx.dir, { recursive: true, force: true });
}
{
  const fx = baseFixture('tna-doctor-dormant-pi-', (dir) => {
    spawnSync('git', ['init', '-q'], { cwd: dir });
  });
  installPiFixture(ROOT, fx);
  const r = runDoctor(fx, { PATH: pathWithoutHarnessBinaries() });
  check('HM5 pi copied hook residue without independent pi config or binary is dormant',
    /^\s*pi:\s*dormant\b/im.test(r.out) && !/harness-level enforcement defect/.test(r.out),
    r.out.split('\n').filter((l) => /\bpi\b|defect|dormant/.test(l)).join(' | ').slice(-1200));
  rmSync(fx.dir, { recursive: true, force: true });
}

// ---- HM6. Plugin-payload residue without Claude/Codex config or binary is dormant too ----
for (const harness of ['claude', 'codex']) {
  const fx = baseFixture(`tna-doctor-dormant-${harness}-`, (dir) => {
    spawnSync('git', ['init', '-q'], { cwd: dir });
  });
  copyCanonicalPlugin(join(fx.home, `.${harness}`, 'plugins', 'cache', 'community-marketplace', 'trust-no-agent', 'fixture'));
  const r = runDoctor(fx, { PATH: pathWithoutHarnessBinaries() });
  check(`HM6 ${harness} plugin payload residue without config or binary is dormant`,
    new RegExp(`^\\s*${harness}:\\s*dormant\\b`, 'im').test(r.out) && !/harness-level enforcement defect/.test(r.out),
    r.out.split('\n').filter((l) => l.includes(harness) || /defect|dormant/.test(l)).join(' | ').slice(-1200));
  rmSync(fx.dir, { recursive: true, force: true });
}

// ---- HM7. A dormant primary residue must not hide live proof for an active secondary harness ----
{
  const fx = baseFixture('tna-doctor-proof-selection-', (dir) => {
    spawnSync('git', ['init', '-q'], { cwd: dir });
    mkdirSync(join(dir, '.pi'), { recursive: true });
    mkdirSync(join(dir, '.devin'), { recursive: true });
  });
  const install = runOnboarding(fx);
  check('HM7 setup onboarding exits 0', install.status === 0, `${install.stdout ?? ''}${install.stderr ?? ''}`.slice(-500));
  writeFileSync(join(fx.dir, 'proof.md'), '# two-sided operator proof fixture\n');
  const stamp = JSON.parse(readFileSync(join(fx.dir, '.trust', 'onboarding.json'), 'utf8'));
  const { writeLiveHostProof } = await import('./live-host-proof.mjs');
  writeLiveHostProof(fx.dir, { harness: 'devin', evidence: 'proof.md', routerVersion: stamp.routerVersion });
  const r = runDoctor(fx, { PATH: pathWithoutHarnessBinaries() });
  check('HM7 setup keeps pi residue dormant and devin active',
    /^\s*pi:\s*dormant\b/im.test(r.out) && /^\s*devin:\s*installation readiness full/im.test(r.out),
    r.out.split('\n').filter((l) => /^\s*(pi|devin):/.test(l)).join(' | '));
  check('HM7 final live-proof verdict follows an active harness, not dormant primary residue',
    /OK:\s*installation readiness full; live host proof operator-attested/i.test(r.out),
    r.out.split('\n').slice(-8).join(' | '));
  rmSync(fx.dir, { recursive: true, force: true });
}

// ---- HM8/HM9. Project config files are detected even without home state or payload residue ----
{
  const fx = baseFixture('tna-doctor-opencode-config-only-', (dir) => {
    spawnSync('git', ['init', '-q'], { cwd: dir });
    writeFileSync(join(dir, 'opencode.json'), '{}\n');
  });
  const r = runDoctor(fx, { PATH: pathWithoutHarnessBinaries() });
  const oc = section(r.out, 'opencode');
  check('HM8 root opencode.json alone puts opencode in the matrix as a real defect state',
    Boolean(oc) && !/^\s*opencode:\s*dormant\b/im.test(r.out) && /floor:\s*missing/.test(oc),
    r.out.split('\n').filter((l) => /opencode|dormant/.test(l)).join(' | ').slice(-1200));
  rmSync(fx.dir, { recursive: true, force: true });
}
{
  const fx = baseFixture('tna-doctor-codex-config-only-', (dir) => {
    spawnSync('git', ['init', '-q'], { cwd: dir });
    mkdirSync(join(dir, '.codex'), { recursive: true });
    writeFileSync(join(dir, '.codex', 'config.toml'), '# project codex config\n');
  });
  const r = runDoctor(fx, { PATH: pathWithoutHarnessBinaries() });
  const cx = section(r.out, 'codex');
  check('HM9 project .codex/config.toml alone puts codex in the matrix as a real defect state',
    Boolean(cx) && !/^\s*codex:\s*dormant\b/im.test(r.out) && /floor:\s*missing/.test(cx),
    r.out.split('\n').filter((l) => /codex|dormant/.test(l)).join(' | ').slice(-1200));
  rmSync(fx.dir, { recursive: true, force: true });
}

// ---- HM10. A non-executable PATH file is not harness binary evidence on POSIX ----
{
  const fx = baseFixture('tna-doctor-nonexec-binary-', (dir) => {
    spawnSync('git', ['init', '-q'], { cwd: dir });
  });
  installPiFixture(ROOT, fx);
  const binDir = join(fx.dir, 'bin');
  mkdirSync(binDir, { recursive: true });
  writeFileSync(join(binDir, 'pi'), '#!/bin/sh\nexit 0\n', { mode: 0o644 });
  const r = runDoctor(fx, { PATH: `${binDir}${delimiter}${pathWithoutHarnessBinaries()}` });
  check('HM10 a non-executable pi file on PATH does not make residue non-dormant on POSIX',
    process.platform === 'win32' || /^\s*pi:\s*dormant\b/im.test(r.out),
    r.out.split('\n').filter((l) => /\bpi\b|dormant/.test(l)).join(' | ').slice(-1000));
  rmSync(fx.dir, { recursive: true, force: true });
}

// ---- HM11. Empty dsh fallback residue is not an active harness ----
{
  const fx = baseFixture('tna-doctor-empty-dsh-', (dir) => {
    spawnSync('git', ['init', '-q'], { cwd: dir });
    mkdirSync(join(dir, '.dsh', 'profiles', 'acp'), { recursive: true });
  });
  const r = runDoctor(fx, { PATH: pathWithoutHarnessBinaries() });
  const dsh = section(r.out, 'dsh');
  check('HM11 empty dsh fallback residue is not an active harness',
    !dsh && !/dsh:floor=missing/.test(r.out),
    r.out.split('\n').filter((l) => /dsh|dormant|defect/.test(l)).join(' | ').slice(-1200));
  rmSync(fx.dir, { recursive: true, force: true });
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
