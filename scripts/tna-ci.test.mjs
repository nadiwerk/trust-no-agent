#!/usr/bin/env node
/**
 * Fail-first test for scripts/tna-ci.mjs — run ci.yml locally, verbatim.
 * Zero dependencies. Run: node scripts/tna-ci.test.mjs
 *
 * Seam: parseSteps(ciText) -> [{name, run}] and the CLI --list mode. The
 * class bug this kills is "green locally, red on CI" — the parity must be
 * mechanical, not aspirational.
 */
import { mkdtempSync, writeFileSync, rmSync, mkdirSync, readFileSync, copyFileSync, readdirSync, existsSync } from 'node:fs';
import { spawnSync, spawn } from 'node:child_process';
import { gitSpawn } from './test-fixtures/hermetic-git.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseSteps } from './tna-ci.mjs';

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

const CI_FIXTURE = `name: CI
jobs:
  validate:
    steps:
      - uses: actions/checkout@abc
      - name: Validate structure
        run: node scripts/validate.mjs
      - name: Eval consistency
        run: node scripts/eval.mjs
      - name: Broken step
        run: node scripts/does-not-exist.mjs
  validate-other:
    steps:
      - name: Other step
        run: echo should-not-appear
`;

// ---- A. parseSteps extracts run steps in order, uses-steps skipped ----
{
  const steps = parseSteps(CI_FIXTURE);
  check('A1 three run steps found', steps.length === 3, JSON.stringify(steps.map((s) => s.name)));
  check('A2 order + commands preserved',
    steps[0].run === 'node scripts/validate.mjs' && steps[1].name === 'Eval consistency');
  check('A3 steps outside the validate job are excluded',
    steps.every((s) => s.name !== 'Other step'), JSON.stringify(steps));
}

// ---- B. Concurrent runners serialize through a lock file that is released ----
const lockFilesFor = (home) => {
  const dir = join(home, '.cache', 'trust-no-agent');
  return existsSync(dir) ? readdirSync(dir).filter((f) => /^ci-.*\.lock$/.test(f)) : [];
};
{
  const root = mkdtempSync(join(tmpdir(), 'tna-ci-lock-'));
  const home = join(root, 'home');
  mkdirSync(join(root, 'scripts'));
  mkdirSync(join(root, '.github/workflows'), { recursive: true });
  copyFileSync(new URL('./tna-ci.mjs', import.meta.url), join(root, 'scripts', 'tna-ci.mjs'));
  writeFileSync(join(root, '.github/workflows/ci.yml'),
    'name: CI\njobs:\n  validate:\n    steps:\n      - name: Slow\n        run: node -e "setTimeout(()=>{}, 400)"\n');
  const child = spawn(process.execPath, ['scripts/tna-ci.mjs', '--compact'], {
    cwd: root,
    env: { ...process.env, HOME: home, TMPDIR: root, TMP: root, TEMP: root },
    stdio: 'ignore',
  });
  let seenDuring = false;
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    if (lockFilesFor(home).length === 1) { seenDuring = true; break; }
    await new Promise((r) => setTimeout(r, 20));
  }
  const code = await new Promise((res) => child.on('exit', (c) => res(c)));
  check('B1 a repository-scoped lock file exists while the runner is active', seenDuring);
  check('B2 the lock file is removed after a successful run',
    code === 0 && lockFilesFor(home).length === 0,
    `code=${code} locks=${JSON.stringify(lockFilesFor(home))}`);
  rmSync(root, { recursive: true, force: true });
}

// ---- C. The real ci.yml parses and contains the new gates ----
{
  const { readFileSync } = await import('node:fs');
  const realText = readFileSync(join(process.cwd(), '.github', 'workflows', 'ci.yml'), 'utf8');
  const real = parseSteps(realText);
  const shard1 = parseSteps(realText, 'validate');
  const shard2 = parseSteps(realText, 'validate-shard-2');
  check('B1 real ci.yml yields run steps', real.length > 50, `found ${real.length}`);
  check('B3 validate shards partition the local mirror', shard1.length > 0 && shard2.length > 0 && shard1.length + shard2.length === real.length && shard2[0].name === 'Site acceptance contract', `shard1=${shard1.length} shard2=${shard2.length} all=${real.length}`);
  check('B2 coverage + secrets steps present',
    real.some((s) => s.run === 'node scripts/coverage.mjs')
    && real.some((s) => s.run === 'node scripts/secrets-scan.mjs --tree'));
}

{
  const root = mkdtempSync(join(tmpdir(), 'tna-ci-'));
  const put = (file, data) => writeFileSync(join(root, file), data);
  const home = join(root, 'home');
  const run = (...args) => spawnSync(process.execPath, ['scripts/tna-ci.mjs', ...args], {
    cwd: root, encoding: 'utf8', env: { ...process.env, HOME: home, TMPDIR: root, TMP: root, TEMP: root },
  });
  const git = (...args) => {
    const r = gitSpawn(args, { cwd: root });
    if (r.status !== 0) throw Error(String(r.stderr));
    return r.stdout.trim();
  };
  mkdirSync(join(root, 'scripts'));
  mkdirSync(join(root, '.github/workflows'), { recursive: true });
  copyFileSync(new URL('./tna-ci.mjs', import.meta.url), join(root, 'scripts/tna-ci.mjs'));
  put('.github/workflows/ci.yml', CI_FIXTURE.replace('eval.mjs', 'a.test.mjs').replace('does-not-exist.mjs', 'b.test.mjs'));
  put('scripts/validate.mjs', 'console.log("verbose".repeat(2000))');
  put('scripts/a.test.mjs', 'import "./a.mjs"');
  put('scripts/a.mjs', '');
  put('scripts/b.test.mjs', 'console.error("failure detail"); process.exit(7)');
  const failed = run('--compact');
  const log = /Log: (.+)/.exec(failed.stdout)?.[1];
  check('compact failure preserves status, name and diagnostics', failed.status === 1 &&
    failed.stderr.includes('Broken step') && failed.stderr.includes('failure detail') && failed.stdout.length < 500);
  check('the lock file is removed after a failed run',
    lockFilesFor(home).length === 0, JSON.stringify(lockFilesFor(home)));
  check('complete output is available locally', log && readFileSync(log, 'utf8').includes('verbose'.repeat(2000)));
  git('init', '-q');
  put('.gitignore', 'tna-ci-*/\n');
  git('add', '.');
  const base = git('write-tree');
  put('scripts/a.mjs', 'export const a = 1;');
  const affected = (...args) => run('--affected', '--base', base, ...args);
  const selected = affected('--compact');
  check('affected runs gates and related tests only', selected.status === 0 && selected.stdout.includes('2/3') && selected.stdout.length < 500);
  check('the lock file is removed after a selected run',
    lockFilesFor(home).length === 0, JSON.stringify(lockFilesFor(home)));
  git('add', 'scripts/a.mjs');
  check('staged changes included', !affected('--list').stdout.includes('Broken step'));
  put('scripts/a.mjs', '');
  check('unstaged reversal cannot hide a staged edit', affected('--list').stdout.includes('2/3'));
  put('scripts/b.test.mjs', 'import "./a.mjs"');
  git('add', 'scripts/b.test.mjs');
  const reference = git('write-tree');
  const dependents = run('--affected', '--base', reference, '--list');
  check('reverse dependencies included', dependents.stdout.includes('Broken step') && dependents.stdout.includes('Eval consistency'));
  put('scripts/b.test.mjs', 'console.error("failure detail"); process.exit(7)');
  put('scripts/a.mjs', 'export const a = 1;');
  put('unknown.txt', '');
  check('unknown untracked changes restore full suite', affected('--list').stdout.includes('Broken step'));
  check('default still runs full suite', run().status === 1);
  check('no lock file remains after the full-suite failure',
    lockFilesFor(home).length === 0, JSON.stringify(lockFilesFor(home)));
  rmSync(root, { recursive: true, force: true });
}

// ---- D. Bounded parallel jobs run independent steps concurrently ----
{
  const root = mkdtempSync(join(tmpdir(), 'tna-ci-parallel-'));
  const home = join(root, 'home');
  const put = (file, data) => writeFileSync(join(root, file), data);
  const run = (...args) => spawnSync(process.execPath, ['scripts/tna-ci.mjs', ...args], {
    cwd: root, encoding: 'utf8', env: { ...process.env, HOME: home, TMPDIR: root, TMP: root, TEMP: root },
  });
  mkdirSync(join(root, 'scripts'));
  mkdirSync(join(root, '.github/workflows'), { recursive: true });
  copyFileSync(new URL('./tna-ci.mjs', import.meta.url), join(root, 'scripts', 'tna-ci.mjs'));
  put('.github/workflows/ci.yml', `name: CI
jobs:
  validate:
    steps:
      - name: Wait A
        run: node scripts/wait-a.mjs
      - name: Wait B
        run: node scripts/wait-b.mjs
`);
  const waiter = (mine, other) => `import { writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
const dir = process.cwd();
writeFileSync(join(dir, ${JSON.stringify(mine)}), '1');
const until = Date.now() + 2000;
while (!existsSync(join(dir, ${JSON.stringify(other)}))) {
  if (Date.now() > until) { console.error('timed out waiting for ' + ${JSON.stringify(other)}); process.exit(1); }
  await new Promise((r) => setTimeout(r, 25));
}
`;
  put('scripts/wait-a.mjs', waiter('a.ready', 'b.ready'));
  put('scripts/wait-b.mjs', waiter('b.ready', 'a.ready'));
  const bad = run('--jobs', 'nope');
  check('D1 invalid --jobs exits 2 with a clear error',
    bad.status === 2 && /jobs/i.test(bad.stderr), `status=${bad.status} stderr=${bad.stderr}`);
  const parallel = run('--jobs', '2');
  check('D2 --jobs 2 runs independent barrier steps concurrently',
    parallel.status === 0, `${parallel.stdout}${parallel.stderr}`.slice(-300));
  rmSync(root, { recursive: true, force: true });
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
