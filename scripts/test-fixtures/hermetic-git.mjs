/**
 * hermetic-git — fixture git invocations that cannot reach the surrounding
 * repository (commit-signoff ticket 03 incident, 2026-12-12).
 *
 * THE INCIDENT THIS EXISTS FOR
 * ----------------------------
 * Git exports GIT_DIR / GIT_INDEX_FILE / GIT_WORK_TREE and friends to hook
 * processes. This repo runs its test battery from a pre-commit hook, so a
 * fixture that spawned `git init && git config && git add && git commit` in a
 * throwaway directory INHERITED those variables and operated on the real
 * checkout instead: `git config` wrote the fixture identity into the repo's
 * own config, `git add` staged into the real index (which held a pending
 * ticket commit), and `git commit -m seed` committed that index onto the
 * live branch. A fixture cwd of /tmp was not enough — the environment, not
 * the cwd, chose the repository.
 *
 * The rule: every fixture git call runs with GIT_* scrubbed. Inherited
 * author/committer identities are scrubbed too — a fixture must never
 * attribute its commit to the person running the tests.
 *
 * Zero dependencies; import from any test or fixture module.
 */

import { spawnSync } from 'node:child_process';

const SCRUB = [
  'GIT_DIR',
  'GIT_INDEX_FILE',
  'GIT_WORK_TREE',
  'GIT_PREFIX',
  'GIT_COMMON_DIR',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_NAMESPACE',
  'GIT_AUTHOR_NAME',
  'GIT_AUTHOR_EMAIL',
  'GIT_AUTHOR_DATE',
  'GIT_COMMITTER_NAME',
  'GIT_COMMITTER_EMAIL',
  'GIT_COMMITTER_DATE',
];

/** The environment a fixture git call may run under: everything except git's own plumbing variables. */
export function hermeticEnv(env = process.env) {
  const out = { ...env };
  for (const key of SCRUB) delete out[key];
  return out;
}

/** Spawn git with a scrubbed environment — the only sanctioned fixture form. */
export function gitSpawn(args, { cwd, env = process.env, encoding = 'utf8' } = {}) {
  return spawnSync('git', args, { cwd, env: hermeticEnv(env), encoding });
}
