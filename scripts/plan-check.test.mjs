#!/usr/bin/env node
/**
 * Fail-first test for scripts/plan-check.mjs — the plan-vs-actual checker.
 * Zero dependencies. Run: node scripts/plan-check.test.mjs
 *
 * Seam: checkPlan(planPath, { root }) over .trust/<slug>/plan.md files.
 * What can be checked mechanically, is checked mechanically: every ticket row
 * carries a Verify command that is a declared repo gate (never "run the
 * tests"), the named branch resolves or is reported (landed+deleted is
 * legitimate — warn, never error), and declared issue files exist when an
 * issues dir is present. A plan with no proposal table is a structural error.
 */
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import { checkPlan } from './plan-check.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

const planDir = () => {
  const root = mkdtempSync(join(tmpdir(), 'plan-check-'));
  const dir = join(root, '.trust', 'x');
  mkdirSync(dir, { recursive: true });
  return { root, file: join(dir, 'plan.md') };
};

// A temp git repo whose branch topology is real: plan-check resolves branches
// against the root it is given, so the active-vs-landed doctrine can only be
// tested against actual refs (2026-12-06 — fictional branch names silently
// reclassified every fixture ticket as landed+deleted).
const gitRepoWithBranch = (branch, { merged = false } = {}) => {
  const root = mkdtempSync(join(tmpdir(), 'plan-check-git-'));
  const git = (args) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
  git(['init', '-b', 'master']);
  writeFileSync(join(root, 'f.txt'), 'x');
  git(['add', '.']);
  git(['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-m', 'init']);
  if (merged) {
    git(['branch', branch]);
  } else {
    git(['checkout', '-b', branch]);
    writeFileSync(join(root, 'g.txt'), 'y');
    git(['add', '.']);
    git(['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-m', 'work']);
    git(['checkout', 'master']);
  }
  return root;
};

const GOOD = `| # | Ticket | Branch | Worktree | PR | Cleanup | Undo | Verify |
|---|--------|--------|----------|----|---------|------|--------|
| 1 | coverage checker | \`feat/coverage-check\` | — (serial) | — | after push | \`git revert <sha>\` | \`node scripts/coverage.test.mjs\` |
| 2 | plan checker | \`feat/plan-check\` | — (serial) | — | after push | \`git revert <sha>\` | \`node scripts/slice-it.test.mjs\` |
`;

// ---- A. A well-formed plan produces no errors ----
{
  const { root, file } = planDir();
  writeFileSync(file, GOOD);
  const { errors } = checkPlan(file, { root: ROOT });
  check('A well-formed plan reports no errors', errors.length === 0, JSON.stringify(errors));
  rmSync(root, { recursive: true, force: true });
}

// ---- B. A Verify cell that is not a repo gate is an error naming the row,
//      but only for LIVE work: an unmerged active branch binds the doctrine,
//      a merged-into-trunk branch is landed and downgrades to a warning ----
{
  const gitRoot = gitRepoWithBranch('feat/coverage-check');
  const { file } = planDir();
  writeFileSync(file, GOOD.replace('`node scripts/coverage.test.mjs`', 'run the tests'));
  const { errors } = checkPlan(file, { root: gitRoot });
  check('B unverifiable Verify cell reported by ticket (active unmerged branch)',
    errors.some((e) => /coverage checker|ticket 1|row 1/i.test(e)), JSON.stringify(errors));
  rmSync(gitRoot, { recursive: true, force: true });
}
{
  const gitRoot = gitRepoWithBranch('feat/coverage-check', { merged: true });
  const { file } = planDir();
  writeFileSync(file, GOOD.replace('`node scripts/coverage.test.mjs`', 'run the tests'));
  const { errors, warns } = checkPlan(file, { root: gitRoot });
  check('B2 merged-into-trunk branch downgrades the verify drift to a warn',
    errors.length === 0 && warns.some((w) => /coverage checker|ticket 1/i.test(w)),
    JSON.stringify({ errors, warns }));
  rmSync(gitRoot, { recursive: true, force: true });
}

// ---- C. A plan with no proposal table is a structural error ----
{
  const { root, file } = planDir();
  writeFileSync(file, '# plan\n\nno table here\n');
  const { errors } = checkPlan(file, { root: ROOT });
  check('C missing table reported', errors.some((e) => /table/i.test(e)), JSON.stringify(errors));
  rmSync(root, { recursive: true, force: true });
}

// ---- D. An unresolvable branch name warns, never errors (landed+deleted is legitimate) ----
{
  const { root, file } = planDir();
  writeFileSync(file, GOOD.replace('`feat/plan-check`', '`feat/never-existed`'));
  const { errors, warns } = checkPlan(file, { root: ROOT });
  check('D missing branch warns not errors',
    errors.length === 0 && warns.some((w) => w.includes('feat/never-existed')),
    `errors=${JSON.stringify(errors)} warns=${JSON.stringify(warns)}`);
  rmSync(root, { recursive: true, force: true });
}

// ---- E. Issues dir present + ticket file missing → warn naming the ticket ----
{
  const { root, file } = planDir();
  mkdirSync(join(root, '.trust', 'x', 'issues'), { recursive: true });
  writeFileSync(file, GOOD);
  const { errors, warns } = checkPlan(file, { root: ROOT });
  check('E missing issue file warns naming the ticket',
    errors.length === 0 && warns.length > 0, `errors=${JSON.stringify(errors)} warns=${JSON.stringify(warns)}`);
  rmSync(root, { recursive: true, force: true });
}

// ---- F. CI runs a tracked non-vacuous fixture, independent of local .trust ----
// `.trust/` is gitignored, so a clean CI checkout has no plans: bare
// `node scripts/plan-check.mjs` printed "OK: no plans — nothing to check"
// (vacuous), while a developer checkout could fail on stale local plans.
// Contract: CI runs a TRACKED fixture plan through the same checker; tna-ci
// mirrors that step verbatim, so local .trust state cannot red it.
{
  const FIXTURE_REL = 'scripts/fixtures/plan-check/plan.md';
  const fixture = join(ROOT, FIXTURE_REL);
  const ciText = readFileSync(join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
  const planStep = /- name: plan drift check\s*\n\s*run:\s*(.+)/.exec(ciText)?.[1] ?? '';
  check('F1 CI plan-check step runs the tracked fixture, never the bare .trust scan',
    planStep.includes('--plan') && planStep.includes(FIXTURE_REL),
    planStep);
  check('F2 the tracked fixture exists', existsSync(fixture), FIXTURE_REL);
  if (existsSync(fixture)) {
    const res = checkPlan(fixture, { root: ROOT });
    check('F3 the tracked fixture holds with zero errors and warns (non-vacuous)',
      res.errors.length === 0 && res.warns.length === 0,
      JSON.stringify(res));
    const cli = spawnSync(process.execPath, [join(ROOT, 'scripts', 'plan-check.mjs'), '--plan', fixture], {
      cwd: ROOT, encoding: 'utf8', timeout: 20000,
    });
    check('F4 the exact CI invocation exits 0 and reports a checked plan, never "no plans"',
      cli.status === 0 && /1 plan\(s\) hold/.test(cli.stdout) && !/no plans/.test(cli.stdout),
      `status=${cli.status} out=${cli.stdout.slice(0, 200)} err=${cli.stderr.slice(0, 200)}`);
    const tna = spawnSync(process.execPath, [join(ROOT, 'scripts', 'tna-ci.mjs'), '--list'], {
      cwd: ROOT, encoding: 'utf8', timeout: 20000,
    });
    check('F5 tna-ci mirrors the tracked-fixture plan-check step (local stale .trust cannot red it)',
      tna.status === 0 && tna.stdout.includes(`node scripts/plan-check.mjs --plan ${FIXTURE_REL}`),
      tna.stdout.split('\n').filter((l) => /plan-check/.test(l)).join(' | '));
  }
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
