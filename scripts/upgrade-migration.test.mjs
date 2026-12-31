#!/usr/bin/env node
/**
 * Ticket 08 seam: a conservative v1.1.0 -> v1.1.1 refresh.
 * Run: node scripts/upgrade-migration.test.mjs
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serializeStamp } from './onboarding-stamp.mjs';
import { normalizeOwnershipPath, adapterRefreshDecision } from './upgrade-migration.mjs';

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

const dir = mkdtempSync(join(tmpdir(), 'tna-upgrade-migration-'));
const home = join(dir, 'home');
const ext = join(dir, '.pi', 'extensions');
const skill = join(dir, '.agents', 'skills', 'receipts');
mkdirSync(ext, { recursive: true });
mkdirSync(skill, { recursive: true });
mkdirSync(home, { recursive: true });
mkdirSync(join(dir, '.trust'), { recursive: true });
writeFileSync(join(dir, 'AGENTS.md'), '# v1.1.0 project router\n');
writeFileSync(join(dir, '.gitignore'), '.trust/\n');

const veto = join(ext, 'tna-veto.ts');
const discipline = join(ext, 'tna-discipline.ts');
const obsolete = join(ext, 'tna-local-hardening.ts');
const oldVeto = '// v1.1.0 installer-owned veto\n';
const oldDiscipline = '// v1.1.0 installer-owned discipline\n';
const ownerDiscipline = '// OWNER PATCH: keep this deliberate discipline customization\n';
const oldHardening = '// v1.1.0 local hardening patch\n';
const poisonedObsolete = join(ext, 'tna-evil\nFORGED\u001b[31m.ts');
writeFileSync(veto, oldVeto);
writeFileSync(discipline, ownerDiscipline);
writeFileSync(obsolete, oldHardening);
if (process.platform !== 'win32') writeFileSync(poisonedObsolete, oldHardening);

const oldSkill = '# v1.1.0 installer receipts skill\n';
const ownerSkill = '# OWNER receipts skill\n';
writeFileSync(join(skill, 'SKILL.md'), oldSkill);
const oldSkillHash = dirHash(skill);
writeFileSync(join(skill, 'SKILL.md'), ownerSkill);

const registryPath = join(home, '.tna', 'ownership.json');
mkdirSync(dirname(registryPath), { recursive: true });
const ownerKey = resolve(dir).replace(/\\/g, '/');
writeFileSync(registryPath, JSON.stringify({
  schema: 1,
  resources: {
    [key(skill)]: { kind: 'dir', owners: [ownerKey], hash: oldSkillHash },
  },
}, null, 2) + '\n');

writeFileSync(join(dir, '.trust', 'onboarding.json'), serializeStamp({
  components: { floor: true, hooks: true, overlays: false, evidenceGate: true },
  harness: 'pi',
  routerVersion: '1.1.0',
  consentedAt: '2026-12-10T00:00:00.000Z',
  did: {
    adapterHashes: {
      [veto]: sha(oldVeto),
      [discipline]: sha(oldDiscipline),
      [obsolete]: sha(oldHardening),
      [poisonedObsolete]: sha(oldHardening),
    },
    skillsCopied: [skill],
  },
}));
writeFileSync(join(dir, '.trust', 'tna-version'), '1.1.0\n');

const refresh = runRefresh(dir, home);
const stamp = JSON.parse(readFileSync(join(dir, '.trust', 'onboarding.json'), 'utf8'));
const hashes = stamp.did?.adapterHashes ?? {};

check('M1 v1.1.0 refresh exits 0', refresh.status === 0, refresh.out.slice(-1200));
check('M2 installer-owned drifted adapter is refreshed to shipped bytes',
  readFileSync(veto).equals(readFileSync(join(ROOT, 'veto-hooks', 'pi', 'tna-veto.ts'))), refresh.out.slice(-800));
check('M3 deliberately customized adapter is preserved',
  readFileSync(discipline, 'utf8') === ownerDiscipline, refresh.out.slice(-800));
check('M4 customized adapter is named with a concrete repair path',
  /customized/i.test(refresh.out) && /preserved/i.test(refresh.out) && /merge|remove/i.test(refresh.out) && /--refresh/.test(refresh.out), refresh.out.slice(-1200));
check('M5 obsolete installer-owned hardening is reported, not deleted',
  existsSync(obsolete) && /obsolete/i.test(refresh.out) && /safe to remove/i.test(refresh.out), refresh.out.slice(-1200));
check('M6 owner-modified skill is preserved',
  readFileSync(join(skill, 'SKILL.md'), 'utf8') === ownerSkill, refresh.out.slice(-800));
check('M7 the stamp records the refreshed adapter hash',
  hashes[veto] === sha(readFileSync(join(ROOT, 'veto-hooks', 'pi', 'tna-veto.ts'))), JSON.stringify(hashes[veto] ?? null));
check('M8 the stamp does not launder a customized adapter hash',
  hashes[discipline] === sha(oldDiscipline), JSON.stringify(hashes[discipline] ?? null));

check('M9a Windows ownership paths normalize before obsolete comparison',
  normalizeOwnershipPath('C:\\repo\\.pi\\extensions\\tna-veto.ts') === 'C:/repo/.pi/extensions/tna-veto.ts',
  normalizeOwnershipPath('C:\\repo\\.pi\\extensions\\tna-veto.ts'));

if (process.platform !== 'win32') {
  check('M9b obsolete paths cannot forge receipt lines',
    !refresh.out.includes('\nFORGED') && !/\u001b|\u007f-\u009f|\u2028|\u2029|\u202a-\u202e|\u2066-\u2069/.test(refresh.out),
    JSON.stringify(refresh.out.slice(-1200)));
}

const changelog = readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8');
check('M9 release notes state when obsolete installer-owned hardening can be removed',
  /installer-owned/i.test(changelog)
    && /obsolete/i.test(changelog)
    && /customization|deliberate/i.test(changelog),
  'CHANGELOG.md lacks the installer-owned hardening removal rule');

rmSync(dir, { recursive: true, force: true });

// ---- P0-4: a stale project stamp must not outvote the shared ownership registry ----
// Live v1.2.0: the project stamp recorded an older release's hash, so refresh
// called installer-written adapters "customized" and preserved stale bytes
// forever even though ~/.tna/ownership.json still knew them as installer-owned.
{
  const dir2 = mkdtempSync(join(tmpdir(), 'tna-owned-refresh-'));
  const home2 = join(dir2, 'home');
  const ext2 = join(dir2, '.pi', 'extensions');
  mkdirSync(ext2, { recursive: true });
  mkdirSync(home2, { recursive: true });
  mkdirSync(join(dir2, '.trust'), { recursive: true });
  writeFileSync(join(dir2, 'AGENTS.md'), '# router\n');
  writeFileSync(join(dir2, '.gitignore'), '.trust/\n');
  const veto2 = join(ext2, 'tna-veto.ts');
  const discipline2 = join(ext2, 'tna-discipline.ts');
  const installedVeto = '// v1.2.0 installer-written veto bytes\n';
  const ownerDiscipline = '// OWNER PATCH: deliberate discipline customization\n';
  writeFileSync(veto2, installedVeto);
  writeFileSync(discipline2, ownerDiscipline);
  const fileKey = (p) => `file:${resolve(p).replace(/\\/g, '/')}`;
  const reg2 = join(home2, '.tna', 'ownership.json');
  mkdirSync(dirname(reg2), { recursive: true });
  writeFileSync(reg2, JSON.stringify({
    schema: 1,
    resources: {
      [fileKey(veto2)]: { kind: 'file', owners: [resolve(dir2).replace(/\\/g, '/')], hash: sha(installedVeto) },
      [fileKey(discipline2)]: { kind: 'file', owners: [resolve(dir2).replace(/\\/g, '/')], hash: sha('// an older release record\n') },
    },
  }, null, 2) + '\n');
  const stale = sha('// a previous release the project stamp still names\n');
  writeFileSync(join(dir2, '.trust', 'onboarding.json'), serializeStamp({
    components: { floor: true, hooks: true, overlays: false, evidenceGate: true },
    harness: 'pi',
    routerVersion: '1.1.5',
    consentedAt: '2026-12-10T00:00:00.000Z',
    did: { adapterHashes: { [veto2]: stale, [discipline2]: stale }, skillsCopied: [] },
  }));
  writeFileSync(join(dir2, '.trust', 'tna-version'), '1.1.5\n');
  const r2 = runRefresh(dir2, home2);
  const shippedVeto = readFileSync(join(ROOT, 'veto-hooks', 'pi', 'tna-veto.ts'));
  check('P4a stale stamp + matching ownership record refreshes the adapter',
    r2.status === 0 && readFileSync(veto2).equals(shippedVeto), r2.out.slice(-900));
  check('P4b bytes differing from both stamp and ownership stay customized',
    readFileSync(discipline2, 'utf8') === ownerDiscipline, r2.out.slice(-900));
  const decisionCustom = adapterRefreshDecision({ label: 't', dest: '/nonexistent/x.ts', installed: sha('installed'), shipped: sha('shipped'), recorded: sha('stale'), owned: sha('different') });
  check('P4c decision compares ownership before the stale stamp',
    decisionCustom.action === 'customized' && adapterRefreshDecision({ label: 't', dest: '/nonexistent/x.ts', installed: sha('installed'), shipped: sha('shipped'), recorded: sha('stale'), owned: sha('installed') }).action === 'refresh',
    JSON.stringify(decisionCustom));
  rmSync(dir2, { recursive: true, force: true });
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
