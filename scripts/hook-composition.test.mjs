#!/usr/bin/env node
/**
 * Fail-first test for duplicate-hook composition detection (v1.1.2 hardening
 * T05, upstream gap report 2026-12-13, P1).
 *
 * Measured upstream AND on the reference machine itself: a canonical
 * user-level TNA hook and a compatibility/overlay adapter are wired for the
 * same lifecycle event (this machine's own ~/.config/devin/config.json wires
 * .tna/veto-hooks/devin/hook.mjs gate-hook AND .config/devin/scripts/hook.mjs
 * gate-hook on the same PreToolUse/UserPromptSubmit). Because approvals are
 * one-shot, the first hook consumes and the second denies — the operator
 * experiences a broken approval despite signing off.
 *
 * Required invariant:
 *   - doctor/setup detects duplicate TNA gate wiring per harness+event+target
 *   - findings classify exact-duplicate vs canonical+overlay vs intentional
 *   - approval-consuming surfaces (PreToolUse/UserPromptSubmit gate-hook)
 *     must have one clear owner — overlaps are reported with the safe repair
 *   - PostToolUse composition is intentional/acceptable, reported as such
 *   - a consumed-approval denial must EXPLAIN the composition possibility
 *   - user wiring is never silently disabled
 *
 * Zero dependencies. Run: node scripts/hook-composition.test.mjs
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

let scan = null;
let scanError = null;
try {
  scan = await import('./hook-composition.mjs');
} catch (e) { scanError = e; }

const CANONICAL = '/home/user/.tna/veto-hooks/devin/hook.mjs';
const COMPAT = '/home/user/.config/devin/scripts/hook.mjs';

function devinConfig(entries) {
  const dir = mkdtempSync(join(tmpdir(), 'tna-t05-cfg-'));
  const file = join(dir, 'config.json');
  writeFileSync(file, JSON.stringify({ version: 1, hooks: entries }, null, 2));
  return { dir, file, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
const group = (cmds) => ({ hooks: cmds.map((command) => ({ type: 'command', command })) });
const gh = (path) => `node "${path}" gate-hook`;

// ---- D-series: devin config scanning ----
{
  // D1: exact duplicate canonical wiring on PreToolUse
  const fx = devinConfig({ PreToolUse: [group([gh(CANONICAL), gh(CANONICAL)])] });
  const findings = scan ? scan.scanHookComposition({ configPath: fx.file }) : [];
  const dup = findings.filter((f) => f.event === 'PreToolUse' && f.classification === 'exact-duplicate');
  check('D1a an exact duplicate consuming registration is detected', dup.length >= 1, JSON.stringify(findings));
  check('D1b the finding is on an approval-consuming surface', dup[0]?.consuming === true);
  check('D1c the repair names the file the operator edits', dup[0]?.repair?.includes(fx.file) || dup[0]?.repair?.includes('config.json'), dup[0]?.repair);
  fx.cleanup();
}
{
  // D2: canonical + compatibility overlay (the measured machine composition)
  const fx = devinConfig({
    PreToolUse: [group([gh(CANONICAL)]), group([gh(COMPAT), `node "${COMPAT}" orchestrator-brief`])],
    UserPromptSubmit: [group([gh(CANONICAL), gh(COMPAT)])],
  });
  const findings = scan ? scan.scanHookComposition({ configPath: fx.file }) : [];
  const pre = findings.filter((f) => f.event === 'PreToolUse' && f.classification === 'canonical-overlay');
  const ups = findings.filter((f) => f.event === 'UserPromptSubmit' && f.classification === 'canonical-overlay');
  check('D2a the canonical+overlay overlap is detected on PreToolUse', pre.length === 1, JSON.stringify(findings));
  check('D2b the canonical+overlay overlap is detected on UserPromptSubmit', ups.length === 1);
  check('D2c both competing commands are named', pre[0]?.consumers?.length === 2 && pre[0].consumers.some((c) => c.includes('.tna')) && pre[0].consumers.some((c) => c.includes('.config')), JSON.stringify(pre[0]?.consumers));
  check('D2d non-consuming verbs (orchestrator-brief) never count as a competing owner',
    !findings.some((f) => JSON.stringify(f.consumers ?? []).includes('orchestrator-brief')));
  check('D2e the repair tells the operator to keep exactly one owner — never silently disable',
    /one|remove|delete|edit/i.test(pre[0]?.repair ?? ''), pre[0]?.repair);
  fx.cleanup();
}
{
  // D3: intentional PostToolUse composition is reported as acceptable
  const fx = devinConfig({
    PostToolUse: [group([gh(CANONICAL), gh(COMPAT), `node "${CANONICAL}" done-gate`])],
  });
  const findings = scan ? scan.scanHookComposition({ configPath: fx.file }) : [];
  const post = findings.filter((f) => f.event === 'PostToolUse');
  check('D3a PostToolUse composition is classified intentional, not a consuming overlap',
    post.length >= 1 && post.every((f) => f.classification === 'intentional-composition'), JSON.stringify(post));
  check('D3b intentional composition is not consuming', post.every((f) => f.consuming !== true));
  fx.cleanup();
}
{
  // D4: canonical-only wiring stays clean (control)
  const fx = devinConfig({
    PreToolUse: [group([gh(CANONICAL)])],
    UserPromptSubmit: [group([gh(CANONICAL)])],
    PostToolUse: [group([gh(CANONICAL)])],
  });
  const findings = scan ? scan.scanHookComposition({ configPath: fx.file }) : [];
  check('D4 canonical-only wiring produces zero findings (control)',
    scanError == null && findings.length === 0, scanError ? String(scanError).slice(0, 120) : JSON.stringify(findings));
  fx.cleanup();
}
{
  // D5: a well-formed config with NO tna wiring produces zero findings
  const fx = devinConfig({ PreToolUse: [group(['node "/x/other.mjs" thing'])] });
  const findings = scan ? scan.scanHookComposition({ configPath: fx.file }) : [];
  check('D5 non-tna wiring produces zero findings', scanError == null && findings.length === 0, scanError ? 'module absent — vacuous' : JSON.stringify(findings));
  fx.cleanup();
}

// ---- P-series: pi/omp filesystem overlap ----
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-t05-pi-'));
  const home = join(dir, 'home');
  mkdirSync(join(home, '.pi', 'agent', 'extensions'), { recursive: true });
  mkdirSync(join(dir, 'proj', '.pi', 'extensions'), { recursive: true });
  writeFileSync(join(home, '.pi', 'agent', 'extensions', 'tna-veto.ts'), '// user copy');
  writeFileSync(join(dir, 'proj', '.pi', 'extensions', 'tna-veto.ts'), '// project copy');
  const findings = scan ? scan.scanHookComposition({ cwd: join(dir, 'proj'), home }) : [];
  const pi = findings.filter((f) => f.harness === 'pi');
  check('P1a pi user+project copies are detected as an overlay composition', pi.length >= 1, JSON.stringify(findings));
  check('P1b the pi finding is on an approval-consuming surface', pi[0]?.consuming === true);
  check('P1c the pi finding names both copies', JSON.stringify(pi[0]?.consumers ?? []).includes('user') || pi[0]?.consumers?.length === 2, JSON.stringify(pi[0]));
  // control: project copy only
  rmSync(join(home, '.pi', 'agent', 'extensions', 'tna-veto.ts'));
  const solo = scan ? scan.scanHookComposition({ cwd: join(dir, 'proj'), home }) : [];
  check('P2 a project-only pi install produces no pi finding (control)', scanError == null && !solo.some((f) => f.harness === 'pi'), scanError ? 'module absent — vacuous' : JSON.stringify(solo));
  rmSync(dir, { recursive: true, force: true });
}

// ---- E-series: the consumed-approval denial explains the composition ----
{
  const { decideBefore } = await import('./tna-gate.mjs');
  const { prepareApproval, recordApproval, consumeApproval } = await import('./action-approval.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'tna-t05-deny-'));
  mkdirSync(join(dir, '.trust'), { recursive: true });
  writeFileSync(join(dir, '.trust', 'tna-gate-state.json'), JSON.stringify({ testPassFresh: true, recordedAt: new Date().toISOString() }));
  // The approval fingerprint binds the staged-diff state hash, so the fixture
  // must be a git repository whose staged state never changes between
  // prepare and the second evaluation — otherwise validation never reaches
  // the consumed tombstone this scenario exists to exercise.
  const { spawnSync: spawn } = await import('node:child_process');
  spawn('git', ['init', '-q'], { cwd: dir });
  writeFileSync(join(dir, 'x.txt'), 'x\n');
  spawn('git', ['add', 'x.txt'], { cwd: dir });
  // Prepare + approve + consume an approval for an exact commit, then evaluate
  // the same action again — the second evaluation is the second hook firing.
  const command = 'git commit -m x';
  const prep = prepareApproval({ hit: 'git commit', command, target: dir });
  recordApproval(prep.fingerprint, { root: dir });
  consumeApproval({ fingerprint: prep.fingerprint, root: dir });
  const verdict = decideBefore({ dir, tool: 'exec', args: { command } });
  check('E1a the second evaluation still denies (one-shot is never weakened)', verdict.allow === false, JSON.stringify(verdict));
  check('E1b the denial EXPLAINS the composition possibility and names doctor',
    /consumed/.test(verdict.reason) && /duplicate|second hook|composition/i.test(verdict.reason) && /doctor/.test(verdict.reason),
    verdict.reason);
  rmSync(dir, { recursive: true, force: true });
}

// ---- X-series: cross-file merged-surface composition (v1.1.3 T03, upstream
// P1): the real harness composes user config + project hooks into ONE
// effective surface per event. v1.1.2 scanned each file independently AND
// could not even parse the project format (bare event map, no hooks wrapper)
// — measured fixture: canonical in user config only, compatibility in project
// hooks.v1.json only, zero findings anywhere while both hooks fire. ----
function projectHooksFile(entries) {
  const dir = mkdtempSync(join(tmpdir(), 'tna-t03-proj-'));
  const file = join(dir, 'hooks.v1.json');
  writeFileSync(file, JSON.stringify(entries, null, 2));
  return { dir, file, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
{
  // X1: THE upstream fixture — canonical only in the user config (wrapped
  // format), compatibility overlay only in the project file (bare format).
  const user = devinConfig({ PreToolUse: [group([gh(CANONICAL)])] });
  const proj = projectHooksFile({ PreToolUse: [group([gh(COMPAT)])] });
  const findings = scan ? scan.scanHookComposition({ configPaths: [user.file, proj.file] }) : [];
  const overlays = findings.filter((f) => f.event === 'PreToolUse' && f.classification === 'canonical-overlay');
  check('X1a cross-file canonical+overlay composition is detected as canonical-overlay', overlays.length === 1, JSON.stringify(findings));
  check('X1b the finding is consuming (both hooks fire for the same approval)', overlays[0]?.consuming === true);
  check('X1c the repair names the exact file holding the overlay entry', Boolean(overlays[0]?.repair?.includes(proj.file)), overlays[0]?.repair);
  check('X1d both competing commands are named', overlays[0]?.consumers?.some((c) => c.includes('.tna')) && overlays[0]?.consumers?.some((c) => c.includes('.config')), JSON.stringify(overlays[0]?.consumers));
  user.cleanup(); proj.cleanup();
}
{
  // X2 control: canonical in user config, non-gate entries in project file.
  const user = devinConfig({ PreToolUse: [group([gh(CANONICAL)])] });
  const proj = projectHooksFile({ PreToolUse: [group(['node "/x/other.mjs" thing'])] });
  const findings = scan ? scan.scanHookComposition({ configPaths: [user.file, proj.file] }) : [];
  check('X2 canonical-only effective surface produces zero findings (control)', findings.length === 0, JSON.stringify(findings));
  user.cleanup(); proj.cleanup();
}
{
  // X3 control: compatibility fallback ONLY in the project file, user config
  // clean — a single owner, never a duplicate.
  const user = devinConfig({});
  const proj = projectHooksFile({ PreToolUse: [group([gh(COMPAT)])] });
  const findings = scan ? scan.scanHookComposition({ configPaths: [user.file, proj.file] }) : [];
  check('X3 project-fallback-only effective surface produces zero consuming findings', !findings.some((f) => f.consuming), JSON.stringify(findings));
  user.cleanup(); proj.cleanup();
}
{
  // X4: PostToolUse cross-file composition stays intentional, never consuming.
  const user = devinConfig({ PostToolUse: [group([gh(CANONICAL)])] });
  const proj = projectHooksFile({ PostToolUse: [group([gh(COMPAT)])] });
  const findings = scan ? scan.scanHookComposition({ configPaths: [user.file, proj.file] }) : [];
  const post = findings.filter((f) => f.event === 'PostToolUse');
  check('X4 PostToolUse cross-file overlap remains intentional-composition', post.length >= 1 && post.every((f) => f.classification === 'intentional-composition' && !f.consuming), JSON.stringify(findings));
  user.cleanup(); proj.cleanup();
}
{
  // X5: the bare project format is parsed at all — two distinct consuming
  // commands inside ONE bare-format file are a detectable overlay.
  const proj = projectHooksFile({ PreToolUse: [group([gh(CANONICAL), gh(COMPAT)])] });
  const findings = scan ? scan.scanHookComposition({ configPaths: [proj.file] }) : [];
  check('X5 the bare hooks.v1.json format is parsed (overlay inside one project file detected)',
    findings.some((f) => f.event === 'PreToolUse' && f.classification === 'canonical-overlay'), JSON.stringify(findings));
  proj.cleanup();
}
{
  // X6: exact duplicate spanning the merge — the same command string in BOTH
  // files is still exact-duplicate semantics.
  const user = devinConfig({ PreToolUse: [group([gh(CANONICAL)])] });
  const proj = projectHooksFile({ PreToolUse: [group([gh(CANONICAL)])] });
  const findings = scan ? scan.scanHookComposition({ configPaths: [user.file, proj.file] }) : [];
  const exact = findings.filter((f) => f.event === 'PreToolUse');
  check('X6 the identical command in both files is exact-duplicate, not overlay',
    exact.length >= 1 && exact.every((f) => f.classification === 'exact-duplicate'), JSON.stringify(findings));
  user.cleanup(); proj.cleanup();
}

// ---- G-series: doctor integration ----
{
  const { scanHookComposition } = scan ?? {};
  // Structural lane split: hook composition orchestration now lives in
  // doctor-structure-checks.mjs, so scan that implementation lane with the
  // entrypoint rather than pinning the pre-split file layout.
  const doctorSrc = readFileSync(join(HERE, 'doctor.mjs'), 'utf8') + readFileSync(join(HERE, 'doctor-structure-checks.mjs'), 'utf8');
  const checksSrc = readFileSync(join(HERE, 'doctor-checks.mjs'), 'utf8');
  check('G1 doctor consumes the composition scan (integration wiring exists)',
    /hook-composition/.test(doctorSrc) || /hook-composition/.test(checksSrc),
    'neither the doctor surface nor doctor-checks.mjs references hook-composition');
}
{
  // G2: end-to-end — doctor run in a fixture project with a composition-laden
  // user config reports the overlap and the repair, never silent.
  const { spawnSync } = await import('node:child_process');
  const dir = mkdtempSync(join(tmpdir(), 'tna-t05-doc-'));
  const home = join(dir, 'home');
  mkdirSync(join(home, '.config', 'devin'), { recursive: true });
  mkdirSync(join(dir, 'proj', '.trust'), { recursive: true });
  writeFileSync(join(dir, 'proj', 'AGENTS.md'), '# fixture\n');
  writeFileSync(join(home, '.config', 'devin', 'config.json'), JSON.stringify({
    version: 1,
    hooks: { PreToolUse: [group([gh(CANONICAL)]), group([gh(COMPAT)])] },
  }));
  const r = spawnSync(process.execPath, [join(HERE, 'doctor.mjs')], {
    cwd: join(dir, 'proj'), encoding: 'utf8', timeout: 120000,
    env: { ...process.env, HOME: home, USERPROFILE: home, APPDATA: join(home, 'nope') },
  });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  const compositionLines = out.split('\n').filter((l) => /composition|canonical-overlay/.test(l));
  check('G2a doctor reports the canonical-overlay overlap end-to-end',
    /canonical-overlay/.test(out), compositionLines.join(' | ').slice(0, 400) || out.slice(-300));
  check('G2b the doctor output carries the repair guidance',
    /keep exactly one gate-hook owner/.test(out), compositionLines.join(' | ').slice(0, 400));
  check('G2c control: a clean home produces no overlap warning',
    (() => {
      const clean = mkdtempSync(join(tmpdir(), 'tna-t05-docclean-'));
      mkdirSync(join(clean, 'proj', '.trust'), { recursive: true });
      writeFileSync(join(clean, 'proj', 'AGENTS.md'), '# fixture\n');
      const r2 = spawnSync(process.execPath, [join(HERE, 'doctor.mjs')], {
        cwd: join(clean, 'proj'), encoding: 'utf8', timeout: 120000,
        env: { ...process.env, HOME: join(clean, 'home'), USERPROFILE: join(clean, 'home') },
      });
      const out2 = `${r2.stdout ?? ''}${r2.stderr ?? ''}`;
      rmSync(clean, { recursive: true, force: true });
      return !/canonical-overlay/.test(out2);
    })());
  rmSync(dir, { recursive: true, force: true });
}

{
  // X7 end-to-end: the EXACT upstream composition — canonical only in the user
  // config, compatibility only in the project's .devin/hooks.v1.json. Doctor
  // must report the cross-file overlap; v1.1.2 was blind to it twice over
  // (independent scans + unparsable bare format).
  const { spawnSync } = await import('node:child_process');
  const dir = mkdtempSync(join(tmpdir(), 'tna-t03-doc-'));
  const home = join(dir, 'home');
  mkdirSync(join(home, '.config', 'devin'), { recursive: true });
  mkdirSync(join(dir, 'proj', '.devin'), { recursive: true });
  mkdirSync(join(dir, 'proj', '.trust'), { recursive: true });
  writeFileSync(join(dir, 'proj', 'AGENTS.md'), '# fixture\n');
  writeFileSync(join(home, '.config', 'devin', 'config.json'), JSON.stringify({
    version: 1,
    hooks: { PreToolUse: [group([gh(CANONICAL)])] },
  }));
  writeFileSync(join(dir, 'proj', '.devin', 'hooks.v1.json'), JSON.stringify({
    PreToolUse: [group([gh(COMPAT)])],
  }));
  const r = spawnSync(process.execPath, [join(HERE, 'doctor.mjs')], {
    cwd: join(dir, 'proj'), encoding: 'utf8', timeout: 120000,
    env: { ...process.env, HOME: home, USERPROFILE: home, APPDATA: join(home, 'nope') },
  });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  check('X7a doctor reports the cross-file canonical-overlay end-to-end', /canonical-overlay/.test(out), out.split('\n').filter((l) => /composition|overlay/.test(l)).join(' | ').slice(0, 400) || out.slice(-300));
  check('X7b the doctor output names the project hooks file as the edit target', out.includes('hooks.v1.json'), out.split('\n').filter((l) => /repair|hooks/.test(l)).join(' | ').slice(0, 400));
  rmSync(dir, { recursive: true, force: true });
}


// ---- PC-series: devin plugin-cache composition (ticket 01) ----
// Devin loads plugin hook manifests from the versioned plugins_cache in
// addition to ~/.config/devin/config.json. The measured overlap is canonical
// user wiring plus the plugin's own gate-hook registration; both consume the
// same one-shot approval unless the scan composes both files.
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-t01-pcache-'));
  const home = join(dir, 'home');
  const cfgFile = join(home, '.config', 'devin', 'config.json');
  const pluginFile = join(home, '.local', 'share', 'devin', 'cli', 'plugins_cache', 'cache', 'tna', 'abc', 'hooks', 'hooks.json');
  mkdirSync(dirname(cfgFile), { recursive: true });
  mkdirSync(dirname(pluginFile), { recursive: true });
  const canonical = `node "${join(home, '.tna', 'veto-hooks', 'devin', 'hook.mjs')}" gate-hook`;
  const pluginGate = 'node "${CLAUDE_PLUGIN_ROOT}/scripts/gate-hook.mjs"';
  writeFileSync(cfgFile, JSON.stringify({
    version: 1,
    hooks: {
      PreToolUse: [group([canonical])],
      UserPromptSubmit: [group([canonical])],
    },
  }));
  writeFileSync(pluginFile, JSON.stringify({
    hooks: {
      PreToolUse: [group([pluginGate])],
      UserPromptSubmit: [group([pluginGate])],
    },
  }));

  const inputs = scan?.defaultCompositionInputs?.({ home });
  check('PC1 default composition inputs include the versioned plugins_cache hooks manifest',
    Boolean(inputs?.configPaths?.includes(pluginFile)), JSON.stringify(inputs?.configPaths));
  const findings = scan && inputs ? scan.scanHookComposition(inputs) : [];
  for (const event of ['PreToolUse', 'UserPromptSubmit']) {
    const hit = findings.find((f) => f.event === event && f.classification === 'canonical-overlay');
    check(`PC2 ${event} plugin-cache + config composition is canonical-overlay`, Boolean(hit), JSON.stringify(findings));
    check(`PC3 ${event} finding names both exact files`, Boolean(hit) && JSON.stringify(hit).includes(cfgFile) && JSON.stringify(hit).includes(pluginFile), JSON.stringify(hit));
  }
  rmSync(dir, { recursive: true, force: true });
}
{
  // Control: config-only wiring is one owner, even though the plugin cache
  // location is scanned when present.
  const dir = mkdtempSync(join(tmpdir(), 'tna-t01-pclean-'));
  const home = join(dir, 'home');
  const cfgFile = join(home, '.config', 'devin', 'config.json');
  mkdirSync(dirname(cfgFile), { recursive: true });
  const canonical = `node "${join(home, '.tna', 'veto-hooks', 'devin', 'hook.mjs')}" gate-hook`;
  writeFileSync(cfgFile, JSON.stringify({
    version: 1,
    hooks: { PreToolUse: [group([canonical])], UserPromptSubmit: [group([canonical])] },
  }));
  const inputs = scan?.defaultCompositionInputs?.({ home });
  const findings = scan && inputs ? scan.scanHookComposition(inputs) : [];
  check('PC4 config-only wiring produces zero composition findings (control)', findings.length === 0, JSON.stringify(findings));
  rmSync(dir, { recursive: true, force: true });
}


// ---- SC-series: stale Devin plugin-cache versions (ticket 04) ----
// Devin's plugins_cache is versioned. Upgrades can leave older trust-no-agent
// trees beside the newest one; doctor must name the stale directories for the
// operator, never auto-delete shared CLI state.
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-t04-stalecache-'));
  const home = join(dir, 'home');
  const pluginDir = join(home, '.local', 'share', 'devin', 'cli', 'plugins_cache', 'cache', 'trust-no-agent');
  for (const version of ['1.1.1', '1.1.3', '1.1.4']) {
    mkdirSync(join(pluginDir, version), { recursive: true });
    writeFileSync(join(pluginDir, version, 'plugin.json'), JSON.stringify({ version }));
  }
  const findings = scan?.scanStaleDevinPluginCaches?.(home) ?? [];
  check('SC1 three cached trust-no-agent versions produce one stale-cache finding',
    findings.length === 1, JSON.stringify(findings));
  const hit = findings[0];
  check('SC2 newest is the highest semver cached version',
    hit?.newest?.version === '1.1.4', JSON.stringify(hit?.newest));
  const staleDirs = (hit?.stale ?? []).map((entry) => entry.dir);
  check('SC3 stale names the 1.1.1 and 1.1.3 directories',
    staleDirs.includes(join(pluginDir, '1.1.1')) && staleDirs.includes(join(pluginDir, '1.1.3')) && staleDirs.length === 2,
    JSON.stringify(hit?.stale));
  check('SC4 repair guidance names exact stale directories without deleting them',
    typeof hit?.repair === 'string' && hit.repair.includes(join(pluginDir, '1.1.1')) && hit.repair.includes(join(pluginDir, '1.1.3')) && !/deleted/i.test(hit.repair),
    String(hit?.repair));
  rmSync(dir, { recursive: true, force: true });
}
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-t04-onecache-'));
  const home = join(dir, 'home');
  const versionDir = join(home, '.local', 'share', 'devin', 'cli', 'plugins_cache', 'cache', 'trust-no-agent', '1.1.4');
  mkdirSync(versionDir, { recursive: true });
  writeFileSync(join(versionDir, 'plugin.json'), JSON.stringify({ version: '1.1.4' }));
  const findings = scan?.scanStaleDevinPluginCaches?.(home) ?? [];
  check('SC5 one cached trust-no-agent version produces zero findings (control)',
    findings.length === 0, JSON.stringify(findings));
  rmSync(dir, { recursive: true, force: true });
}
{
  // A republished tag can leave two caches reporting the same version. Semver
  // cannot order them, so the tie-break must follow install recency; readdir
  // order is filesystem-defined and can name the older cache "newest".
  const dir = mkdtempSync(join(tmpdir(), 'tna-t04-sameversion-'));
  const home = join(dir, 'home');
  const pluginDir = join(home, '.local', 'share', 'devin', 'cli', 'plugins_cache', 'cache', 'trust-no-agent');
  const older = join(pluginDir, 'a-older');
  const newer = join(pluginDir, 'b-newer');
  const olderTime = new Date('2026-12-16T09:00:00Z');
  const newerTime = new Date('2026-12-16T13:00:00Z');
  for (const [cacheDir, stamp] of [[older, olderTime], [newer, newerTime]]) {
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(join(cacheDir, 'plugin.json'), JSON.stringify({ version: '1.1.5' }));
    utimesSync(cacheDir, stamp, stamp);
  }
  const findings = scan?.scanStaleDevinPluginCaches?.(home) ?? [];
  const hit = findings[0];
  check('SC6 equal cached versions order by install recency, not readdir order',
    hit?.newest?.dir === newer, JSON.stringify(hit?.newest));
  check('SC7 repair keeps the newest equal-version cache and names the older one',
    typeof hit?.repair === 'string' && hit.repair.includes(`keep ${newer}`) && hit.repair.includes(older),
    String(hit?.repair));
  rmSync(dir, { recursive: true, force: true });
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
