#!/usr/bin/env node
/**
 * Fail-first test for the UPDATE path and the SKILLS install path (2026-10-25).
 *
 * WHY THIS EXISTS
 * ---------------
 * The 2026-10-25 install-path repair delivered every adapter, but left three
 * holes that only bite an EXISTING install — measured on this machine:
 *
 *   1. NO UPDATE PATH. Onboarding skips a destination that already exists
 *      ("left untouched"). So when the framework ships a new adapter, an old
 *      install never receives it — measured: `~/.pi/agent/extensions/tna-discipline.ts`
 *      and `~/.omp/agent/hooks/pre/tna-discipline.ts` both DIFFER from the repo
 *      canonical copy, and nothing tells the operator. A copy-once install with
 *      no reconciliation is how a stale veto keeps reporting green.
 *   2. NO DRIFT VISIBILITY. Even without overwriting, the installer said nothing
 *      about the difference, so "hooks: consented" read as "hooks current".
 *   3. NO SKILLS. `onboarding.mjs` copied zero skill directories, so "one
 *      command installs TNA" was true for hooks only; the 12 skills stayed a
 *      manual `cp -r` in the docs.
 *
 * This test pins the contract:
 *   - `--refresh` reconciles an installed adapter with the shipped copy and
 *     records the content hash in the stamp (so doctor can verify later).
 *   - WITHOUT `--refresh`, an existing adapter is still left untouched, but the
 *     drift is NAMED (never silent).
 *   - consenting the floor component installs the skills into the harness's own
 *     discovery dir, and `--undo` removes exactly what it created.
 *
 * Seam: the onboarding CLI (a subprocess), asserting on files it leaves on disk.
 * HOME/USERPROFILE point at a temp dir, so a test can never touch the real
 * ~/.pi, ~/.omp or ~/.dsh on the machine running it.
 *
 * Zero dependencies. Run: node scripts/onboarding-refresh.test.mjs
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const ONB = join(HERE, 'onboarding.mjs');

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

const sha = (buf) => createHash('sha256').update(buf).digest('hex');

/** Run onboarding in a temp repo. `extraArgs` rides after the answers JSON. */
function onboard(dir, harnessDir, answers, extraArgs = []) {
  if (harnessDir !== null) mkdirSync(join(dir, harnessDir), { recursive: true });
  writeFileSync(join(dir, 'AGENTS.md'), '# project router\n');
  writeFileSync(join(dir, '.gitignore'), '.trust/\n');
  const fakeHome = join(dir, 'home');
  mkdirSync(fakeHome, { recursive: true });
  const r = spawnSync(process.execPath, [ONB, '--from-chat', JSON.stringify(answers), ...extraArgs], {
    cwd: dir, input: '', encoding: 'utf8', timeout: 120000,
    env: { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome },
  });
  return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

const ALL = { components: { floor: true, hooks: true, overlays: false, evidenceGate: true }, workflowChoice: 'tna-chain', mapSkills: [] };

// ---- AC1. --refresh reconciles a drifted adapter (the update path) ----
// The exact failure measured on this machine: an installed discipline adapter
// that differs from the shipped one and is silently kept forever.
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-refresh-'));
  const ext = join(dir, '.pi', 'extensions');
  mkdirSync(ext, { recursive: true });
  writeFileSync(join(ext, 'tna-veto.ts'), '// STALE ADAPTER FROM AN OLD RELEASE\n');

  const r = onboard(dir, '.pi', ALL, ['--refresh', '--adopt-legacy-adapters']);
  const canonical = readFileSync(join(ROOT, 'veto-hooks', 'pi', 'tna-veto.ts'));
  const installed = readFileSync(join(ext, 'tna-veto.ts'));

  check('AC1a --refresh exits 0', r.status === 0, r.out.slice(-400));
  check('AC1b the stale adapter is replaced by the shipped copy',
    installed.equals(canonical), `installed ${sha(installed).slice(0, 12)} vs canonical ${sha(canonical).slice(0, 12)}`);
  check('AC1c the receipt names the refresh, not "left untouched"',
    /refresh/i.test(r.out) && !/tna-veto\.ts.*left untouched/i.test(r.out), r.out.slice(-600));

  // The stamp records the content hash of what it wrote — doctor's only way to
  // notice drift later without guessing which file was current.
  const stamp = JSON.parse(readFileSync(join(dir, '.trust', 'onboarding.json'), 'utf8'));
  const hashes = stamp.did && stamp.did.adapterHashes ? stamp.did.adapterHashes : {};
  const recorded = Object.entries(hashes).find(([p]) => p.endsWith('tna-veto.ts'));
  check('AC1d the stamp records the adapter content hash',
    Boolean(recorded) && recorded[1] === sha(canonical), JSON.stringify(hashes).slice(0, 300));

  rmSync(dir, { recursive: true, force: true });
}

// ---- AC1e. An unregistered legacy adapter is preserved unless explicitly adopted ----
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-refresh-unregistered-'));
  const ext = join(dir, '.pi', 'extensions');
  mkdirSync(ext, { recursive: true });
  writeFileSync(join(ext, 'tna-veto.ts'), '// UNREGISTERED LEGACY COPY\n');

  const r = onboard(dir, '.pi', ALL, ['--refresh']);
  check('AC1e unregistered legacy adapter is preserved without explicit adoption',
    readFileSync(join(ext, 'tna-veto.ts'), 'utf8') === '// UNREGISTERED LEGACY COPY\n', r.out.slice(-700));
  check('AC1f the repair path names --adopt-legacy-adapters',
    /no ownership record/i.test(r.out) && /--adopt-legacy-adapters/.test(r.out), r.out.slice(-900));
  rmSync(dir, { recursive: true, force: true });
}

// ---- AC1g. A pre-existing custom copy is never laundered into installer ownership ----
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-refresh-launder-'));
  const ext = join(dir, '.pi', 'extensions');
  mkdirSync(ext, { recursive: true });
  writeFileSync(join(ext, 'tna-veto.ts'), '// OWNER COPY BEFORE FIRST INSTALL\n');
  const first = onboard(dir, '.pi', ALL);
  check('AC1g first install preserves the pre-existing owner copy',
    first.status === 0 && readFileSync(join(ext, 'tna-veto.ts'), 'utf8') === '// OWNER COPY BEFORE FIRST INSTALL\n', first.out.slice(-500));
  const stamp = JSON.parse(readFileSync(join(dir, '.trust', 'onboarding.json'), 'utf8'));
  check('AC1h first install does not record a custom copy as installer-owned',
    !Object.keys(stamp.did?.adapterHashes || {}).some((p) => p.endsWith('tna-veto.ts')), JSON.stringify(stamp.did?.adapterHashes ?? {}));
  const refresh = onboard(dir, null, ALL, ['--refresh']);
  check('AC1i refresh preserves the custom copy with no ownership record',
    refresh.status === 0 && readFileSync(join(ext, 'tna-veto.ts'), 'utf8') === '// OWNER COPY BEFORE FIRST INSTALL\n' && /no ownership record/i.test(refresh.out), refresh.out.slice(-800));
  rmSync(dir, { recursive: true, force: true });
}

// ---- AC2. Without --refresh the owner copy survives AND the drift is named ----
// Never clobber silently (AC5 of onboarding-layers.test.mjs still holds), but
// silence is what made a stale install look current.
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-refresh-keep-'));
  const ext = join(dir, '.pi', 'extensions');
  mkdirSync(ext, { recursive: true });
  writeFileSync(join(ext, 'tna-veto.ts'), '// OWNER EDITED\n');

  const r = onboard(dir, '.pi', ALL);
  check('AC2a the owner copy is left untouched without --refresh',
    readFileSync(join(ext, 'tna-veto.ts'), 'utf8') === '// OWNER EDITED\n', r.out.slice(-300));
  check('AC2b the drift is NAMED (the operator is told to run --refresh)',
    /differs|drift/i.test(r.out) && /--refresh/.test(r.out), r.out.slice(-800));
  rmSync(dir, { recursive: true, force: true });
}

// ---- AC3. Consenting the floor installs the skills into the harness dir ----
// "floor" is the component that quotes the MANDATORY skills into every session;
// quoting a skill that was never installed is the inert half-install.
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-skills-pi-'));
  const r = onboard(dir, '.pi', ALL);
  const skillsDir = join(dir, '.agents', 'skills');
  const has = (name) => existsSync(join(skillsDir, name, 'SKILL.md'));
  check('AC3a onboarding exits 0', r.status === 0, r.out.slice(-400));
  check('AC3b a canonical skill lands in the harness discovery dir', has('receipts'), skillsDir);
  check('AC3c the MANDATORY trio is present', has('expect-fail') && has('root-cause') && has('receipts'), skillsDir);
  check('AC3d the receipt reports how many skills were installed',
    /Skills:\s*\d+\s+installed/.test(r.out), r.out.slice(-600));

  const stamp = JSON.parse(readFileSync(join(dir, '.trust', 'onboarding.json'), 'utf8'));
  const copied = (stamp.did && stamp.did.skillsCopied) || [];
  check('AC3e the stamp records the skills it created (for --undo)', copied.length >= 3, JSON.stringify(copied).slice(0, 200));

  // --undo removes what it created.
  const u = spawnSync(process.execPath, [ONB, '--undo'], {
    cwd: dir, input: '', encoding: 'utf8', timeout: 120000,
    env: { ...process.env, HOME: join(dir, 'home'), USERPROFILE: join(dir, 'home') },
  });
  check('AC3f --undo exits 0', u.status === 0, `${u.stdout ?? ''}${u.stderr ?? ''}`.slice(-300));
  check('AC3g --undo removes the installed skills (no residue)', has('receipts') === false, skillsDir);
  rmSync(dir, { recursive: true, force: true });
}

// ---- AC4. A pre-existing skill is never overwritten ----
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-skills-keep-'));
  const skillsDir = join(dir, '.agents', 'skills');
  mkdirSync(join(skillsDir, 'receipts'), { recursive: true });
  writeFileSync(join(skillsDir, 'receipts', 'SKILL.md'), '# OWNER receipts\n');
  const r = onboard(dir, '.pi', ALL);
  check('AC4a onboarding exits 0 with a pre-existing skill', r.status === 0, r.out.slice(-300));
  check('AC4b the owner skill is left untouched',
    readFileSync(join(skillsDir, 'receipts', 'SKILL.md'), 'utf8') === '# OWNER receipts\n', r.out.slice(-300));
  rmSync(dir, { recursive: true, force: true });
}

// ---- AC5. dsh gets the skills where dsh actually reads them ----
// dsh reads $DSH_HOME/skills/<name>/SKILL.md — not .agents/skills.
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-skills-dsh-'));
  const r = onboard(dir, '.dsh', ALL);
  const home = join(dir, 'home');
  const dshSkills = join(home, '.dsh', 'skills');
  check('AC5a dsh onboarding exits 0', r.status === 0, r.out.slice(-400));
  check('AC5b skills land in ~/.dsh/skills (the dir dsh reads)',
    existsSync(join(dshSkills, 'receipts', 'SKILL.md')), dshSkills);
  rmSync(dir, { recursive: true, force: true });
}

// ---- AC6. pi keeps exactly ONE consuming owner (canonical-overlay) ----
// pi autoloads BOTH ~/.pi/agent/extensions and <project>/.pi/extensions. Two
// copies of the approval-consuming hooks fire on the same event: the first
// consumes the one-shot approval, the second denies it (doctor canonical-overlay
// warning, measured 2026-12-22 after a refresh copied both). When a user-wide
// install exists, refresh must maintain ONLY the user-wide copy; project-local
// is the fallback when no user-wide dir exists.
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-refresh-pi-userwide-'));
  const fakeHome = join(dir, 'home');
  const homeExt = join(fakeHome, '.pi', 'agent', 'extensions');
  mkdirSync(homeExt, { recursive: true });
  writeFileSync(join(homeExt, 'tna-veto.ts'), '// STALE USER-WIDE VETO\n');
  writeFileSync(join(homeExt, 'tna-discipline.ts'), '// STALE USER-WIDE DISCIPLINE\n');
  const r = onboard(dir, '.pi', ALL, ['--refresh', '--adopt-legacy-adapters']);
  const vetoCanon = readFileSync(join(ROOT, 'veto-hooks', 'pi', 'tna-veto.ts'));
  const discCanon = readFileSync(join(ROOT, 'veto-hooks', 'pi', 'tna-discipline.ts'));
  check('AC6a --refresh exits 0 with a user-wide pi install', r.status === 0, r.out.slice(-400));
  check('AC6b the user-wide copies are refreshed to the shipped bytes',
    readFileSync(join(homeExt, 'tna-veto.ts')).equals(vetoCanon) &&
    readFileSync(join(homeExt, 'tna-discipline.ts')).equals(discCanon), r.out.slice(-400));
  const projExt = join(dir, '.pi', 'extensions');
  check('AC6c no project-local .pi/extensions copy is created alongside it (one consuming owner)',
    !existsSync(join(projExt, 'tna-veto.ts')) && !existsSync(join(projExt, 'tna-discipline.ts')),
    `project dir exists=${existsSync(projExt)}`);
  rmSync(dir, { recursive: true, force: true });
}

// ---- AC7. Unregistered byte-identical skill copy heals its ownership record ----
// P1-1 project-local skill payload (2026-12-22): pre-ownership copies were
// skipped as "unregistered" forever even when their bytes equal the shipped
// copy — a refresh could never manage them. Canonical bytes cannot be a user
// edit, so refresh re-registers the record without rewriting; a modified copy
// still stays untouched.
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-refresh-skill-heal-'));
  const projSkill = join(dir, '.agents', 'skills', 'receipts');
  mkdirSync(projSkill, { recursive: true });
  cpSync(join(ROOT, 'skills', 'discipline', 'receipts'), projSkill, { recursive: true });
  const r = onboard(dir, '.pi', ALL, ['--refresh']);
  check('AC7a refresh exits 0', r.status === 0, r.out.slice(-400));
  check('AC7b a byte-identical unregistered skill copy is re-registered',
    /re-registered[^\n]*receipts/i.test(r.out), r.out.slice(-900));
  const registryPath = join(dir, 'home', '.tna', 'ownership.json');
  let registered = false;
  try {
    const reg = JSON.parse(readFileSync(registryPath, 'utf8'));
    registered = Object.keys(reg.resources || {}).some((k) => /\.agents\/skills\/receipts$/.test(k));
  } catch { /* reported */ }
  check('AC7c the ownership registry records the project-local skill dir', registered, registryPath);
  rmSync(dir, { recursive: true, force: true });
}

// ---- AC8. Legacy global OpenCode plugin is migrated when project-local owns ----
// P1-1 OpenCode global plugin (2026-12-22): older installs copied the veto
// plugin into ~/.config/opencode/plugins; opencode loads both user and project
// dirs, so after the project-local canonical copy exists the global one is a
// second approval-consuming registration. Refresh moves the installer-shaped
// global copy into a sibling backup dir (never deletes).
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-refresh-oc-global-'));
  const home = join(dir, 'home');
  const globalPlugins = join(home, '.config', 'opencode', 'plugins');
  mkdirSync(join(globalPlugins, 'tna-gate'), { recursive: true });
  writeFileSync(join(globalPlugins, 'tna-gate', 'index.js'), '// trust-no-agent legacy global tna-gate plugin copy\n');
  writeFileSync(join(globalPlugins, 'tna-gate.js'), '// trust-no-agent tna-gate shim\n');
  const r = onboard(dir, '.opencode', ALL, ['--refresh']);
  const backupDirs = existsSync(join(home, '.config', 'opencode'))
    ? readdirSync(join(home, '.config', 'opencode')).filter((n) => n.startsWith('plugins-tna-backup-'))
    : [];
  check('AC8a refresh moves the legacy global opencode plugin into a backup dir',
    r.status === 0 && !existsSync(join(globalPlugins, 'tna-gate')) && backupDirs.length === 1 &&
    existsSync(join(home, '.config', 'opencode', backupDirs[0], 'tna-gate', 'index.js')),
    `backups=${JSON.stringify(backupDirs)} out=${r.out.slice(-500)}`);
  check('AC8b the project-local canonical plugin is installed', existsSync(join(dir, '.opencode', 'plugins', 'tna-gate', 'index.js')));
  rmSync(dir, { recursive: true, force: true });
}

// ---- AC9. Stale Claude/Devin plugin cache versions are pruned ----
// P1-1 Claude marketplace/cache + Devin plugins_cache (2026-12-22): both CLIs
// keep every version dir they ever installed. Prune removes superseded
// trust-no-agent cache dirs: Claude keeps whatever installed_plugins.json
// references; Devin keeps the newest semver dir.
{
  const { pruneStalePluginCaches } = await import('./onboarding.mjs');
  const home = mkdtempSync(join(tmpdir(), 'tna-prune-home-'));
  const cBase = join(home, '.claude', 'plugins');
  const active = join(cBase, 'cache', 'trust-no-agent-local', 'trust-no-agent', '1.2.0');
  const stale = join(cBase, 'cache', 'trust-no-agent-local', 'trust-no-agent', '1.1.5');
  mkdirSync(active, { recursive: true });
  mkdirSync(stale, { recursive: true });
  writeFileSync(join(cBase, 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'trust-no-agent@trust-no-agent-local': [{ scope: 'user', installPath: active, version: '1.2.0' }] } }));
  const dBase = join(home, '.local', 'share', 'devin', 'cli', 'plugins_cache', 'cache', 'github.com_nadiwerk_trust-no-agent_plugin-x');
  const dOld = join(dBase, 'aaa');
  const dNew = join(dBase, 'bbb');
  for (const [dir, version] of [[dOld, '1.1.5'], [dNew, '1.2.0']]) {
    mkdirSync(join(dir, 'copilot'), { recursive: true });
    writeFileSync(join(dir, 'copilot', 'plugin.json'), JSON.stringify({ name: 'trust-no-agent', version }));
  }
  pruneStalePluginCaches({ home });
  check('AC9a Claude stale cache version removed, active kept', !existsSync(stale) && existsSync(active));
  check('AC9b Devin stale plugins_cache version removed, newest kept', !existsSync(dOld) && existsSync(dNew));
  rmSync(home, { recursive: true, force: true });
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
