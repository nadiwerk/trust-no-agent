#!/usr/bin/env node
// overlay-workflow.test.mjs — bring-your-own workflow integration with TNA
// discipline. Covers the seams where external user skills meet the overlay
// registry, session floor, standalone --map-only, and the live doctor:
//   - default catalog spans discipline/engineering/meta (source + flat cache)
//   - suggested triggers stay inside the registry's 40-char bound
//   - BYO onboarding maps anchored + anchorless skills without defects
//   - a later --map-only adds a partner skill and preserves workflowChoice
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, readdirSync, existsSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { suggestTriggers, parseStamp } from './onboarding.mjs';
import { parseOverlayFrontmatter, parseSkillOverlays, deriveCanonicalAnchorCatalog } from './overlay-registry.mjs';

for (const k of Object.keys(process.env)) if (/^GIT_/.test(k)) delete process.env[k];

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..');
const ONBOARD = join(HERE, 'onboarding.mjs');
const DOCTOR = join(HERE, 'doctor.mjs');
const HOOK = join(HERE, 'gate-hook.mjs');

const TEST_HOME = mkdtempSync(join(tmpdir(), 'tna-overlay-workflow-home-'));
process.env.HOME = TEST_HOME;
process.env.USERPROFILE = TEST_HOME;
process.env.APPDATA = TEST_HOME;
delete process.env.CLAUDE_PLUGIN_ROOT;
const SHIM_BIN = mkdtempSync(join(tmpdir(), 'tna-overlay-workflow-bin-'));
for (const cli of ['claude', 'codex', 'droid', 'opencode', 'omp', 'pi', 'dsh', 'agy', 'antigravity', 'gemini']) {
  writeFileSync(join(SHIM_BIN, cli), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
}
process.env.PATH = `${SHIM_BIN}${delimiter}${process.env.PATH ?? ''}`;
process.on('exit', () => {
  try { rmSync(TEST_HOME, { recursive: true, force: true }); } catch { /* best effort */ }
  try { rmSync(SHIM_BIN, { recursive: true, force: true }); } catch { /* best effort */ }
});

const isolatedEnv = (home) => ({ ...process.env, HOME: home, USERPROFILE: home, APPDATA: home, CLAUDE_PLUGIN_ROOT: '' });
const tmp = (prefix) => mkdtempSync(join(tmpdir(), prefix));
let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

const longTitle = suggestTriggers(`# Skill: ${'x'.repeat(50)} delivery`);
check('W1 suggested triggers respect the registry 40-char bound while keeping valid keywords',
  longTitle.includes('delivery') && longTitle.every((t) => t.length <= 40), JSON.stringify(longTitle));

const sourceCatalog = deriveCanonicalAnchorCatalog(join(REPO, 'skills'));
check('W2 the source catalog carries discipline, engineering, and meta anchors',
  ['receipts/the-gate-function', 'root-cause/Phase-1', 'setup-tna/step-2'].every((a) => sourceCatalog.has(a)),
  JSON.stringify([...sourceCatalog].slice(0, 12)));
const flatCatalog = deriveCanonicalAnchorCatalog(join(REPO, 'plugin', '.agents', 'skills'));
check('W3 the flat packaged layout still derives canonical anchors',
  flatCatalog.has('receipts/the-gate-function') && flatCatalog.has('root-cause/Phase-1'),
  JSON.stringify([...flatCatalog].slice(0, 12)));

{
  const dir = tmp('overlay-workflow-proj-');
  const home = tmp('overlay-workflow-home-');
  try {
    mkdirSync(join(dir, '.opencode'), { recursive: true });
    writeFileSync(join(dir, '.gitignore'), '.trust/\n');
    const putSkill = (name, text) => {
      const d = join(dir, '.claude', 'skills', name);
      mkdirSync(d, { recursive: true });
      writeFileSync(join(d, 'SKILL.md'), text);
    };
    putSkill('verification-before-completion', '# verification-before-completion\nverify before claiming done');
    putSkill('diagnosing-bugs', '# diagnosing-bugs\nreproduce before fixing');
    putSkill('team-playbook', '# team-playbook\nhow we ship together');
    putSkill('long-title', `# Skill: ${'x'.repeat(50)} delivery\nbody`);
    putSkill('root-cause', '# root-cause\nuser copy collides with canonical');

    const answers = JSON.stringify({
      components: { floor: true, hooks: true, overlays: true, evidenceGate: false },
      workflowChoice: 'bring-your-own',
      mapSkills: ['verification-before-completion', 'diagnosing-bugs', 'team-playbook', 'long-title'],
    });
    const first = spawnSync(process.execPath, [ONBOARD, '--from-chat', answers], {
      cwd: dir, input: '', encoding: 'utf8', timeout: 120000, env: isolatedEnv(home),
    });
    const overlays = (() => {
      const base = join(dir, '.trust', 'skills-overlay');
      return existsSync(base) ? readdirSync(base, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort() : [];
    })();
    const scan = parseSkillOverlays(join(dir, '.trust', 'skills-overlay'));
    const stamp = parseStamp(readFileSync(join(dir, '.trust', 'onboarding.json'), 'utf8'));
    const fmOf = (name) => parseOverlayFrontmatter(readFileSync(join(dir, '.trust', 'skills-overlay', name, 'SKILL.md'), 'utf8'));
    check('W4 BYO onboarding maps external skills cleanly: anchors from all categories, anchorless, long-title, canonical skipped',
      first.status === 0
      && overlays.join(',') === 'diagnosing-bugs,long-title,team-playbook,verification-before-completion'
      && scan.errors.length === 0 && scan.entries.length === 4
      && stamp?.workflowChoice === 'bring-your-own'
      && fmOf('verification-before-completion').entry.extends === 'receipts/the-gate-function'
      && fmOf('diagnosing-bugs').entry.extends === 'root-cause/Phase-1'
      && !fmOf('team-playbook').entry.extends
      && fmOf('long-title').errors.length === 0,
      `status=${first.status} overlays=${overlays.join(',')} errors=${JSON.stringify(scan.errors)} wf=${stamp?.workflowChoice}`);

    cpSync(join(REPO, 'AGENTS.md'), join(dir, 'AGENTS.md'));
    cpSync(join(REPO, 'WORKFLOW.md'), join(dir, 'WORKFLOW.md'));
    const hook = spawnSync(process.execPath, [HOOK], {
      cwd: dir, input: JSON.stringify({ hook_event_name: 'SessionStart' }),
      encoding: 'utf8', timeout: 60000, env: isolatedEnv(home),
    });
    let ctx = '';
    try { ctx = JSON.parse(hook.stdout || '{}').hookSpecificOutput?.additionalContext || ''; } catch { /* fail-open */ }
    check('W5 the live session floor carries the canonical discipline plus every user:-marked overlay',
      hook.status === 0 && /Iron Law/.test(ctx)
      && ctx.includes('user:verification-before-completion')
      && ctx.includes('user:diagnosing-bugs')
      && /user overlays \(explicit-only[^)]*\): long-title, team-playbook/.test(ctx),
      `status=${hook.status} ctx=${ctx.slice(-260)}`);

    putSkill('after-skill', '# after-skill\nadded after onboarding');
    const later = spawnSync(process.execPath, [ONBOARD, '--map-only'], {
      cwd: dir, input: '', encoding: 'utf8', timeout: 120000, env: isolatedEnv(home),
    });
    const overlays2 = readdirSync(join(dir, '.trust', 'skills-overlay'), { withFileTypes: true })
      .filter((d) => d.isDirectory()).map((d) => d.name).sort();
    const scan2 = parseSkillOverlays(join(dir, '.trust', 'skills-overlay'));
    const stamp2 = parseStamp(readFileSync(join(dir, '.trust', 'onboarding.json'), 'utf8'));
    check('W6 standalone --map-only adds the new partner skill and preserves workflowChoice',
      later.status === 0
      && overlays2.join(',') === 'after-skill,diagnosing-bugs,long-title,team-playbook,verification-before-completion'
      && scan2.errors.length === 0 && stamp2?.workflowChoice === 'bring-your-own',
      `status=${later.status} overlays=${overlays2.join(',')} errors=${JSON.stringify(scan2.errors)} wf=${stamp2?.workflowChoice}`);

    const doctor = spawnSync(process.execPath, [DOCTOR], {
      cwd: dir, encoding: 'utf8', timeout: 120000, env: isolatedEnv(home),
    });
    const doctorOut = `${doctor.stdout ?? ''}${doctor.stderr ?? ''}`;
    check('W7 the live doctor validates all overlays without a defect',
      !/overlay defect/.test(doctorOut) && /5 overlay\(s\) validated/.test(doctorOut),
      doctorOut.split('\n').filter((l) => /overlay/i.test(l)).join(' | ').slice(0, 300));
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
}

console.log(failures === 0 ? '\nAll overlay-workflow expectations hold.' : `\nFAIL: ${failures} expectation(s) broken.`);
process.exit(failures === 0 ? 0 : 1);
