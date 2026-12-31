#!/usr/bin/env node
/**
 * Fail-first test for packaged setup-tna self-refresh (v1.1.3 hardening T01,
 * upstream P0 report 2026-12-14).
 *
 * Measured upstream: a packaged `--refresh` exits 0, writes version 1.1.2,
 * refreshes every non-setup skill — and never enumerates setup-tna at all.
 * Root cause: installSkills() iterates <payload>/skills/<category>/<skill>,
 * but the packaged payload cannot carry a recursive copy of itself at
 * skills/meta/setup-tna — so the installer payload's own skill is silently
 * absent from every install/refresh accounting. The nested packaged payload
 * root IS byte-identical to skills/meta/setup-tna in the source tree
 * (measured: diff -rq empty), so the canonical self payload is present —
 * it is simply never resolved.
 *
 * Required invariants (upstream report verbatim):
 *   - packaged refresh refreshes or re-registers setup-tna, never silent omission;
 *   - canonical new bytes plus stale recorded hash heal ownership without rewrite;
 *   - customized bytes are preserved AND reported;
 *   - setup-tna appears exactly once per destination in refresh accounting;
 *   - missing/invalid packaged self payload exits nonzero with a repair command;
 *   - a fresh packaged install lands setup-tna at all (same enumeration gap).
 *
 * Zero dependencies. Run: node scripts/packaged-self-refresh.test.mjs
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

function run(node, args, { cwd, home }) {
  const r = spawnSync(node, args, {
    cwd, input: '', encoding: 'utf8', timeout: 180000,
    env: { ...process.env, HOME: home, USERPROFILE: home, APPDATA: home, CLAUDE_PLUGIN_ROOT: '' },
  });
  return { status: r.status, out: `${r.stdout ?? ''}\n${r.stderr ?? ''}` };
}

function adopter(tmp) {
  const proj = join(tmp, 'proj');
  const home = join(tmp, 'home');
  mkdirSync(join(proj, '.devin'), { recursive: true });
  mkdirSync(join(proj, 'scripts', 'hooks'), { recursive: true });
  mkdirSync(home, { recursive: true });
  writeFileSync(join(proj, 'README.md'), '# adopter fixture\n');
  for (const h of ['pre-commit', 'commit-msg']) writeFileSync(join(proj, 'scripts', 'hooks', h), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  spawnSync('git', ['init', '-q', '.'], { cwd: proj });
  spawnSync('git', ['add', '.'], { cwd: proj });
  return { proj, home };
}

const nested = (cache) => join(cache, '.agents', 'skills', 'setup-tna');

/** Installed setup-tna copies in the usual devin destinations. */
function installedSkillDirs(proj, home) {
  return [join(proj, '.agents', 'skills', 'setup-tna'), join(home, '.agents', 'skills', 'setup-tna')].filter((p) => existsSync(p));
}

const tmp = mkdtempSync(join(tmpdir(), 'tna-selfrefresh-'));
try {
  // cacheNew: the real packaged layout. cacheOld: same layout with one byte
  // doctored inside the nested payload — the simulated previous release.
  const cacheNew = join(tmp, 'cache-new');
  const cacheOld = join(tmp, 'cache-old');
  cpSync(join(ROOT, 'plugin'), cacheNew, { recursive: true });
  cpSync(join(ROOT, 'plugin'), cacheOld, { recursive: true });
  appendFileSync(join(nested(cacheOld), 'SKILL.md'), '\n<!-- fixture-old-bytes -->\n');

  const { proj, home } = adopter(tmp);

  // Install the OLD release first — ownership records honestly match old bytes.
  const install = run(process.execPath, [join(nested(cacheOld), 'scripts', 'onboarding.mjs'), '--yes'], { cwd: proj, home });
  check('P1 install exits 0', install.status === 0, install.out.slice(-300));

  // W0 — same enumeration gap on the install path: a fresh packaged install
  // must land setup-tna at all (pre-fix it is never enumerated, never copied).
  const dests = installedSkillDirs(proj, home);
  check('W0 fresh packaged install lands setup-tna in at least one skill destination', dests.length > 0, 'no setup-tna copy in proj/home .agents/skills');

  // Refresh from the NEW payload — the measured upstream sequence.
  const refresh = run(process.execPath, [join(nested(cacheNew), 'scripts', 'onboarding.mjs'), '--refresh'], { cwd: proj, home });
  check('P2 refresh exits 0', refresh.status === 0, refresh.out.slice(-300));

  // W1 — stale installer-owned setup-tna bytes upgrade to the shipped bytes.
  const skillMd = dests.length ? join(dests[0], 'SKILL.md') : null;
  const afterBytes = skillMd && existsSync(skillMd) ? readFileSync(skillMd, 'utf8') : '';
  check('W1 stale installer-owned setup-tna bytes are refreshed to the shipped bytes', afterBytes.length > 0 && !afterBytes.includes('fixture-old-bytes'), 'old marker still present — never enumerated');

  // W4 — exactly-once accounting: each destination carrying setup-tna produces
  // exactly one accounting mention, and at least one mention exists overall.
  const mentions = refresh.out.split('\n').filter((l) => l.includes('setup-tna') && /Skills:/.test(l));
  check('W4 setup-tna appears in refresh accounting at least once', mentions.length >= 1, `mentions=${mentions.length}`);
  for (const dir of dests) {
    // Accounting names the skills-dir parent plus the skill name — the mention
    // format is either "skipped setup-tna in <skillsdir>" or "N refreshed in
    // <skillsdir> (...): …, setup-tna, …". Exactly one per destination.
    const skillsDir = join(dir, '..');
    const forDir = refresh.out.split('\n').filter((l) => l.includes('setup-tna') && l.includes(skillsDir));
    check(`W4 setup-tna appears exactly once in accounting for ${dir.replace(tmp, '<tmp>')}`, forDir.length === 1, `count=${forDir.length}`);
  }

  // W2 — canonical bytes + stale recorded hash heal without rewrite. Corrupt
  // the ownership hash to a well-formed stale hex; the next refresh must
  // re-register onto the true hash while leaving the bytes untouched.
  const registryPath = join(home, '.tna', 'ownership.json');
  if (existsSync(registryPath) && dests.length) {
    const reg = JSON.parse(readFileSync(registryPath, 'utf8'));
    const key = `dir:${dests[0]}`;
    const rec = reg.resources?.[key];
    check('W2 ownership record exists for the installed setup-tna copy', Boolean(rec), key);
    if (rec) {
      const trueHash = rec.hash;
      rec.hash = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
      writeFileSync(registryPath, JSON.stringify(reg, null, 2));
      const bytesBefore = readFileSync(skillMd, 'utf8');
      const refresh2 = run(process.execPath, [join(nested(cacheNew), 'scripts', 'onboarding.mjs'), '--refresh'], { cwd: proj, home });
      const reg2 = JSON.parse(readFileSync(registryPath, 'utf8'));
      const healed = reg2.resources?.[key]?.hash;
      check('W2 canonical bytes + stale recorded hash re-register onto the true hash', healed === trueHash, `healed=${(healed || '').slice(0, 12)} expected=${trueHash.slice(0, 12)}`);
      check('W2 healing never rewrites the canonical bytes', readFileSync(skillMd, 'utf8') === bytesBefore, '');
    }
  } else {
    check('W2 ownership registry exists with a setup-tna record', false, `registry=${existsSync(registryPath)} dests=${dests.length}`);
  }

  // W3 — customized bytes are preserved AND reported as customized.
  if (dests.length) {
    appendFileSync(skillMd, '\n<!-- user-customization -->\n');
    const refresh3 = run(process.execPath, [join(nested(cacheNew), 'scripts', 'onboarding.mjs'), '--refresh'], { cwd: proj, home });
    check('W3 customized setup-tna bytes are preserved', readFileSync(skillMd, 'utf8').includes('user-customization'), '');
    const customLines = refresh3.out.split('\n').filter((l) => l.includes('setup-tna') && /modified locally|customized/i.test(l));
    check('W3 the customization is reported in refresh accounting', customLines.length >= 1, 'no customized/modified mention');
  }

  // W5 — damaged self payload: delete the nested payload's SKILL.md. Refresh
  // must fail loudly (nonzero) naming a repair path — never exit-0 silence.
  const cacheBroken = join(tmp, 'cache-broken');
  cpSync(join(ROOT, 'plugin'), cacheBroken, { recursive: true });
  rmSync(join(nested(cacheBroken), 'SKILL.md'));
  const refreshBroken = run(process.execPath, [join(nested(cacheBroken), 'scripts', 'onboarding.mjs'), '--refresh'], { cwd: proj, home });
  check('W5 invalid packaged self payload exits nonzero', refreshBroken.status !== 0, `exit=${refreshBroken.status}`);
  check('W5 the failure names a repair path', /canonical|reinstall|setup-tna\/scripts\/onboarding\.mjs/.test(refreshBroken.out), refreshBroken.out.slice(-200).replace(/\n/g, ' | '));
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

if (failures) { console.log(`\nFAIL: ${failures} expectation(s)`); process.exit(1); }
console.log('\nAll packaged-self-refresh expectations hold.');
