#!/usr/bin/env node
/**
 * Adopter-position byte-currency verification witnesses (v1.1.4 T-C/T-A).
 *
 * Origin: the 2026-12-15 activation sweep proved the fixture suite blind by
 * construction — every fixture inspects through a repo-resident module where
 * canonicalPluginRoot trivially resolves, while real adopters inspect through
 * positions where no canonical payload exists beside the inspector: the bare
 * user-level runtime copy at ~/.tna/plugin/scripts (devin-position), or the
 * plugin payload itself where the inspector IS the installed tree and the
 * self-referential guard correctly fires. Result in the wild, measured on the
 * owner machine: claude verifies only from positions no adopter occupies, and
 * opencode can never verify at all — while every fixture stays green.
 *
 * These witnesses build the TRUE adopter layout — packaged cache copy, isolated
 * HOME, real install through the nested entrypoint, the realistic multi-harness
 * mix (devin + opencode + claude + codex, mirroring adopter machines) — then
 * run the doctor copy the install itself placed at the user-runtime position.
 * They assert the TARGET semantics: correct bytes must verify ACTIVE from the
 * position adopters actually use. Red today; T-A turns them green. Controls
 * must stay green throughout — a red control means the fixture broke, not the
 * mechanism.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT, installClaudeFixture, installCodexFixture } from './test-fixtures/readiness.mjs';

let failures = 0;
function check(name, cond, detail = '') {
  if (cond) { console.log(`ok - ${name}`); return; }
  failures += 1;
  console.log(`FAIL - ${name}${detail ? ` :: ${detail}` : ''}`);
}

function run(node, args, { cwd, home }) {
  const r = spawnSync(node, args, {
    cwd, input: '', encoding: 'utf8', timeout: 120000,
    env: { ...process.env, HOME: home, USERPROFILE: home, APPDATA: home, CLAUDE_PLUGIN_ROOT: '' },
  });
  return { code: r.status, out: `${r.stdout || ''}\n${r.stderr || ''}` };
}

function matrixRows(out) {
  const rows = {};
  for (const line of out.split('\n')) {
    const m = line.match(/^\s{2}(\w+): installation readiness (\w+)/);
    if (m) rows[m[1]] = m[2];
  }
  return rows;
}

function unverifiedCount(out, harness) {
  const start = out.indexOf(`  ${harness}: installation readiness`);
  if (start === -1) return -1;
  const rest = out.slice(start);
  const end = rest.search(/\n  \w+: installation readiness|\nPASS|\nWARN|\nFAIL/);
  return ((end === -1 ? rest : rest.slice(0, end)).match(/unverified/g) || []).length;
}

// ---- The realistic multi-harness adopter scenario (mirrors the owner machine):
// devin marker + opencode marker in the project, claude/codex plugins in HOME,
// one install through the nested canonical entrypoint, then inspection from the
// user-runtime position the install itself creates.
{
  const tmp = mkdtempSync(join(tmpdir(), 'tna-adpos-'));
  const home = join(tmp, 'home');
  const proj = join(tmp, 'proj');
  mkdirSync(home, { recursive: true });
  mkdirSync(join(proj, '.devin'), { recursive: true });
  mkdirSync(join(proj, '.opencode'), { recursive: true });
  writeFileSync(join(proj, 'AGENTS.md'), '# fixture project\n');
  writeFileSync(join(proj, '.gitignore'), '.trust/\n');
  installClaudeFixture(home);
  installCodexFixture(home);
  // Independent opencode presence evidence, the T06-honest shape: a real adopter
  // has their own non-TNA opencode config — wiring-only presence is circular
  // residue by design and correctly prints no matrix row at all.
  mkdirSync(join(home, '.config', 'opencode'), { recursive: true });
  writeFileSync(join(home, '.config', 'opencode', 'opencode.json'), JSON.stringify({ theme: 'adopter-owned', model: 'fixture/model' }) + '\n');
  const cache = join(tmp, 'cache');
  cpSync(join(ROOT, 'plugin'), cache, { recursive: true });

  const install = run(process.execPath, [join(cache, '.agents', 'skills', 'setup-tna', 'scripts', 'onboarding.mjs'), '--yes'], { cwd: proj, home });
  check('C1 control install exits 0', install.code === 0, install.out.slice(-300));

  const userRuntimeDoctor = join(home, '.tna', 'plugin', 'scripts', 'doctor.mjs');
  check('C2 control the user-runtime position carries a doctor copy', existsSync(userRuntimeDoctor));
  const doctor = run(process.execPath, [userRuntimeDoctor], { cwd: proj, home });
  const rows = matrixRows(doctor.out);
  // Doctor exits non-zero while any installation gap exists — the gap IS the
  // failure these witnesses measure, so the control is matrix output presence,
  // never the exit code.
  check('C3 control user-runtime doctor produces matrix output', Object.keys(rows).length >= 3, JSON.stringify(rows));

  check('C4 control devin verifies full from the adopter position', rows.devin === 'full', JSON.stringify(rows));

  check('W1 claude byte currency verifies full from the adopter position', rows.claude === 'full',
    `rows.claude=${rows.claude} unverified=${unverifiedCount(doctor.out, 'claude')}`);
  check('W2 opencode byte currency verifies full from the adopter position', rows.opencode === 'full',
    `rows.opencode=${rows.opencode} unverified=${unverifiedCount(doctor.out, 'opencode')}`);
  check('W3 codex byte currency verifies full from the adopter position', rows.codex === 'full',
    `rows.codex=${rows.codex} unverified=${unverifiedCount(doctor.out, 'codex')}`);
}

console.log(failures ? `\n${failures} FAIL` : '\nALL PASS');
process.exit(failures ? 1 : 0);
