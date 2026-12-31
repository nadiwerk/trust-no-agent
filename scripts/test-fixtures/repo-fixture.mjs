/**
 * repo-fixture — shared fixture helpers for covered-action tests.
 *
 * One canonical way to build a real git repo and seed fresh green-run evidence
 * in the fixture's own .trust (hermetic-git keeps git config isolated).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitSpawn } from './hermetic-git.mjs';
import { bindingFields } from '../evidence-binding.mjs';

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
  writeFileSync(join(dir, STATE_REL), JSON.stringify({
    testPassFresh: true, command: 'node x.test.mjs', ...bindingFields(dir), updatedAt: new Date().toISOString(),
  }));
}
