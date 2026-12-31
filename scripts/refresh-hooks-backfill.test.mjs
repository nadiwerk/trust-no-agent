#!/usr/bin/env node
/**
 * Fail-first test for refresh repositoryHooks backfill (v1.1.2 hardening T04,
 * upstream gap report 2026-12-13, P1).
 *
 * Measured upstream: a v1.1.0/upgraded install whose stamp predates the
 * structured `did.repositoryHooks` field stays `unverified` forever — the
 * refresh path only reads the old stamp, never re-evaluates the layer, so
 * doctor reports "no onboarding coverage record" permanently even though the
 * first-install path has written the structured object since v1.1.0.
 *
 * Required invariant:
 *   - --refresh re-evaluates the repository hook layer and records the
 *     structured state: active / declined / absent (precise reason) /
 *     unsupported.
 *   - a legacy stamp lacking the field is backfilled, never left unverified.
 *   - stamp/filesystem disagreement remains explicit at read time.
 *
 * Seam: installer CLI as a subprocess against temporary git trees with
 * isolated HOME, same idiom as ownership-migration.test.mjs.
 *
 * Zero dependencies. Run: node scripts/refresh-hooks-backfill.test.mjs
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serializeStamp } from './onboarding-stamp.mjs';
import { repositoryHookCoverageVerdict } from './doctor-checks.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ONB = join(HERE, 'onboarding.mjs');

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

function runRefresh(dir, home) {
  const r = spawnSync(process.execPath, [ONB, '--refresh'], {
    cwd: dir, input: '', encoding: 'utf8', timeout: 120000,
    env: { ...process.env, HOME: home, USERPROFILE: home, APPDATA: home, CLAUDE_PLUGIN_ROOT: '' },
  });
  return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

function git(dir, args) {
  return spawnSync('git', args, { cwd: dir, encoding: 'utf8' }).stdout?.trim() ?? '';
}

/** A stamped fixture tree; hooksShape: 'complete'|'incomplete'|'nonexec'|'missing'. */
function fixture(prefix, { hooksShape = 'missing', hooksConsented = true, legacy = true, gitRepo = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const home = join(dir, 'home');
  mkdirSync(home, { recursive: true });
  mkdirSync(join(dir, '.trust'), { recursive: true });
  writeFileSync(join(dir, 'AGENTS.md'), '# fixture\n');
  writeFileSync(join(dir, '.gitignore'), '.trust/\n');
  if (gitRepo) git(dir, ['init', '-q']);
  if (hooksShape !== 'missing') {
    mkdirSync(join(dir, 'scripts', 'hooks'), { recursive: true });
    writeFileSync(join(dir, 'scripts', 'hooks', 'pre-commit'), '#!/bin/sh\nexit 0\n');
    if (hooksShape !== 'incomplete') writeFileSync(join(dir, 'scripts', 'hooks', 'commit-msg'), '#!/bin/sh\nexit 0\n');
    if (hooksShape === 'complete') {
      chmodSync(join(dir, 'scripts', 'hooks', 'pre-commit'), 0o755);
      chmodSync(join(dir, 'scripts', 'hooks', 'commit-msg'), 0o755);
    }
  }
  const did = { skillsCopied: [], hooksPathSet: false };
  if (!legacy) did.repositoryHooks = { state: 'absent', reason: 'scripts/hooks is not present in this tree', hooksPathSet: false };
  writeFileSync(join(dir, '.trust', 'onboarding.json'), serializeStamp({
    components: { floor: true, hooks: hooksConsented, overlays: false, evidenceGate: false },
    harness: 'pi',
    routerVersion: '1.1.0',
    consentedAt: '2026-12-10T00:00:00.000Z',
    did,
  }));
  writeFileSync(join(dir, '.trust', 'tna-version'), '1.1.0\n');
  return { dir, home };
}

function readStamp(dir) {
  return JSON.parse(readFileSync(join(dir, '.trust', 'onboarding.json'), 'utf8'));
}

// ---- H1: legacy stamp + complete executable hooks + git repo → active, wired ----
{
  const { dir, home } = fixture('tna-t04-h1-', { hooksShape: 'complete' });
  const r = runRefresh(dir, home);
  const stamp = readStamp(dir);
  check('H1a refresh exits zero', r.status === 0, r.out.slice(-400));
  check('H1b the legacy stamp is backfilled with a structured repositoryHooks object',
    stamp.did?.repositoryHooks && typeof stamp.did.repositoryHooks.state === 'string',
    JSON.stringify(stamp.did?.repositoryHooks ?? null));
  check('H1c complete executable hooks in a git repo evaluate to active',
    stamp.did?.repositoryHooks?.state === 'active', stamp.did?.repositoryHooks?.state);
  check('H1d the wiring actually happened (core.hooksPath=scripts/hooks)',
    git(dir, ['config', '--get', 'core.hooksPath']) === 'scripts/hooks', git(dir, ['config', '--get', 'core.hooksPath']));
  check('H1e hooksPathSet follows the wiring', stamp.did?.hooksPathSet === true);
  // Scope: the REPOSITORY line — harness-level enforcement is a deliberately
  // separate verdict and stays unverified in this bare fixture (AC10).
  const repoLine = r.out.split('\n').find((l) => /Repository git-hook enforcement/.test(l)) ?? '';
  check('H1f the repository line never again reads unverified', !/unverified/.test(repoLine), repoLine);
  check('H1g the harness verdict stays separate (never conflated into the repository line)',
    /Harness-level enforcement/.test(r.out) && /Repository git-hook enforcement/.test(r.out));
  rmSync(dir, { recursive: true, force: true });
}

// ---- H2: missing scripts/hooks → absent, precise reason ----
{
  const { dir, home } = fixture('tna-t04-h2-', { hooksShape: 'missing' });
  const r = runRefresh(dir, home);
  const stamp = readStamp(dir);
  check('H2a refresh exits zero', r.status === 0, r.out.slice(-400));
  check('H2b state is absent, not unverified', stamp.did?.repositoryHooks?.state === 'absent', stamp.did?.repositoryHooks?.state);
  check('H2c the reason names the missing tree', /not present/.test(stamp.did?.repositoryHooks?.reason ?? ''), stamp.did?.repositoryHooks?.reason);
  rmSync(dir, { recursive: true, force: true });
}

// ---- H3: incomplete hooks → absent with the precise reason ----
{
  const { dir, home } = fixture('tna-t04-h3-', { hooksShape: 'incomplete' });
  const r = runRefresh(dir, home);
  const stamp = readStamp(dir);
  check('H3a state is absent', stamp.did?.repositoryHooks?.state === 'absent', stamp.did?.repositoryHooks?.state);
  check('H3b the reason names incompleteness', /incomplete/.test(stamp.did?.repositoryHooks?.reason ?? ''), stamp.did?.repositoryHooks?.reason);
  rmSync(dir, { recursive: true, force: true });
}

// ---- H4: non-executable hooks → absent with the precise reason ----
// The executable bit does not exist on Windows (access X_OK is not the POSIX
// gate there), so the scenario is a POSIX contract; skip the assertion there.
{
  if (process.platform === 'win32') {
    check('H4a skipped on win32 (no POSIX executable bit)', true);
    check('H4b skipped on win32 (no POSIX executable bit)', true);
  } else {
    const { dir, home } = fixture('tna-t04-h4-', { hooksShape: 'nonexec' });
    const r = runRefresh(dir, home);
    const stamp = readStamp(dir);
    check('H4a state is absent', stamp.did?.repositoryHooks?.state === 'absent', stamp.did?.repositoryHooks?.state);
    check('H4b the reason names the executable bit', /not executable/.test(stamp.did?.repositoryHooks?.reason ?? ''), stamp.did?.repositoryHooks?.reason);
    rmSync(dir, { recursive: true, force: true });
  }
}

// ---- H5: hooks declined → declined ----
{
  const { dir, home } = fixture('tna-t04-h5-', { hooksShape: 'complete', hooksConsented: false });
  const r = runRefresh(dir, home);
  const stamp = readStamp(dir);
  check('H5a state is declined', stamp.did?.repositoryHooks?.state === 'declined', stamp.did?.repositoryHooks?.state);
  check('H5b declined consent never wires hooksPath', git(dir, ['config', '--get', 'core.hooksPath']) !== 'scripts/hooks');
  rmSync(dir, { recursive: true, force: true });
}

// ---- H6: not a git repository → unsupported ----
{
  const { dir, home } = fixture('tna-t04-h6-', { hooksShape: 'complete', gitRepo: false });
  const r = runRefresh(dir, home);
  const stamp = readStamp(dir);
  check('H6a state is unsupported', stamp.did?.repositoryHooks?.state === 'unsupported', stamp.did?.repositoryHooks?.state);
  check('H6b the reason names the missing git tree', /not a git repository/.test(stamp.did?.repositoryHooks?.reason ?? ''), stamp.did?.repositoryHooks?.reason);
  rmSync(dir, { recursive: true, force: true });
}

// ---- H7: disagreement stays explicit at read time ----
{
  const v = repositoryHookCoverageVerdict({ coverage: { state: 'active', reason: 'core.hooksPath=scripts/hooks' }, repositoryHooksActive: false });
  check('H7a active stamp + missing files is a disagreement, never silent',
    /stamp and filesystem disagree/.test(v.message), v.message);
  check('H7b disagreement is a warn, not a pass', v.level === 'warn', v.level);
  const legacy = repositoryHookCoverageVerdict({ coverage: null, repositoryHooksActive: false });
  check('H7c control: absent coverage record still reads unverified at the verdict layer (the refresh backfill is what heals it)',
    /unverified/.test(legacy.message), legacy.message);
}

// ---- H8: a modern stamp is re-evaluated, not blindly carried ----
{
  const { dir, home } = fixture('tna-t04-h8-', { hooksShape: 'complete', legacy: false });
  // The stamp claims absent-but the tree NOW carries complete hooks — refresh
  // must re-evaluate to active rather than preserve the stale record.
  const r = runRefresh(dir, home);
  const stamp = readStamp(dir);
  check('H8 refresh re-evaluates a stale recorded state instead of preserving it',
    stamp.did?.repositoryHooks?.state === 'active', stamp.did?.repositoryHooks?.state);
  rmSync(dir, { recursive: true, force: true });
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
