/**
 * approval-fixture — one canonical way to seed the sign-off + evidence state
 * a covered-action fixture needs (commit-signoff ticket 05).
 *
 * WHY THIS EXISTS
 * ---------------
 * Ticket 03 made evidence-only insufficient for covered actions: every test
 * fixture that grades an ALLOW path now needs a real git repo (the commit
 * state hash reads HEAD + the staged diff), fresh evidence, and a valid
 * one-shot approval written through the canonical module. Five suites seed
 * the same triple — one helper pins the shape so the fixtures cannot drift
 * into five slightly-wrong copies (the exact failure mode hermetic-git.mjs
 * was created to stop).
 *
 * Zero dependencies beyond the canonical approval module and hermetic-git.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { prepareApproval, recordApproval } from '../action-approval.mjs';
import { gitSpawn } from './hermetic-git.mjs';

const STATE_REL = join('.trust', 'tna-gate-state.json');

/** A real git repo: the commit state hash needs HEAD + a staged diff. */
export function makeGitRepo(dir) {
  for (const args of [['init', '-q'], ['config', 'user.email', 't@t'], ['config', 'user.name', 't']]) {
    gitSpawn(args, { cwd: dir });
  }
  writeFileSync(join(dir, 'seed.txt'), 'seed\n');
  gitSpawn(['add', 'seed.txt'], { cwd: dir });
  gitSpawn(['commit', '-q', '-m', 'seed'], { cwd: dir });
  return dir;
}

/** Fresh green-run evidence in the fixture's own .trust. */
export function seedEvidence(dir) {
  mkdirSync(join(dir, '.trust'), { recursive: true });
  writeFileSync(join(dir, STATE_REL), JSON.stringify({ testPassFresh: true, command: 'node x.test.mjs', updatedAt: new Date().toISOString() }));
}

/** Prepare + approve through the CANONICAL module — the shared artifact. */
export function seedApproval(dir, { hit = 'git commit', command = 'git commit -m x' } = {}) {
  const prep = prepareApproval({ hit, command, target: dir });
  if (!prep.ok) return { ok: false, reason: prep.reason };
  const rec = recordApproval(prep.fingerprint, { root: dir });
  return { ok: rec.ok, fingerprint: prep.fingerprint, reason: rec.reason };
}

/** Prepare ONLY (status pending) — for capture-seam witnesses. */
export function seedPending(dir, { hit = 'git commit', command = 'git commit -m x' } = {}) {
  return prepareApproval({ hit, command, target: dir });
}
