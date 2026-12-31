#!/usr/bin/env node
/**
 * Fail-first test for scripts/dep-lint.mjs — dependency-touch lint.
 * Zero dependencies. Run: node scripts/dep-lint.test.mjs
 *
 * Seam: checkDeps(files, { commitMsg }) — flags dependency manifests in a
 * changed-file list. Report mode always returns the touched manifests; gate
 * mode fails unless the commit message carries a `dep-ok` marker. Skills
 * lockfiles (skills-lock.json) are NOT third-party deps — never flagged.
 */
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { gitSpawn } from './test-fixtures/hermetic-git.mjs';
import { checkDeps, DEP_FILES } from './dep-lint.mjs';

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

// ---- A. Dependency manifests are detected ----
{
  const { depFiles } = checkDeps(['src/index.js', 'package.json'], {});
  check('A1 package.json flagged', depFiles.includes('package.json'), JSON.stringify(depFiles));
}
{
  const { depFiles } = checkDeps(['a/package-lock.json', 'b/requirements.txt', 'c.txt'], {});
  check('A2 lockfile + requirements flagged, plain file not',
    depFiles.length === 2 && depFiles.every((f) => f !== 'c.txt'), JSON.stringify(depFiles));
}
{
  const { depFiles } = checkDeps(['skills-lock.json', 'scripts/x.mjs'], {});
  check('A3 skills-lock.json is NOT a third-party dep', depFiles.length === 0, JSON.stringify(depFiles));
}
{
  check('A4 DEP_FILES exported and non-empty', Array.isArray(DEP_FILES) && DEP_FILES.length > 3);
}

// ---- B. Gate mode: dep touch without marker fails, with marker passes ----
{
  const { depFiles, ok } = checkDeps(['package.json'], { gate: true, commitMsg: 'feat: x' });
  check('B1 dep touch without dep-ok marker fails gate',
    depFiles.length === 1 && ok === false, JSON.stringify({ depFiles, ok }));
}
{
  const { ok } = checkDeps(['package.json'], { gate: true, commitMsg: 'feat: x\n\ndep-ok: lodash pinned 4.17.21' });
  check('B2 dep touch with dep-ok marker passes gate', ok === true);
}
{
  const { ok } = checkDeps(['src/index.js'], { gate: true, commitMsg: 'feat: x' });
  check('B3 no dep touch passes gate trivially', ok === true);
}

// ---- C. CLI must fail explicitly when its git input is unreadable ----
const HERE = dirname(fileURLToPath(import.meta.url));
const makeRoot = () => {
  const root = mkdtempSync(join(tmpdir(), 'dep-lint-'));
  mkdirSync(join(root, 'scripts'));
  copyFileSync(join(HERE, 'dep-lint.mjs'), join(root, 'scripts', 'dep-lint.mjs'));
  return root;
};
const runCli = (root, args) => {
  const r = spawnSync(process.execPath, ['scripts/dep-lint.mjs', ...args], { cwd: root, encoding: 'utf8' });
  return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
};
const gitIn = (root, args) => {
  const r = gitSpawn(args, { cwd: root });
  if (r.status !== 0) throw Error(`git ${args.join(' ')}: ${r.stderr}`);
};
{
  const root = makeRoot();
  const r = runCli(root, ['--staged', '--gate']);
  check('C1 --gate in a non-repository fails explicitly (exit 1)',
    r.code === 1 && /FAIL/i.test(r.out) && /git|range|unresolvable|unreadable/i.test(r.out),
    `code=${r.code} out=${r.out}`);
  check('C1b --gate failure never prints a false OK', !/^OK:/m.test(r.out), r.out);
  rmSync(root, { recursive: true, force: true });
}
{
  const root = makeRoot();
  gitIn(root, ['init', '-q']);
  gitIn(root, ['config', 'user.email', 'fixture@example.com']);
  gitIn(root, ['config', 'user.name', 'Fixture']);
  writeFileSync(join(root, 'notes.txt'), 'x\n');
  gitIn(root, ['add', '.']);
  gitIn(root, ['commit', '-q', '-m', 'init']);
  const r = runCli(root, ['--gate', '--base', 'DOES_NOT_EXIST']);
  check('C2 --gate with an unresolvable base range fails explicitly (exit 1)',
    r.code === 1 && /FAIL/i.test(r.out) && /DOES_NOT_EXIST|range|unresolvable|unreadable/i.test(r.out),
    `code=${r.code} out=${r.out}`);
  check('C2b unresolvable range never prints a false OK', !/^OK:/m.test(r.out), r.out);
  const ok = runCli(root, ['--staged', '--gate']);
  check('C3 normal readable input still exits 0 with OK',
    ok.code === 0 && /^OK:/m.test(ok.out), `code=${ok.code} out=${ok.out}`);
  rmSync(root, { recursive: true, force: true });
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
