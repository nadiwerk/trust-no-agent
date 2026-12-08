// pre-push.test.mjs — fail-first coverage for the conditional CI-parity hook.
// tna-ci only earns its cost when the pushed diff touches the CI surface
// (.github/workflows/) — an unconditional hook is a tax on every push, and
// a silently-narrow one lets "green local, red CI" back in through workflow
// edits. The decision must be pure: stdin lines in, run/skip out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePushLines, ZERO, shouldRunTnaCi, CI_SURFACE, parseDivergence } from './pre-push.mjs';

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
