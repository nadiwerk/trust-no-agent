#!/usr/bin/env node
/**
 * Fail-first test for the FULL-LAYER onboarding (2026-10-25).
 *
 * WHY THIS EXISTS
 * ---------------
 * The adapters worked, but the INSTALL path did not deliver them. Measured
 * 2026-10-25 on a clean machine state:
 *
 *   1. `detectHarness()` had no `dsh` branch at all — it checked .opencode,
 *      .omp, .pi, ~/.codex/config.toml, ~/.claude, ~/.omo. A DeepSeek Harness
 *      user got NO hooks, NO profile patch, NO receipt line: dsh support was
 *      purely manual, which is how the whole session's work landed here.
 *   2. The hooks component copied only `tna-veto.ts` for omp/pi. The discipline
 *      adapter (floor + mandatory-gate + done-gate) had no copy path, so a fresh
 *      install shipped ONE of four layers.
 *   3. `--undo` reversed only what it knew about, so anything new copied would
 *      become residue.
 *
 * This test pins the install contract: for each of omp / pi / dsh, consenting to
 * the hooks component must place EVERY adapter the harness needs, and --undo
 * must remove exactly what it placed.
 *
 * Seam: the onboarding CLI (a subprocess), asserting on the files it leaves on
 * disk. Never on internals.
 *
 * Zero dependencies. Run: node scripts/onboarding-layers.test.mjs
 */
import { spawnSync } from 'node:child_process';
import { gitSpawn } from './test-fixtures/hermetic-git.mjs';
import { moduleClosureNames } from './payload-closure.mjs';
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const ONB = join(HERE, 'onboarding.mjs');

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

/** Run onboarding in a temp repo. `--from-chat` carries the consent answers.
 *  HOME/USERPROFILE point at a temp dir so a test can never touch the real
 *  ~/.omp, ~/.pi or ~/.dsh on the machine running it. */
function onboard(dir, harnessDir, answers) {
  if (harnessDir !== null) mkdirSync(join(dir, harnessDir), { recursive: true });
  writeFileSync(join(dir, 'AGENTS.md'), '# project router\n');
  writeFileSync(join(dir, '.gitignore'), '.trust/\n');
  const fakeHome = join(dir, 'home');
  mkdirSync(fakeHome, { recursive: true });
  const r = spawnSync(process.execPath, [ONB, '--from-chat', JSON.stringify(answers)], {
    cwd: dir, input: '', encoding: 'utf8', timeout: 120000,
    env: { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome, APPDATA: fakeHome, CLAUDE_PLUGIN_ROOT: '' },
  });
  return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

const ALL_LAYERS = { components: { floor: true, hooks: true, overlays: false, evidenceGate: true }, workflowChoice: 'tna-chain', mapSkills: [] };

// ---- AC1. pi: every adapter the harness needs ----
// pi has no plugin installer for local hooks, so the extension dir is the whole
// install: veto (the blocking layer) AND discipline (floor + mandatory + done).
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-layers-pi-'));
  const r = onboard(dir, '.pi', ALL_LAYERS);
  const ext = join(dir, '.pi', 'extensions');
  check('AC1a pi onboarding exits 0', r.status === 0, r.out.slice(-400));
  check('AC1b pi gets the veto adapter', existsSync(join(ext, 'tna-veto.ts')), r.out.slice(-300));
  check('AC1c pi gets the discipline adapter (floor + mandatory + done)', existsSync(join(ext, 'tna-discipline.ts')), r.out.slice(-300));
  check('AC1d the receipt names all four layers, not just the veto',
    /floor|mandatory|discipline/i.test(r.out), r.out.slice(-500));
  rmSync(dir, { recursive: true, force: true });
}

// ---- AC2. omp: same adapters at the home hook dir ----
{
  check('AC2a omp veto adapter is shipped', existsSync(join(ROOT, 'veto-hooks', 'omp', 'tna-veto.ts')));
  check('AC2b omp discipline adapter is shipped', existsSync(join(ROOT, 'veto-hooks', 'omp', 'tna-discipline.ts')));
  check('AC2c omp stop-gate adapter is shipped', existsSync(join(ROOT, 'veto-hooks', 'omp', 'tna-receipts-gate.ts')));
  check('AC2d omp manual install docs copy all three adapters',
    (() => {
      try {
        const text = readFileSync(join(ROOT, 'docs', 'installation.md'), 'utf8');
        return ['tna-veto.ts', 'tna-discipline.ts', 'tna-receipts-gate.ts'].every((f) =>
          new RegExp(`veto-hooks/omp/${f.replace(/\./g, '\\.')}.*?\\.omp/agent/(hooks/pre|extensions)/${f.replace(/\./g, '\\.')}`, 's').test(text));
      } catch { return false; }
    })());
}

// ---- AC3. dsh: detected, patched, and every profile wired ----
// The gap that mattered most: no dsh branch at all.
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-layers-dsh-'));
  const r = onboard(dir, '.dsh', ALL_LAYERS);
  check('AC3a dsh onboarding exits 0', r.status === 0, r.out.slice(-400));
  check('AC3b dsh is DETECTED as its own harness (not "unknown")',
    /harness dsh/.test(r.out), r.out.slice(-500));

  const profileDir = join(dir, '.dsh', 'profiles', 'acp');
  const patch = join(profileDir, 'cordis.patch.yml');
  check('AC3c the acp profile gets a cordis.patch.yml', existsSync(patch), profileDir);
  if (existsSync(patch)) {
    const body = readFileSync(patch, 'utf8');
    check('AC3d the patch registers tna-veto', /tna-veto/.test(body), body.slice(0, 400));
    check('AC3e the patch registers tna-discipline', /tna-discipline/.test(body), body.slice(0, 400));
  }
  check('AC3f the veto plugin file lands beside the profile', existsSync(join(profileDir, 'plugins', 'tna-veto.mjs')));
  check('AC3g the discipline plugin file lands beside the profile', existsSync(join(profileDir, 'plugins', 'tna-discipline.mjs')));
  rmSync(dir, { recursive: true, force: true });
}

// ---- AC4. --undo leaves no residue ----
// Whatever onboarding placed must be reversible; an install that cannot be
// undone is a trap, and the stamp is the record of what it placed.
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-layers-undo-'));
  const r1 = onboard(dir, '.pi', ALL_LAYERS);
  check('AC4a install exits 0', r1.status === 0, r1.out.slice(-300));
  const ext = join(dir, '.pi', 'extensions');
  check('AC4b both adapters present before undo',
    existsSync(join(ext, 'tna-veto.ts')) && existsSync(join(ext, 'tna-discipline.ts')));

  const r2 = spawnSync(process.execPath, [ONB, '--undo'], {
    cwd: dir, input: '', encoding: 'utf8', timeout: 120000,
    env: { ...process.env, HOME: join(dir, 'home'), USERPROFILE: join(dir, 'home') },
  });
  check('AC4c undo exits 0', r2.status === 0, `${r2.stdout ?? ''}${r2.stderr ?? ''}`.slice(-300));
  check('AC4d the veto adapter is removed', existsSync(join(ext, 'tna-veto.ts')) === false);
  check('AC4e the discipline adapter is removed', existsSync(join(ext, 'tna-discipline.ts')) === false);
  check('AC4f the stamp is gone', existsSync(join(dir, '.trust', 'onboarding.json')) === false);
  rmSync(dir, { recursive: true, force: true });
}

// ---- AC5. A pre-existing copy is never clobbered ----
// The owner may have edited their adapter; onboarding must not overwrite it.
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-layers-keep-'));
  mkdirSync(join(dir, '.pi', 'extensions'), { recursive: true });
  writeFileSync(join(dir, '.pi', 'extensions', 'tna-veto.ts'), '// OWNER EDITED\n');
  const r = onboard(dir, '.pi', ALL_LAYERS);
  check('AC5a onboarding exits 0 with a pre-existing adapter', r.status === 0, r.out.slice(-300));
  check('AC5b the owner copy is left untouched',
    readFileSync(join(dir, '.pi', 'extensions', 'tna-veto.ts'), 'utf8') === '// OWNER EDITED\n');
  rmSync(dir, { recursive: true, force: true });
}

// ---- AC6. devin: adapter + gate runtime + config wiring + a TWO-SIDED veto ----
// The devin/agy/gemini adapters were live-proven but had no install path:
// detectHarness did not know them, adaptersFor copied zero files, and no config
// was ever written. Consent must land the adapter, its gate runtime under
// ~/.tna (the adapters resolve ../../plugin/scripts/gate-hook.mjs), the hook
// entries in the harness's own config, and the veto must be observed denying
// AND allowing — a deny-only gate cannot be told from a broken one.
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-layers-devin-'));
  const r = onboard(dir, '.devin', ALL_LAYERS);
  const home = join(dir, 'home');
  const tna = join(home, '.tna');
  check('AC6a devin onboarding exits 0', r.status === 0, r.out.slice(-400));
  const hook = join(tna, 'veto-hooks', 'devin', 'hook.mjs');
  check('AC6b devin adapter installed under ~/.tna', existsSync(hook), r.out.slice(-300));
  const imp = spawnSync(process.execPath, ['--input-type=module', '-e',
    `await import(${JSON.stringify(pathToFileURL(join(tna, 'plugin', 'scripts', 'onboarding.mjs')).href)}); console.log('ok');`], { encoding: 'utf8', timeout: 30000 });
  check('AC6c2 installed onboarding runtime resolves its complete module closure',
    imp.status === 0 && /ok/.test(imp.stdout ?? ''),
    `status=${imp.status} ${(imp.stderr ?? '').slice(0, 400)}`);
  check('AC6d scripts/reinject.mjs installed for the reinject target', existsSync(join(tna, 'scripts', 'reinject.mjs')));
  const cfgPath = join(home, 'devin', 'config.json');
  check('AC6e devin config.json written', existsSync(cfgPath), r.out.slice(-300));
  let cfg = {};
  try { cfg = JSON.parse(readFileSync(cfgPath, 'utf8')); } catch { /* reported above */ }
  const evCmds = (ev) => (cfg?.hooks?.[ev] ?? []).flatMap((g) => (g?.hooks ?? []).map((h) => String(h?.command ?? ''))).join(' | ');
  const DEVIN_CMD = /devin[\\/]hook\.mjs" gate-hook/;
  check('AC6f SessionStart wires the floor (reinject target)',
    /devin[\\/]hook\.mjs" reinject/.test(evCmds('SessionStart')), evCmds('SessionStart'));
  check('AC6g PreToolUse wires the veto (gate-hook target)', DEVIN_CMD.test(evCmds('PreToolUse')), evCmds('PreToolUse'));
  check('AC6h PostToolUse wires the evidence recorder', DEVIN_CMD.test(evCmds('PostToolUse')), evCmds('PostToolUse'));
  check('AC6i UserPromptSubmit wires the mandatory gate', DEVIN_CMD.test(evCmds('UserPromptSubmit')), evCmds('UserPromptSubmit'));
  check('AC6j the receipt names what devin actually got (no generic fallback claim)',
    !/veto hooks ship with the harness plugin/.test(r.out) && /veto/i.test(r.out), r.out.slice(-400));

  // Subject-verified: run the INSTALLED adapter, deny side first.
  const hookRun = (target, payload) => spawnSync(process.execPath, [hook, target], {
    input: JSON.stringify(payload), cwd: dir, encoding: 'utf8', timeout: 30000,
    env: { ...process.env, DEVIN_PROJECT_DIR: dir },
  });
  const promptProbe = hookRun('gate-hook', {
    hook_event_name: 'UserPromptSubmit', prompt: 'buat branch dan worktree untuk fitur ini', cwd: dir,
  });
  check('AC6i2 the installed devin prompt gate surfaces a registry recommendation',
    /slice-it/.test(promptProbe.stdout ?? '') && /skill recommendations/i.test(promptProbe.stdout ?? ''),
    `status=${promptProbe.status} out=${(promptProbe.stdout ?? '').slice(0, 300)}`);
  const deny = hookRun('gate-hook', {
    hook_event_name: 'PreToolUse', tool_name: 'exec', tool_input: { command: 'git commit -m x' }, cwd: dir,
  });
  check('AC6k installed veto denies a commit with no fresh evidence',
    /"decision":"block"/.test(deny.stdout ?? ''), `status=${deny.status} out=${(deny.stdout ?? '').slice(0, 200)}`);
  // The allow side: a passing test run through exec/PostToolUse must RECORD
  // evidence — the exact path that never worked while devin's `exec` stayed
  // unmapped (SHELL_TOOLS has no 'exec', so observeAfter recorded nothing and
  // the veto could only ever deny).
  hookRun('gate-hook', {
    hook_event_name: 'PostToolUse', tool_name: 'exec', tool_input: { command: 'npm test' },
    tool_response: { exitCode: 0, output: '3 passed' }, cwd: dir,
  });
  const allow = hookRun('gate-hook', {
    hook_event_name: 'PreToolUse', tool_name: 'exec', tool_input: { command: 'git commit -m x' }, cwd: dir,
  });
  check('AC6l the same commit is ALLOWED after a recorded test pass (two-sided, not a permanent block)',
    !/"decision":"block"/.test(allow.stdout ?? ''), `status=${allow.status} out=${(allow.stdout ?? '').slice(0, 200)}`);

  // The floor: copy the real router files so reinject has both sections, then
  // the SessionStart path must emit additionalContext — not silence.
  writeFileSync(join(dir, 'AGENTS.md'), readFileSync(join(ROOT, 'AGENTS.md'), 'utf8'));
  writeFileSync(join(dir, 'WORKFLOW.md'), readFileSync(join(ROOT, 'WORKFLOW.md'), 'utf8'));
  const fl = hookRun('reinject', { hook_event_name: 'SessionStart', cwd: dir });
  check('AC6m the floor reinjects as additionalContext on SessionStart',
    /additionalContext/.test(fl.stdout ?? ''), `status=${fl.status} out=${(fl.stdout ?? '').slice(0, 160)} err=${(fl.stderr ?? '').slice(0, 160)}`);

  // Denial-text closure: when the gate blocks, its reason text tells the user
  // to run `node scripts/<module>.mjs` — in an adopted install that spelling
  // resolves to the installed payload's scripts dir. Every module so named
  // must actually ship in the runtime set, or the instruction is a dead end
  // exactly when the user is blocked (found live 2026-12-12: would-deny.mjs,
  // the ONLY prepare/record channel, was absent from ~/.tna because nothing
  // pinned GATE_RUNTIME membership against the text the user reads).
  {
    const scriptsDir = join(tna, 'plugin', 'scripts');
    const referenced = new Set();
    for (const f of readdirSync(scriptsDir).filter((x) => x.endsWith('.mjs'))) {
      for (const m of readFileSync(join(scriptsDir, f), 'utf8').matchAll(/node scripts\/([a-z0-9-]+)\.mjs/g)) referenced.add(m[1]);
    }
    const missing = [...referenced].filter((mod) => !existsSync(join(scriptsDir, `${mod}.mjs`)));
    check('AC6o every module named in the runtime denial text is itself installed',
      missing.length === 0, `referenced but missing: ${missing.join(', ')}`);
  }

  // output-trim mandatory layer: config entry, runtime closure, live target.
  {
    const allCmds = Object.values(cfg?.hooks ?? {}).flatMap((groups) => groups.flatMap((g) => (g?.hooks ?? []).map((h) => String(h?.command ?? ''))));
    check('AC6p devin config wires the output-trim PreToolUse target',
      /devin[\\/]hook\.mjs" output-trim/.test(evCmds('PreToolUse')), evCmds('PreToolUse'));
    check('AC6q output-trim runtime and core ship under ~/.tna',
      existsSync(join(tna, 'plugin', 'scripts', 'output-trim.mjs')) &&
        existsSync(join(tna, 'plugin', 'scripts', 'output-trim-core.mjs')));
    const trim = hookRun('output-trim', {
      hook_event_name: 'PreToolUse', tool_name: 'exec', tool_input: { command: 'node emit.mjs' }, cwd: dir,
    });
    check('AC6r installed devin output-trim target emits updatedInput',
      /"updatedInput"/.test(trim.stdout ?? '') && /--wrap/.test(trim.stdout ?? ''),
      `status=${trim.status} out=${(trim.stdout ?? '').slice(0, 200)} err=${(trim.stderr ?? '').slice(0, 160)}`);
  }

  // Drift visibility: the doctor reads this table for the AD check.
  process.env.USERPROFILE = home; process.env.HOME = home; process.env.APPDATA = home;
  try {
    const { detectInstalledAdapters } = await import('./onboarding.mjs');
    const devinGroup = detectInstalledAdapters(dir).groups.find((g) => g.harness === 'devin');
    check('AC6n doctor sees the devin adapter as installed+current',
      Boolean(devinGroup) && devinGroup.adapters.some((a) => /devin[\\/]hook\.mjs$/.test(a.path) && a.state === 'current'),
      JSON.stringify(devinGroup ?? null).slice(0, 200));
  } finally { /* dir removed after undo check below */ }
  {
    const undo = spawnSync(process.execPath, [ONB, '--undo'], {
      cwd: dir, input: '', encoding: 'utf8', timeout: 120000,
      env: { ...process.env, HOME: home, USERPROFILE: home, APPDATA: home, CLAUDE_PLUGIN_ROOT: '' },
    });
    let cfgUndo = {};
    try { cfgUndo = JSON.parse(readFileSync(cfgPath, 'utf8')); } catch { /* reported */ }
    const undoCmds = Object.values(cfgUndo?.hooks ?? {}).flatMap((groups) => groups.flatMap((g) => (g?.hooks ?? []).map((h) => String(h?.command ?? ''))));
    check('AC6s undo removes the TNA-owned output-trim wiring',
      undo.status === 0 && !undoCmds.some((c) => /devin[\\/]hook\.mjs" output-trim/.test(c)),
      `status=${undo.status} cmds=${undoCmds.join(' | ').slice(0, 200)}`);
    rmSync(dir, { recursive: true, force: true });
  }
}

// ---- AC6x. TKT-195: nested payload copies must resolve shipped sources (dev layout) ----
// Repro of the false-drift bug: the detector copy inside plugin/scripts resolves
// ROOT to repo/plugin, where veto-hooks/ does not exist — shipped hashed to ''
// and every installed adapter read as drift. Fixture = real dev layout in miniature.
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-layers-drift-'));
  const home = join(dir, 'home');
  process.env.USERPROFILE = home; process.env.HOME = home; process.env.APPDATA = home;
  try {
    const repo = join(dir, 'repo');
    mkdirSync(join(repo, 'veto-hooks', 'pi'), { recursive: true });
    mkdirSync(join(repo, 'plugin', 'scripts'), { recursive: true });
    writeFileSync(join(repo, 'veto-hooks', 'pi', 'tna-veto.ts'), 'export const x = 1;\n');
    for (const file of moduleClosureNames(join(HERE, 'onboarding.mjs')).names) {
      writeFileSync(join(repo, 'plugin', 'scripts', file), readFileSync(join(ROOT, 'scripts', file), 'utf8'));
    }
    const proj = join(dir, 'proj');
    mkdirSync(join(proj, '.pi', 'extensions'), { recursive: true });
    writeFileSync(join(proj, '.pi', 'extensions', 'tna-veto.ts'), 'export const x = 1;\n');
    const loadNested = (n) => import(pathToFileURL(join(repo, 'plugin', 'scripts', 'onboarding.mjs')).href + '?v=' + n);
    const piState = (mod) => mod.detectInstalledAdapters(proj).groups.find((g) => g.harness === 'pi')?.adapters?.[0];

    const clean = piState(await loadNested(1));
    check('AC6x1 nested copy: byte-identical adapter reads current, not drift',
      clean?.state === 'current' && typeof clean?.shipped === 'string' && clean.shipped.length > 0,
      JSON.stringify(clean ?? null).slice(0, 200));

    writeFileSync(join(proj, '.pi', 'extensions', 'tna-veto.ts'), 'export const x = 1;\n// user edit\n');
    const dirty = piState(await loadNested(2));
    check('AC6x2 nested copy: a controlled one-line edit reads drift (real signal preserved)',
      dirty?.state === 'drift', JSON.stringify(dirty ?? null).slice(0, 200));

    rmSync(join(repo, 'veto-hooks'), { recursive: true, force: true });
    const noSrc = piState(await loadNested(3));
    check('AC6x3 shipped source absent reads source-missing — a category distinct from drift',
      noSrc?.state === 'source-missing', JSON.stringify(noSrc ?? null).slice(0, 200));
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

// ---- AC7. antigravity: named hook group merged, never clobbered ----
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-layers-agy-'));
  const home = join(dir, 'home');
  // Home marker, plus a FOREIGN group that must survive the merge byte-for-byte.
  mkdirSync(join(home, '.gemini', 'config'), { recursive: true });
  writeFileSync(join(home, '.gemini', 'config', 'hooks.json'), JSON.stringify({
    'orca-status': { SessionStart: [{ hooks: [{ type: 'command', command: 'node orca.mjs' }] }] },
  }));
  const r = onboard(dir, null, ALL_LAYERS);
  const tna = join(home, '.tna');
  check('AC7a agy onboarding exits 0', r.status === 0, r.out.slice(-400));
  const hook = join(tna, 'veto-hooks', 'antigravity', 'hook.mjs');
  check('AC7b agy adapter installed under ~/.tna', existsSync(hook), r.out.slice(-300));
  check('AC7c gate runtime installed', existsSync(join(tna, 'plugin', 'scripts', 'gate-hook.mjs')));
  let cfg = {};
  try { cfg = JSON.parse(readFileSync(join(home, '.gemini', 'config', 'hooks.json'), 'utf8')); } catch { /* below */ }
  check('AC7d the tna-veto group is wired on Pre+PostToolUse',
    Array.isArray(cfg['tna-veto']?.PreToolUse) && Array.isArray(cfg['tna-veto']?.PostToolUse)
    && /veto-hooks[\\/]antigravity[\\/]hook\.mjs/.test(JSON.stringify(cfg['tna-veto'])),
    JSON.stringify(cfg).slice(0, 300));
  check('AC7e a pre-existing group is never clobbered',
    cfg['orca-status']?.SessionStart?.[0]?.hooks?.[0]?.command === 'node orca.mjs', JSON.stringify(cfg['orca-status'] ?? null));

  const hookRun = (payload) => spawnSync(process.execPath, [hook], {
    input: JSON.stringify(payload), cwd: dir, encoding: 'utf8', timeout: 30000,
  });
  const deny = hookRun({
    hookEventName: 'PreToolUse', toolCall: { name: 'run_command', args: { CommandLine: 'git commit -m x' } }, cwd: dir,
  });
  check('AC7f installed veto denies a commit with no fresh evidence',
    /"decision":"deny"/.test(deny.stdout ?? ''), `out=${(deny.stdout ?? '').slice(0, 200)}`);
  hookRun({
    hookEventName: 'PostToolUse', toolCall: { name: 'run_command', args: { CommandLine: 'npm test' } },
    tool_response: { exitCode: 0 }, cwd: dir,
  });
  const allow = hookRun({
    hookEventName: 'PreToolUse', toolCall: { name: 'run_command', args: { CommandLine: 'git commit -m x' } }, cwd: dir,
  });
  check('AC7g the same commit is ALLOWED after a recorded test pass (two-sided)',
    /"decision":"allow"/.test(allow.stdout ?? ''), `out=${(allow.stdout ?? '').slice(0, 200)}`);
  check('AC7h the tna-veto group wires PreInvocation as a flat command entry',
    Array.isArray(cfg['tna-veto']?.PreInvocation)
    && cfg['tna-veto'].PreInvocation.some((e) => typeof e?.command === 'string'
      && /veto-hooks[\/]antigravity[\/]hook\.mjs/.test(e.command) && !Array.isArray(e?.hooks)),
    JSON.stringify(cfg['tna-veto'] ?? null).slice(0, 400));
  writeFileSync(join(dir, 'AGENTS.md'), readFileSync(join(ROOT, 'AGENTS.md'), 'utf8'));
  writeFileSync(join(dir, 'WORKFLOW.md'), readFileSync(join(ROOT, 'WORKFLOW.md'), 'utf8'));
  const rec = hookRun({
    hookEventName: 'PreInvocation', invocationNum: 0,
    lastUserInput: 'buat branch dan worktree untuk fitur ini', cwd: dir,
  });
  const recOut = JSON.parse(rec.stdout ?? '{}');
  const injected = recOut?.injectSteps?.[0]?.systemMessage?.systemMessage ?? '';
  check('AC7i the installed agy prompt wiring surfaces a registry recommendation and the floor',
    /slice-it/.test(injected) && /No acting until the user confirms shared understanding/.test(injected)
      && !/SKILL\.md|\.agents[\/]skills/.test(injected),
    `status=${rec.status} out=${(rec.stdout ?? '').slice(0, 250)}`);
  const midTurn = hookRun({
    hookEventName: 'PreInvocation', invocationNum: 3,
    lastUserInput: 'buat branch dan worktree untuk fitur ini', cwd: dir,
  });
  check('AC7j mid-turn invocations stay silent on the installed wiring',
    !JSON.parse(midTurn.stdout ?? '{}').injectSteps, (midTurn.stdout ?? '').slice(0, 150));
  const neutralAgy = hookRun({
    hookEventName: 'PreInvocation', invocationNum: 0,
    lastUserInput: 'what is the weather like today', cwd: dir,
  });
  const neutralAgyInjected = JSON.parse(neutralAgy.stdout ?? '{}')?.injectSteps?.[0]?.systemMessage?.systemMessage ?? '';
  check('AC7k a neutral prompt gets the floor without a registry recommendation on the installed wiring',
    /No acting until the user confirms shared understanding/.test(neutralAgyInjected)
      && !/slice-it/.test(neutralAgyInjected), (neutralAgy.stdout ?? '').slice(0, 200));
  rmSync(dir, { recursive: true, force: true });
}

// ---- AC8. gemini: settings.json merged, never clobbered ----
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-layers-gemini-'));
  const home = join(dir, 'home');
  mkdirSync(join(home, '.gemini'), { recursive: true });
  writeFileSync(join(home, '.gemini', 'settings.json'), JSON.stringify({
    theme: 'dark',
    hooks: { BeforeTool: [{ hooks: [{ type: 'command', command: 'node foreign.mjs' }] }] },
  }));
  const r = onboard(dir, null, ALL_LAYERS);
  const tna = join(home, '.tna');
  check('AC8a gemini onboarding exits 0', r.status === 0, r.out.slice(-400));
  const hook = join(tna, 'veto-hooks', 'gemini', 'hook.mjs');
  check('AC8b gemini adapter installed under ~/.tna', existsSync(hook), r.out.slice(-300));
  let cfg = {};
  try { cfg = JSON.parse(readFileSync(join(home, '.gemini', 'settings.json'), 'utf8')); } catch { /* below */ }
  check('AC8c BeforeTool + AfterTool wire the adapter',
    /veto-hooks[\\/]gemini[\\/]hook\.mjs/.test(JSON.stringify(cfg?.hooks?.BeforeTool ?? []))
    && /veto-hooks[\\/]gemini[\\/]hook\.mjs/.test(JSON.stringify(cfg?.hooks?.AfterTool ?? [])),
    JSON.stringify(cfg?.hooks ?? null).slice(0, 300));
  check('AC8d unrelated settings + a foreign hook entry survive the merge',
    cfg.theme === 'dark' && /foreign\.mjs/.test(JSON.stringify(cfg?.hooks?.BeforeTool ?? [])),
    JSON.stringify(cfg).slice(0, 300));

  const hookRun = (payload) => spawnSync(process.execPath, [hook], {
    input: JSON.stringify(payload), cwd: dir, encoding: 'utf8', timeout: 30000,
  });
  const deny = hookRun({
    hook_event_name: 'BeforeTool', tool_name: 'run_shell_command', tool_input: { command: 'git commit -m x' }, cwd: dir,
  });
  check('AC8e installed veto denies a commit with no fresh evidence',
    /"decision":"deny"/.test(deny.stdout ?? ''), `out=${(deny.stdout ?? '').slice(0, 200)}`);
  hookRun({
    hook_event_name: 'AfterTool', tool_name: 'run_shell_command', tool_input: { command: 'npm test' },
    tool_response: { exitCode: 0 }, cwd: dir,
  });
  const allow = hookRun({
    hook_event_name: 'BeforeTool', tool_name: 'run_shell_command', tool_input: { command: 'git commit -m x' }, cwd: dir,
  });
  check('AC8f the same commit is ALLOWED after a recorded test pass (two-sided)',
    !/"decision":"deny"/.test(allow.stdout ?? ''), `out=${(allow.stdout ?? '').slice(0, 200)}`);
  check('AC8g BeforeAgent wires the adapter for prompt events',
    /veto-hooks[\/]gemini[\/]hook\.mjs/.test(JSON.stringify(cfg?.hooks?.BeforeAgent ?? [])),
    JSON.stringify(cfg?.hooks ?? null).slice(0, 400));
  const rec = hookRun({
    hook_event_name: 'BeforeAgent', prompt: 'buat branch dan worktree untuk fitur ini', cwd: dir,
  });
  const recOut = JSON.parse(rec.stdout ?? '{}');
  const injected = recOut?.hookSpecificOutput?.additionalContext ?? '';
  check('AC8h the installed gemini prompt wiring surfaces a registry recommendation',
    /slice-it/.test(injected) && !/SKILL\.md|\.agents[\/]skills/.test(injected),
    `status=${rec.status} out=${(rec.stdout ?? '').slice(0, 250)}`);
  check('AC8i the injected block is tagged as the gemini event',
    recOut?.hookSpecificOutput?.hookEventName === 'BeforeAgent', (rec.stdout ?? '').slice(0, 200));
  const neutral = hookRun({
    hook_event_name: 'BeforeAgent', prompt: 'what is the weather like today', cwd: dir,
  });
  check('AC8j a neutral prompt stays silent on the installed wiring',
    !(neutral.stdout ?? '').includes('slice-it'), (neutral.stdout ?? '').slice(0, 150));
  rmSync(dir, { recursive: true, force: true });
}

// ---- AC9. --undo removes the config wiring, never the file ----
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-layers-undev-'));
  const home = join(dir, 'home');
  mkdirSync(join(home, '.gemini', 'config'), { recursive: true });
  writeFileSync(join(home, '.gemini', 'config', 'hooks.json'), JSON.stringify({
    'orca-status': { SessionStart: [{ hooks: [{ type: 'command', command: 'node orca.mjs' }] }] },
  }));
  const r1 = onboard(dir, null, ALL_LAYERS);
  check('AC9a install exits 0', r1.status === 0, r1.out.slice(-300));
  const hooksFile = join(home, '.gemini', 'config', 'hooks.json');
  check('AC9b tna-veto group present before undo', /"tna-veto"/.test(readFileSync(hooksFile, 'utf8')));

  const r2 = spawnSync(process.execPath, [ONB, '--undo'], {
    cwd: dir, input: '', encoding: 'utf8', timeout: 120000,
    env: { ...process.env, HOME: home, USERPROFILE: home, APPDATA: home },
  });
  check('AC9c undo exits 0', r2.status === 0, `${r2.stdout ?? ''}${r2.stderr ?? ''}`.slice(-300));
  const after = readFileSync(hooksFile, 'utf8');
  check('AC9d the tna-veto group is stripped from hooks.json', !/"tna-veto"/.test(after), after.slice(0, 200));
  check('AC9e the foreign group survives undo', /orca-status/.test(after), after.slice(0, 200));
  check('AC9f the installed adapter is removed', !existsSync(join(home, '.tna', 'veto-hooks', 'antigravity', 'hook.mjs')));
  check('AC9g the stamp is gone', !existsSync(join(dir, '.trust', 'onboarding.json')));
  rmSync(dir, { recursive: true, force: true });
}

// ---- AC10. Honest receipts: no generic claims, consent without an engine is named ----
{
  // unknown harness + hooks consented: nothing was installed, and the receipt
  // must SAY that — not borrow the plugin-payload line that is true only for
  // claude/codex (measured: onboarding.mjs:1119 printed it for every untabled
  // harness, including ones with no plugin at all).
  const dir = mkdtempSync(join(tmpdir(), 'tna-layers-unk-'));
  const r = onboard(dir, null, ALL_LAYERS);
  check('AC10a unknown harness never claims shipped hook adapters',
    !/veto hooks ship with the harness plugin/.test(r.out), r.out.slice(-400));
  check('AC10b the honest limit is named (audit-only / no adapter)',
    /no mechanical adapter|audit-only/i.test(r.out), r.out.slice(-400));
  rmSync(dir, { recursive: true, force: true });
}
{
  // evidenceGate without hooks: the gate is a consent label riding on the
  // hooks adapters — consenting it alone arms nothing, and the install must
  // say so instead of stamping a gate that cannot fire.
  const dir = mkdtempSync(join(tmpdir(), 'tna-layers-eg-'));
  const r = onboard(dir, '.pi', { components: { floor: false, hooks: false, overlays: false, evidenceGate: true }, workflowChoice: 'tna-chain', mapSkills: [] });
  check('AC10c evidenceGate without hooks warns that nothing enforces it',
    /evidence.?gate/i.test(r.out) && /no engine|without.*hooks|nothing enforces|mechanically off/i.test(r.out),
    r.out.slice(-400));
  rmSync(dir, { recursive: true, force: true });
}

// ---- T02. Installation-health scanner sees incomplete user-level installs ----
// First-install trust-layer ticket 02. These fixtures exercise the exported
// scanner contract consumed by doctor, using only temporary HOME/USERPROFILE/
// APPDATA locations. Expected paths are hand-written from the ~/.tna install
// contract, never copied from scanner output.
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-t02-scan-'));
  const home = join(dir, 'home');
  mkdirSync(join(home, '.tna', 'veto-hooks', 'devin'), { recursive: true });
  writeFileSync(join(home, '.tna', 'veto-hooks', 'devin', 'hook.mjs'), '// fixture adapter\n');
  const oldEnv = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, APPDATA: process.env.APPDATA };
  process.env.HOME = home; process.env.USERPROFILE = home; process.env.APPDATA = home;
  try {
    const { detectInstalledAdapters } = await import('./onboarding.mjs');
    const scan = detectInstalledAdapters(dir);
    const runtime = scan.groups.find((g) => g.harness === 'tna-runtime');
    const missingGateHook = join(home, '.tna', 'plugin', 'scripts', 'gate-hook.mjs');
    const missingReinject = join(home, '.tna', 'scripts', 'reinject.mjs');
    // 71 = one row per GATE_RUNTIME module (70) + the scripts/reinject row.
    // The count is the hand-written install contract — growing GATE_RUNTIME
    // without updating it fails here, deliberately (2026-12-12: +7 for the
    // denial-text closure — would-deny, doctor and its transitive deps;
    // 2026-12-14: +2 for the T09 install-closure repair — hook-composition and
    // gate-meter, the modules the end-to-end smoke test measured missing).
    // 2026-12-15: +1 for byte-verification, the T-A position-independent
    // verification substrate — registered in GATE_RUNTIME because the installed
    // runtime copies must carry it or every installed doctor/import crashes.
    // 2026-12-15 (F9 payload closure): +1 for transcript-evidence — gate-hook
    // dynamically imports it, so a runtime missing it silently degrades the
    // recorder path (measured live before the GATE_RUNTIME fix).
    // 2026-12-16 (F6): +1 for codex-hook-trust — the trust writer ships in the
    // runtime so installer convergence can persist codex hook trust.
    // 2026-12-16 (F29): +4 for the lane split — gate-floor/gate-prompt/
    // gate-fastpath/gate-veto ship in the runtime because the composition
    // entrypoint imports them; a runtime missing a lane degrades silently.
    // 2026-12-16 (ticket 01): +1 for orchestrator-brief — the devin adapter
    // resolves it from the installed plugin runtime, so a missing copy would
    // fail the delegation gate open silently.
    // 2026-12-17 (orchestrator-brief lane split, the F29 pattern applied to
    // the whale file): +3 for orchestrator-brief-core/-plan/-verdict — the
    // entrypoint imports its lanes by sibling name, so an installed runtime
    // missing one crashes the delegation gate at module load and fails open
    // (install-closure G2 measured exactly this before the GATE_RUNTIME add).
    // 2026-12-17 (action-gate lane split, the same whale-paydown pattern):
    // +4 for action-gate-taxonomy/-shell/-write/-match — the entrypoint
    // imports its lanes by sibling name, so an installed runtime missing one
    // crashes the action gate at module load and fails open silently.
    // 2026-12-17 (doctor lane split, whale paydown item 3): +6 for
    // doctor-report/-structure-checks/-skill-checks/-ledger-checks/
    // -runtime-checks/-readiness — the byte-identical doctor entrypoint
    // imports these lanes by sibling name, so a runtime missing one crashes
    // the install inspector exactly when its report matters.
    // 2026-12-22 (P0-4): +1 for resume-brief — a runtime module carried stale;
    // tna-ci stays out: it is not in the skill payload (N10 preflight).
    // 2026-12-22 (T6 R1-R4): +5 for the settlement/release closure —
    // done-gate (gate-veto + settlement import it), action-gate-indirect
    // (action-gate-match import), release-surface (gate-veto import), and
    // settlement + settlement-cli (the one completion verdict every adapter
    // reaches). A runtime missing any of them crashes gate-hook at module load
    // and fails open silently.
    // 2026-12-23 (T7 R7/R9): +2 for work-board (resume-brief import) and
    // ledger-append (the named recovery door for a rejected append).
    // T8 R13: +1 for denial-template (settlement and gate-veto import it).
    // T12 (2026-12-24): +1 for done-gate-antigravity — the agy Stop adapter
    // spawns it by path, so the runtime group must carry it too.
    // 2026-12-27 (audit-gabungan items 5/9): +2 for evidence-binding and
    // receipt-contract — the single evidence/receipt contract the gate, done
    // gate and adapters now import.
    // 2026-12-28 (approval removal): -3 for action-approval, would-deny,
    // release-surface — the approval surface is gone.
    // 2026-12-28 (output-trim mandatory layer): +2 for output-trim and
    // output-trim-core — the devin adapter's output-trim target resolves both
    // from the installed runtime, and output-trim imports its core by name.
    check('T02a runtime evidence makes every required missing runtime file visible',
      Boolean(runtime) && runtime.adapters.filter((a) => a.state === 'missing').length === 74,
      `count=${runtime?.adapters?.filter((a) => a.state === 'missing').length} ` + JSON.stringify(runtime ?? null).slice(0, 300));
    check('T02b missing runtime rows carry their exact destination paths',
      Boolean(runtime) && runtime.adapters.some((a) => a.state === 'missing' && a.path === missingGateHook)
      && runtime.adapters.some((a) => a.state === 'missing' && a.path === missingReinject),
      JSON.stringify(runtime?.adapters?.filter((a) => a.state === 'missing') ?? null).slice(0, 500));
    const missingAgyDoneGate = join(home, '.tna', 'plugin', 'scripts', 'done-gate-antigravity.mjs');
    check('T02c the agy Stop done-gate is part of the installed runtime set',
      Boolean(runtime) && runtime.adapters.some((a) => a.state === 'missing' && a.path === missingAgyDoneGate),
      JSON.stringify(runtime?.adapters?.map((a) => a.path) ?? null).slice(0, 500));
  } finally {
    if (oldEnv.HOME === undefined) delete process.env.HOME; else process.env.HOME = oldEnv.HOME;
    if (oldEnv.USERPROFILE === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = oldEnv.USERPROFILE;
    if (oldEnv.APPDATA === undefined) delete process.env.APPDATA; else process.env.APPDATA = oldEnv.APPDATA;
    rmSync(dir, { recursive: true, force: true });
  }
}
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-t02-reg-'));
  const home = join(dir, 'home');
  mkdirSync(join(home, '.tna', 'veto-hooks', 'devin'), { recursive: true });
  mkdirSync(join(home, 'devin'), { recursive: true });
  writeFileSync(join(home, '.tna', 'veto-hooks', 'devin', 'hook.mjs'), '// fixture adapter\n');
  const cmd = 'node "' + join(home, '.tna', 'veto-hooks', 'devin', 'hook.mjs').replace(/\\/g, '/') + '" gate-hook';
  writeFileSync(join(home, 'devin', 'config.json'), JSON.stringify({
    hooks: { PreToolUse: [{ matcher: '', hooks: [{ type: 'command', command: cmd }] }] },
  }));
  const oldEnv = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, APPDATA: process.env.APPDATA };
  process.env.HOME = home; process.env.USERPROFILE = home; process.env.APPDATA = home;
  try {
    const { detectInstalledAdapters } = await import('./onboarding.mjs');
    const scan = detectInstalledAdapters(dir);
    const devin = scan.groups.find((g) => g.harness === 'devin')?.adapters?.find((a) => /devin[\\/]hook\.mjs$/.test(a.path));
    check('T02c a surviving veto registration cannot certify the recorder',
      Boolean(devin) && devin.state === 'unregistered' && Array.isArray(devin.missingRegistrations)
      && devin.missingRegistrations.includes('PostToolUse:gate-hook'),
      JSON.stringify(devin ?? null));
    check('T02d the scanner names every other absent devin event registration',
      Boolean(devin) && ['SessionStart:reinject', 'UserPromptSubmit:gate-hook']
        .every((x) => devin.missingRegistrations?.includes(x)),
      JSON.stringify(devin ?? null));
  } finally {
    if (oldEnv.HOME === undefined) delete process.env.HOME; else process.env.HOME = oldEnv.HOME;
    if (oldEnv.USERPROFILE === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = oldEnv.USERPROFILE;
    if (oldEnv.APPDATA === undefined) delete process.env.APPDATA; else process.env.APPDATA = oldEnv.APPDATA;
    rmSync(dir, { recursive: true, force: true });
  }
}
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-t02-empty-'));
  const home = join(dir, 'home');
  mkdirSync(home, { recursive: true });
  const oldEnv = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, APPDATA: process.env.APPDATA };
  process.env.HOME = home; process.env.USERPROFILE = home; process.env.APPDATA = home;
  try {
    const { detectInstalledAdapters } = await import('./onboarding.mjs');
    const scan = detectInstalledAdapters(dir);
    check('T02e a fixture with no user-level TNA evidence reports no runtime defect',
      !scan.groups.some((g) => g.harness === 'tna-runtime'), JSON.stringify(scan.groups));
  } finally {
    if (oldEnv.HOME === undefined) delete process.env.HOME; else process.env.HOME = oldEnv.HOME;
    if (oldEnv.USERPROFILE === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = oldEnv.USERPROFILE;
    if (oldEnv.APPDATA === undefined) delete process.env.APPDATA; else process.env.APPDATA = oldEnv.APPDATA;
    rmSync(dir, { recursive: true, force: true });
  }
}

// ---- ST. Surface modularity after consolidation (audit-gabungan item 19) ----
// The onboarding front door had grown into a 3.6k-line monolith mixing harness
// detection/config wiring, skills/adapters, plugin installers and the CLI.
// The harness-detection/config concern lives in its own module; onboarding.mjs
// re-exports the same functions so every consumer keeps its contract.
{
  const harnessMod = await import('./onboarding-harness.mjs').catch(() => null);
  check('ST1 harness detection and config wiring live in onboarding-harness.mjs',
    Boolean(harnessMod)
    && ['detectHarness', 'detectHarnessFamilies', 'planDevinConfig', 'planAgyConfig', 'planGeminiConfig', 'unwireConfig', 'unwireConfigEntries']
      .every((name) => typeof harnessMod[name] === 'function'),
    harnessMod ? Object.keys(harnessMod).sort().join(',') : 'module missing');
  if (harnessMod) {
    const onb = await import('./onboarding.mjs');
    check('ST2 onboarding.mjs re-exports the harness module functions (facade contract preserved)',
      ['detectHarness', 'detectHarnessFamilies', 'planDevinConfig', 'planAgyConfig', 'planGeminiConfig', 'unwireConfig', 'unwireConfigEntries']
        .every((name) => onb[name] === harnessMod[name]),
      'mismatch in re-export identity');
  }
  const doctorSrc = readFileSync(join(dirname(new URL(import.meta.url).pathname), 'doctor.mjs'), 'utf8');
  check('ST3 doctor.mjs stays a thin orchestrator over its lane modules',
    /from '\.\/doctor-structure-checks\.mjs'/.test(doctorSrc)
    && /from '\.\/doctor-ledger-checks\.mjs'/.test(doctorSrc)
    && /from '\.\/doctor-runtime-checks\.mjs'/.test(doctorSrc),
    'doctor lanes missing');
  const evalSrc = readFileSync(join(dirname(new URL(import.meta.url).pathname), 'eval.mjs'), 'utf8');
  check('ST4 eval.mjs keeps the extracted compat-check lane',
    /from '\.\/eval-compat-checks\.mjs'/.test(evalSrc), 'eval compat lane missing');
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
