#!/usr/bin/env node
/**
 * Fail-first test for ownership migration repair (v1.1.2 hardening T03,
 * upstream gap report 2026-12-13, P1).
 *
 * Measured upstream: after a mixed/manual v1.1.0 → v1.1.1 repair, installed
 * bytes exactly equal the shipped canonical bytes while the recorded
 * installer-owned hash is still the OLD release's hash. Refresh then
 * misclassifies the copy as locally modified and refuses to refresh it —
 * the resource is trapped in a stale ownership state forever.
 *
 * Required three-way invariant:
 *   A. installed == recorded (old)      → replace with shipped, update record
 *   B. installed == shipped, record old → re-register (heal the record),
 *                                         never replace, never "customized"
 *   C. installed differs from both      → preserve as locally modified
 *   D. multi-owner resources keep every live owner through repair
 *   E. dead-owner pruning never deletes live-owner claims
 *
 * Seam: installer CLI as a subprocess against temporary trees with isolated
 * HOME, same idiom as upgrade-migration.test.mjs.
 *
 * Zero dependencies. Run: node scripts/ownership-migration.test.mjs
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serializeStamp } from './onboarding-stamp.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const ONB = join(HERE, 'onboarding.mjs');
const sha = (value) => createHash('sha256').update(value).digest('hex');
const key = (path) => `dir:${resolve(path).replace(/\\/g, '/')}`;

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

function dirHash(root) {
  const h = createHash('sha256');
  const walk = (dir, prefix) => {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path, `${prefix}${entry.name}/`);
      else if (entry.isFile()) { h.update(prefix + entry.name); h.update(readFileSync(path)); }
    }
  };
  walk(root, '');
  return h.digest('hex');
}

function runRefresh(dir, home) {
  const r = spawnSync(process.execPath, [ONB, '--refresh'], {
    cwd: dir, input: '', encoding: 'utf8', timeout: 120000,
    env: { ...process.env, HOME: home, USERPROFILE: home, APPDATA: home, CLAUDE_PLUGIN_ROOT: '' },
  });
  return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

function runOnboarding(dir, home, args) {
  const r = spawnSync(process.execPath, [ONB, ...args], {
    cwd: dir, input: '', encoding: 'utf8', timeout: 120000,
    env: { ...process.env, HOME: home, USERPROFILE: home, APPDATA: home, CLAUDE_PLUGIN_ROOT: '' },
  });
  return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

const SHIPPED_SKILL = join(ROOT, 'skills', 'discipline', 'receipts');

/** A stamped pi-project fixture with .agents/skills/receipts under controlled bytes. */
function fixtureProject(prefix, { owners = null, registryHash = null, skillBytes = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const home = join(dir, 'home');
  const skill = join(dir, '.agents', 'skills', 'receipts');
  mkdirSync(join(dir, '.pi', 'extensions'), { recursive: true });
  mkdirSync(skill, { recursive: true });
  mkdirSync(home, { recursive: true });
  mkdirSync(join(dir, '.trust'), { recursive: true });
  writeFileSync(join(dir, 'AGENTS.md'), '# fixture router\n');
  writeFileSync(join(dir, '.gitignore'), '.trust/\n');

  // Copy the real shipped skill, then overwrite with controlled bytes when given.
  if (skillBytes === null) {
    cpSync(SHIPPED_SKILL, skill, { recursive: true });
  } else {
    writeFileSync(join(skill, 'SKILL.md'), skillBytes);
  }

  const ownerKey = resolve(dir).replace(/\\/g, '/');
  const registryPath = join(home, '.tna', 'ownership.json');
  mkdirSync(dirname(registryPath), { recursive: true });
  writeFileSync(registryPath, JSON.stringify({
    schema: 1,
    resources: {
      [key(skill)]: { kind: 'dir', owners: owners ?? [ownerKey], hash: registryHash ?? dirHash(skill) },
    },
  }, null, 2) + '\n');

  writeFileSync(join(dir, '.trust', 'onboarding.json'), serializeStamp({
    components: { floor: true, hooks: false, overlays: false, evidenceGate: false },
    harness: 'pi',
    routerVersion: '1.1.1',
    consentedAt: '2026-12-10T00:00:00.000Z',
    did: { adapterHashes: {}, skillsCopied: [skill] },
  }));
  writeFileSync(join(dir, '.trust', 'tna-version'), '1.1.1\n');

  const readRegistry = () => JSON.parse(readFileSync(registryPath, 'utf8'));
  return { dir, home, skill, ownerKey, registryPath, readRegistry, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

const shippedSkillHash = (() => {
  const probe = mkdtempSync(join(tmpdir(), 'tna-ownm-probe-'));
  const target = join(probe, 'receipts');
  mkdirSync(target, { recursive: true });
  cpSync(SHIPPED_SKILL, target, { recursive: true });
  const h = dirHash(target);
  rmSync(probe, { recursive: true, force: true });
  return h;
})();

// ---- Fixture B (the trap): live bytes == shipped, recorded hash is stale ----
{
  const staleHash = sha('the previous release bytes — no longer on disk');
  const fx = fixtureProject('tna-ownm-b-', { registryHash: staleHash });
  const before = dirHash(fx.skill);
  const r = runRefresh(fx.dir, fx.home);
  const registry = fx.readRegistry();
  const resource = registry.resources[key(fx.skill)];

  check('B0 fixture control: live bytes really are the shipped bytes', before === shippedSkillHash,
    `live=${before.slice(0, 12)} shipped=${shippedSkillHash.slice(0, 12)}`);
  check('B1 refresh exits zero', r.status === 0, r.out.slice(-500));
  check('B2 refresh never calls canonical bytes a local modification',
    !/modified locally/i.test(r.out), r.out.slice(-700));
  check('B3 the ownership record is healed to the live canonical hash',
    resource?.hash === before, `recorded=${resource?.hash?.slice(0, 12)} live=${before.slice(0, 12)}`);
  check('B4 re-registration is named in the receipt (the repair is visible, never silent)',
    /re-?register|ownership record|healed/i.test(r.out), r.out.slice(-700));
  check('B5 the bytes themselves are untouched (nothing needed replacing)',
    dirHash(fx.skill) === before);
  fx.cleanup();
}

// ---- Fixture A (control): installed == recorded old bytes → replace + update ----
{
  const oldBytes = '# v1.1.0 installer-owned receipts skill\n';
  const fx = fixtureProject('tna-ownm-a-', { skillBytes: oldBytes, registryHash: null });
  // Re-write the registry with the hash of the OLD bytes (they are what is installed).
  const reg = fx.readRegistry();
  reg.resources[key(fx.skill)].hash = dirHash(fx.skill);
  writeFileSync(fx.registryPath, JSON.stringify(reg, null, 2) + '\n');
  const recordedOld = dirHash(fx.skill);

  const r = runRefresh(fx.dir, fx.home);
  const registry = fx.readRegistry();
  const resource = registry.resources[key(fx.skill)];

  check('A1 refresh exits zero', r.status === 0, r.out.slice(-500));
  check('A2 installer-owned old bytes are replaced with the shipped copy',
    dirHash(fx.skill) === shippedSkillHash && dirHash(fx.skill) !== recordedOld,
    `live=${dirHash(fx.skill).slice(0, 12)} shipped=${shippedSkillHash.slice(0, 12)}`);
  check('A3 the ownership record follows the refreshed bytes',
    resource?.hash === shippedSkillHash, `recorded=${resource?.hash?.slice(0, 12)}`);
  fx.cleanup();
}

// ---- Fixture C (control): bytes differ from both → preserved as customized ----
{
  const ownerBytes = '# OWNER deliberate receipts customization\n';
  const fx = fixtureProject('tna-ownm-c-', { skillBytes: ownerBytes, registryHash: sha('some older installer hash') });
  const r = runRefresh(fx.dir, fx.home);

  check('C1 refresh exits zero', r.status === 0, r.out.slice(-500));
  check('C2 genuinely customized bytes are preserved',
    readFileSync(join(fx.skill, 'SKILL.md'), 'utf8') === ownerBytes, r.out.slice(-500));
  check('C3 the customization is named, not silently re-registered',
    /modified locally|customized|preserved/i.test(r.out), r.out.slice(-700));
  check('C4 the ownership record is NOT healed over customization',
    fx.readRegistry().resources[key(fx.skill)]?.hash !== dirHash(fx.skill),
    'registry was overwritten onto customized bytes');
  fx.cleanup();
}

// ---- Fixture D: multi-owner resources keep every live owner through repair ----
{
  const staleHash = sha('stale shared record');
  const fx = fixtureProject('tna-ownm-d-', { registryHash: staleHash });
  // A second live owner project sharing the same skill resource.
  const other = mkdtempSync(join(tmpdir(), 'tna-ownm-d-other-'));
  const otherKey = resolve(other).replace(/\\/g, '/');
  const reg = fx.readRegistry();
  reg.resources[key(fx.skill)].owners = [fx.ownerKey, otherKey].sort();
  writeFileSync(fx.registryPath, JSON.stringify(reg, null, 2) + '\n');

  const r = runRefresh(fx.dir, fx.home);
  const owners = fx.readRegistry().resources[key(fx.skill)]?.owners ?? [];

  check('D1 refresh exits zero', r.status === 0, r.out.slice(-500));
  check('D2 every live owner survives the re-registration repair',
    owners.includes(fx.ownerKey) && owners.includes(otherKey) && owners.length === 2,
    JSON.stringify(owners));
  fx.cleanup();
  rmSync(other, { recursive: true, force: true });
}

// ---- Fixture E: dead-owner pruning never deletes live-owner claims ----
{
  const fx = fixtureProject('tna-ownm-e-', {});
  const deadOwner = join(fx.dir, 'ghost-project-never-existed');
  const reg = fx.readRegistry();
  reg.resources[key(fx.skill)].owners = [fx.ownerKey, deadOwner].sort();
  writeFileSync(fx.registryPath, JSON.stringify(reg, null, 2) + '\n');

  const prune = runOnboarding(fx.dir, fx.home, ['--prune-owner', deadOwner, '--apply']);
  const owners = fx.readRegistry().resources[key(fx.skill)]?.owners ?? [];

  check('E1 pruning a dead owner exits zero', prune.status === 0, prune.out.slice(-500));
  check('E2 the dead claim is removed', !owners.includes(deadOwner), JSON.stringify(owners));
  check('E3 the live owner claim survives pruning', owners.includes(fx.ownerKey), JSON.stringify(owners));
  check('E4 the resource itself is never deleted by pruning', existsSync(fx.skill));
  fx.cleanup();
}

// ---- Audit visibility: drifted ownership state is named with its repair ----
{
  const staleHash = sha('stale audit record');
  const fx = fixtureProject('tna-ownm-audit-', { registryHash: staleHash });
  const audit = runOnboarding(fx.dir, fx.home, ['--ownership-audit']);

  check('F1 ownership audit exits zero on a drifted registry', audit.status === 0, audit.out.slice(-500));
  check('F2 audit names the drifted resource state and the repair path',
    /drift|stale|differs/i.test(audit.out) && /--refresh/.test(audit.out),
    audit.out.slice(-700));
  fx.cleanup();
}

// ---- Fixture B-file (adapter variant): canonical adapter bytes, stale file record ----
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-ownm-bfile-'));
  const home = join(dir, 'home');
  const ext = join(dir, '.pi', 'extensions');
  mkdirSync(ext, { recursive: true });
  mkdirSync(home, { recursive: true });
  mkdirSync(join(dir, '.trust'), { recursive: true });
  writeFileSync(join(dir, 'AGENTS.md'), '# fixture\n');
  writeFileSync(join(dir, '.gitignore'), '.trust/\n');
  const veto = join(ext, 'tna-veto.ts');
  writeFileSync(veto, readFileSync(join(ROOT, 'veto-hooks', 'pi', 'tna-veto.ts')));
  const canonicalHash = sha(readFileSync(join(ROOT, 'veto-hooks', 'pi', 'tna-veto.ts')));
  const staleHash = sha('v1.1.0 bytes no longer on disk');
  const ownerKey = resolve(dir).replace(/\\/g, '/');
  const registryPath = join(home, '.tna', 'ownership.json');
  mkdirSync(dirname(registryPath), { recursive: true });
  writeFileSync(registryPath, JSON.stringify({
    schema: 1,
    resources: {
      [`file:${ownerKey}/.pi/extensions/tna-veto.ts`]: { kind: 'file', owners: [ownerKey], hash: staleHash },
    },
  }, null, 2) + '\n');
  writeFileSync(join(dir, '.trust', 'onboarding.json'), serializeStamp({
    components: { floor: false, hooks: true, overlays: false, evidenceGate: false },
    harness: 'pi',
    routerVersion: '1.1.1',
    consentedAt: '2026-12-10T00:00:00.000Z',
    did: { adapterHashes: { [veto]: staleHash }, skillsCopied: [] },
  }));
  writeFileSync(join(dir, '.trust', 'tna-version'), '1.1.1\n');

  const r = runRefresh(dir, home);
  const registry = JSON.parse(readFileSync(registryPath, 'utf8'));
  const record = registry.resources[`file:${ownerKey}/.pi/extensions/tna-veto.ts`];
  const stamp = JSON.parse(readFileSync(join(dir, '.trust', 'onboarding.json'), 'utf8'));

  check('G1 refresh exits zero', r.status === 0, r.out.slice(-500));
  check('G2 the stale file ownership record heals onto the verified-canonical bytes',
    record?.hash === canonicalHash, `recorded=${record?.hash?.slice(0, 12)} canonical=${canonicalHash.slice(0, 12)}`);
  check('G3 the stamp adapter hash heals too',
    stamp.did?.adapterHashes?.[veto] === canonicalHash, JSON.stringify(stamp.did?.adapterHashes?.[veto] ?? null));
  check('G4 the adapter bytes are untouched (nothing needed replacing)',
    sha(readFileSync(veto)) === canonicalHash);
  rmSync(dir, { recursive: true, force: true });
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
