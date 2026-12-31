// pre-push.test.mjs — fail-first coverage for the conditional CI-parity hook.
// tna-ci only earns its cost when the pushed diff touches the CI surface
// (.github/workflows/) — an unconditional hook is a tax on every push, and
// a silently-narrow one lets "green local, red CI" back in through workflow
// edits. The decision must be pure: stdin lines in, run/skip out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitSpawn, hermeticEnv } from './test-fixtures/hermetic-git.mjs';
import {
  parsePushLines, ZERO, shouldRunTnaCi, CI_SURFACE, parseDivergence,
  eventBranches, resolveDiffBase, changedPathsForPush,
} from './pre-push.mjs';

const STDIN_UPDATE = 'refs/heads/feat/x aaaa1111 refs/heads/feat/x bbbb2222\n';
const STDIN_DELETE = 'refs/heads/old 0000000000000000000000000000000000000000 refs/heads/old cccc3333\n';
const STDIN_NEWREF = 'refs/heads/new aaaa1111 refs/heads/new 0000000000000000000000000000000000000000\n';

test('A1 stdin lines parse into ref + local/remote shas', () => {
  const lines = parsePushLines(STDIN_UPDATE);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].localSha, 'aaaa1111');
  assert.equal(lines[0].remoteSha, 'bbbb2222');
});

test('A2 deleted refs parse and are flagged — a delete never triggers parity', () => {
  const lines = parsePushLines(STDIN_DELETE);
  assert.equal(lines[0].localSha, ZERO);
});

test('A3 a new remote ref has a zero remote sha — range must widen, not break', () => {
  const lines = parsePushLines(STDIN_NEWREF);
  assert.equal(lines[0].remoteSha, ZERO);
});

test('B1 a diff touching .github/workflows/ runs the parity check', () => {
  assert.equal(shouldRunTnaCi(['.github/workflows/ci.yml']), true);
});

test('B2 a diff of scripts/docs/tests alone does not — the hook stays cheap', () => {
  assert.equal(shouldRunTnaCi(['scripts/doctor.mjs', 'docs/installation.md', 'evals/scenarios.md']), false);
});

test('B3 any single CI-surface file in a mixed diff still triggers', () => {
  assert.equal(shouldRunTnaCi(['scripts/x.mjs', '.github/workflows/release.yml']), true);
});

test('B4 an empty diff never triggers (push of an already-pushed ref)', () => {
  assert.equal(shouldRunTnaCi([]), false);
});

test('C1 the CI surface is the workflows directory, stated in one place', () => {
  assert.equal(CI_SURFACE, '.github/workflows/');
});

test('D1 the git hook shim exists and delegates to the node module', async () => {
  const { existsSync, readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const hook = join(process.cwd(), 'scripts', 'hooks', 'pre-push');
  assert.ok(existsSync(hook), 'scripts/hooks/pre-push must exist');
  const body = readFileSync(hook, 'utf8');
  assert.match(body, /pre-push\.mjs/, 'hook must delegate the decision to the testable module');
});

test('E1 tracked modification anywhere blocks the mirror run', () => {
  const out = parseDivergence(' M scripts/eval.mjs\n');
  assert.equal(out.length, 1);
  assert.equal(out[0].kind, 'tracked-modified');
});

test('E2 untracked file inside a mirror tree blocks', () => {
  const out = parseDivergence('?? scripts/new-probe.mjs\n');
  assert.equal(out.length, 1);
  assert.equal(out[0].kind, 'untracked-in-mirror-tree');
});

test('E3 untracked file outside mirror trees does not block — scratch is not mirror input', () => {
  assert.equal(parseDivergence('?? notes.txt\n').length, 0);
});

test('E4 a clean tree passes empty porcelain straight through', () => {
  assert.equal(parseDivergence('').length, 0);
  assert.equal(parseDivergence('\n').length, 0);
});

test('E5 staged-add and renamed paths both count as tracked divergence', () => {
  const out = parseDivergence('A  scripts/x.mjs\nR  scripts/a.mjs -> scripts/b.mjs\n');
  assert.equal(out.length, 2);
  assert.equal(out[1].path, 'scripts/b.mjs');
});

const gitOk = (args, cwd, env = {}) => {
  const r = gitSpawn(args, { cwd, env: { ...process.env, ...env } });
  if (r.status !== 0) throw Error(`git ${args.join(' ')} failed: ${r.stderr || r.stdout}`);
  return r.stdout.trim();
};

/** Detached PR workspace + clone without origin/<default> (actions/checkout shape). */
function makeDetachedPrFixture(defaultBranch) {
  const root = mkdtempSync(join(tmpdir(), 'pre-push-pr-'));
  const origin = join(root, 'origin.git');
  const seed = join(root, 'seed');
  gitOk(['init', '--bare', '-q', origin], root);
  mkdirSync(seed);
  gitOk(['init', '-q'], seed);
  gitOk(['config', 'user.email', 'fixture@example.com'], seed);
  gitOk(['config', 'user.name', 'Fixture'], seed);
  mkdirSync(join(seed, '.github', 'workflows'), { recursive: true });
  writeFileSync(join(seed, '.github', 'workflows', 'ci.yml'), 'name: CI\n');
  gitOk(['add', '.'], seed);
  gitOk(['commit', '-q', '-m', 'init'], seed);
  gitOk(['branch', '-M', defaultBranch], seed);
  gitOk(['remote', 'add', 'origin', origin], seed);
  gitOk(['push', '-q', 'origin', defaultBranch], seed);
  const baseSha = gitOk(['rev-parse', defaultBranch], seed);
  const workspace = join(root, 'work');
  mkdirSync(workspace);
  gitOk(['init', '-q'], workspace);
  gitOk(['config', 'user.email', 'fixture@example.com'], workspace);
  gitOk(['config', 'user.name', 'Fixture'], workspace);
  gitOk(['remote', 'add', 'origin', origin], workspace);
  gitOk(['fetch', '-q', '--depth=1', 'origin', baseSha], workspace);
  gitOk(['checkout', '-q', '--detach', 'FETCH_HEAD'], workspace);
  const hookTest = join(root, 'hook-test');
  gitOk(['clone', '-q', workspace, hookTest], root);
  gitOk(['config', 'user.email', 'ci@example.com'], hookTest);
  gitOk(['config', 'user.name', 'CI'], hookTest);
  gitOk(['commit', '-q', '--allow-empty', '-m', 'chore(test): valid'], hookTest);
  return { root, origin, workspace, hookTest, baseSha };
}

test('F1 event base/default branch comes from GITHUB_BASE_REF and the event JSON', () => {
  const root = mkdtempSync(join(tmpdir(), 'pre-push-event-'));
  try {
    const eventPath = join(root, 'event.json');
    writeFileSync(eventPath, JSON.stringify({
      pull_request: { base: { ref: 'main' } },
      repository: { default_branch: 'trunk' },
    }));
    const fromEnv = eventBranches({ GITHUB_BASE_REF: 'master', GITHUB_EVENT_PATH: eventPath });
    assert.deepEqual(fromEnv, ['main', 'trunk', 'master']);
    assert.deepEqual(eventBranches({}), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

for (const defaultBranch of ['master', 'main']) {
  test(`F2 detached PR clone without origin/${defaultBranch} resolves base and skips non-workflow change`, () => {
    const { root, hookTest } = makeDetachedPrFixture(defaultBranch);
    try {
      const env = hermeticEnv();
      const localSha = gitOk(['rev-parse', 'HEAD'], hookTest);
      const missing = gitSpawn(['rev-parse', '--verify', '--quiet', `origin/${defaultBranch}`], { cwd: hookTest });
      assert.notEqual(missing.status, 0, `fixture must lack origin/${defaultBranch}`);
      const line = { localRef: 'HEAD', localSha, remoteRef: 'refs/heads/ci-hook-test', remoteSha: ZERO };
      const base = resolveDiffBase(line, { cwd: hookTest, env });
      assert.ok(base, 'base must resolve from origin HEAD when no default-branch ref exists');
      const paths = changedPathsForPush(line, { cwd: hookTest, env });
      assert.deepEqual(paths, []);
      assert.equal(shouldRunTnaCi(paths), false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test('F3 detached PR clone still triggers when the pushed commit changes a workflow', () => {
  const { root, hookTest } = makeDetachedPrFixture('master');
  try {
    const env = hermeticEnv();
    writeFileSync(join(hookTest, '.github', 'workflows', 'ci.yml'), 'name: CI\n# changed\n');
    gitOk(['add', '.github/workflows/ci.yml'], hookTest);
    gitOk(['commit', '-q', '-m', 'ci: touch workflow'], hookTest);
    const localSha = gitOk(['rev-parse', 'HEAD'], hookTest);
    const line = { localRef: 'HEAD', localSha, remoteRef: 'refs/heads/ci-hook-test', remoteSha: ZERO };
    const paths = changedPathsForPush(line, { cwd: hookTest, env });
    assert.deepEqual(paths, ['.github/workflows/ci.yml']);
    assert.equal(shouldRunTnaCi(paths), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('F4 an unresolvable base fails closed (null -> full CI trigger), never tip-only', () => {
  const root = mkdtempSync(join(tmpdir(), 'pre-push-unknown-'));
  try {
    gitOk(['init', '-q'], root);
    gitOk(['config', 'user.email', 'fixture@example.com'], root);
    gitOk(['config', 'user.name', 'Fixture'], root);
    writeFileSync(join(root, 'file.txt'), 'x\n');
    gitOk(['add', '.'], root);
    gitOk(['commit', '-q', '-m', 'init'], root);
    const sha = gitOk(['rev-parse', 'HEAD'], root);
    gitOk(['checkout', '-q', '--detach', sha], root);
    gitOk(['branch', '-D', 'master'], root);
    gitOk(['remote', 'add', 'origin', join(root, 'does-not-exist.git')], root);
    const line = { localRef: 'HEAD', localSha: sha, remoteRef: 'refs/heads/new', remoteSha: ZERO };
    const env = hermeticEnv();
    assert.equal(resolveDiffBase(line, { cwd: root, env }), null);
    assert.equal(changedPathsForPush(line, { cwd: root, env }), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
