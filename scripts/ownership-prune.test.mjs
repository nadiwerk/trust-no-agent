#!/usr/bin/env node
/**
 * Fail-first test for the ownership-registry lifecycle surface.
 *
 * Origin 2026-12-12: the registry accumulated 178 dead /tmp owners from
 * unisolated tests and had no audit/prune path. A deleted project could hold a
 * shared skill or config claim forever, so undo could never release it.
 *
 * Public seam: the onboarding CLI with an isolated HOME.
 *   --ownership-audit [--json]        read-only counts and dead owners
 *   --prune-owner <abs-path> [--apply] [--json]
 *
 * Safety invariants:
 *  - audit never writes
 *  - dry-run never writes
 *  - apply removes only the named dead owner, never a live project
 *  - removing the last owner deletes the claim, not the shared file on disk
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ONB = join(HERE, 'onboarding.mjs');
const norm = (p) => resolve(p).replace(/\\/g, '/');

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

const fixture = () => {
  const home = mkdtempSync(join(tmpdir(), 'tna-ownership-'));
  const live = join(home, 'live-project');
  const dead = join(home, 'dead-project');
  const sharedDir = join(home, '.agents', 'skills', 'expect-fail');
  const runtimeFile = join(home, '.tna', 'plugin', 'scripts', 'orphan.mjs');
  const devinConfig = join(home, '.config', 'devin', 'config.json');
  mkdirSync(join(home, '.tna'), { recursive: true });
  mkdirSync(sharedDir, { recursive: true });
  mkdirSync(dirname(runtimeFile), { recursive: true });
  mkdirSync(join(live, '.trust'), { recursive: true });
  mkdirSync(dirname(devinConfig), { recursive: true });
  writeFileSync(join(sharedDir, 'SKILL.md'), '# shared skill\n');
  writeFileSync(runtimeFile, '// orphan runtime\n');
  writeFileSync(devinConfig, '{}\n');
  writeFileSync(join(live, '.trust', 'onboarding.json'), '{}\n');
  const registry = {
    schema: 1,
    resources: {
      [`dir:${norm(sharedDir)}`]: { kind: 'dir', owners: [norm(dead), norm(live)], hash: 'a'.repeat(64) },
      [`file:${norm(runtimeFile)}`]: { kind: 'file', owners: [norm(dead)], hash: 'b'.repeat(64) },
      [`config:devin:${norm(devinConfig)}`]: {
        kind: 'config', owners: [norm(live)], harness: 'devin', file: norm(devinConfig),
        entries: { PreToolUse: [norm(dead), norm(live)] },
      },
    },
  };
  const registryPath = join(home, '.tna', 'ownership.json');
  writeFileSync(registryPath, JSON.stringify(registry, null, 2) + '\n');
  return { home, live, dead, sharedDir, runtimeFile, devinConfig, registryPath, original: readFileSync(registryPath, 'utf8') };
};

const run = (fx, args) => spawnSync(process.execPath, [ONB, ...args], {
  cwd: fx.home,
  input: '',
  encoding: 'utf8',
  timeout: 30000,
  env: { ...process.env, HOME: fx.home, USERPROFILE: fx.home, APPDATA: fx.home, CLAUDE_PLUGIN_ROOT: '' },
});

const jsonOf = (r) => {
  try { return JSON.parse(String(r.stdout ?? '').trim()); } catch { return null; }
};

// ---- A. Read-only audit names dead owners and does not write ----
{
  const fx = fixture();
  const r = run(fx, ['--ownership-audit', '--json']);
  const out = jsonOf(r);
  check('A1 ownership audit exits 0', r.status === 0, `${r.stdout ?? ''}${r.stderr ?? ''}`.slice(-600));
  check('A2 audit reports resource and owner totals', out && out.totals.resources === 3 && out.totals.deadOwners >= 1,
    JSON.stringify(out));
  check('A3 audit names the dead owner', out && Array.isArray(out.deadOwners) && out.deadOwners.includes(norm(fx.dead)),
    JSON.stringify(out?.deadOwners));
  check('A4 audit never writes the registry', readFileSync(fx.registryPath, 'utf8') === fx.original);
  rmSync(fx.home, { recursive: true, force: true });
}

// ---- B. Dry-run reports the change but writes nothing ----
{
  const fx = fixture();
  const r = run(fx, ['--prune-owner', norm(fx.dead), '--json']);
  const out = jsonOf(r);
  check('B1 prune dry-run exits 0', r.status === 0, `${r.stdout ?? ''}${r.stderr ?? ''}`.slice(-600));
  check('B2 dry-run reports the claims that would change', out && out.changed === true && out.applied === false && out.resources.length >= 3,
    JSON.stringify(out));
  check('B3 dry-run never writes the registry', readFileSync(fx.registryPath, 'utf8') === fx.original);
  rmSync(fx.home, { recursive: true, force: true });
}

// ---- C. Apply removes only the dead owner and preserves live claims/files ----
{
  const fx = fixture();
  const r = run(fx, ['--prune-owner', norm(fx.dead), '--apply', '--json']);
  const out = jsonOf(r);
  check('C1 prune apply exits 0', r.status === 0, `${r.stdout ?? ''}${r.stderr ?? ''}`.slice(-600));
  check('C2 apply reports applied=true', out && out.applied === true && out.changed === true, JSON.stringify(out));
  const after = JSON.parse(readFileSync(fx.registryPath, 'utf8'));
  const dirResource = after.resources[`dir:${norm(fx.sharedDir)}`];
  const fileResource = after.resources[`file:${norm(fx.runtimeFile)}`];
  const configResource = after.resources[`config:devin:${norm(fx.devinConfig)}`];
  check('C3 shared resource keeps its live owner and drops the dead one',
    dirResource && dirResource.owners.length === 1 && dirResource.owners[0] === norm(fx.live),
    JSON.stringify(dirResource));
  check('C4 a resource with no remaining owner loses the claim, not the file on disk',
    fileResource === undefined && existsSync(fx.runtimeFile), JSON.stringify(after.resources));
  check('C5 config entry claims drop the dead owner and keep the live one',
    configResource && configResource.entries.PreToolUse.length === 1
    && configResource.entries.PreToolUse[0] === norm(fx.live), JSON.stringify(configResource));
  const audit = jsonOf(run(fx, ['--ownership-audit', '--json']));
  check('C6 the post-prune audit has no dead owners', audit && audit.totals.deadOwners === 0, JSON.stringify(audit));
  rmSync(fx.home, { recursive: true, force: true });
}

// ---- D. A live owner is refused; malformed registry is refused ----
{
  const fx = fixture();
  const r = run(fx, ['--prune-owner', norm(fx.live), '--apply', '--json']);
  check('D1 pruning a live project is refused', r.status !== 0 && /live|exists|refus/i.test(`${r.stdout ?? ''}${r.stderr ?? ''}`),
    `${r.stdout ?? ''}${r.stderr ?? ''}`.slice(-500));
  check('D2 a refused prune leaves the registry untouched', readFileSync(fx.registryPath, 'utf8') === fx.original);
  rmSync(fx.home, { recursive: true, force: true });
}
{
  const fx = fixture();
  writeFileSync(fx.registryPath, '{ not json\n');
  const before = readFileSync(fx.registryPath, 'utf8');
  const r = run(fx, ['--prune-owner', norm(fx.dead), '--apply', '--json']);
  check('D3 malformed registry is refused without a write',
    r.status !== 0 && /malformed|ownership/i.test(`${r.stdout ?? ''}${r.stderr ?? ''}`) && readFileSync(fx.registryPath, 'utf8') === before,
    `${r.stdout ?? ''}${r.stderr ?? ''}`.slice(-500));
  rmSync(fx.home, { recursive: true, force: true });
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
