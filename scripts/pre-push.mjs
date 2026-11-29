#!/usr/bin/env node
/**
 * pre-push.mjs — the conditional CI-parity decision (feedback item: tna-ci
 * must earn its cost). The hook shim scripts/hooks/pre-push delegates here:
 * git feeds "local_ref local_sha remote_ref remote_sha" on stdin, we diff
 * each pushed range, and only when a path under .github/workflows/ changed
 * do we run `node scripts/tna-ci.mjs` — the validate job, verbatim, locally.
 *
 * Why conditional: the "green locally, red on CI" class enters through
 * workflow edits (new steps, renamed commands, YAML shape). Scripts and
 * docs alone cannot turn a runner red that a green local run could not —
 * charging the full suite on every push would teach people to bypass the
 * hook, which is worse than a narrow one.
 *
 * Ranges: an update diffs remote..local; a new remote ref diffs the
 * merge-base against origin/master (falling back to the tip commit); a
 * branch delete carries a zero local sha and is skipped. A diff failure
 * fails closed — an unverifiable push range is not proof the surface is
 * clean, so we run the suite rather than guess.
 *
 * Exported pure parts are covered by pre-push.test.mjs.
 */
import { spawnSync, execFileSync } from 'node:child_process';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const ZERO = '0000000000000000000000000000000000000000';
/** The only path prefix whose change can turn a green local run red on CI. */
export const CI_SURFACE = '.github/workflows/';

/** stdin lines -> {localRef, localSha, remoteRef, remoteSha}; blanks dropped. */
export function parsePushLines(stdin) {
  return String(stdin).split('\n')
    .map((l) => l.trim()).filter(Boolean)
    .map((l) => {
      const [localRef, localSha, remoteRef, remoteSha] = l.split(/\s+/);
      return { localRef, localSha, remoteRef, remoteSha };
    });
}

/** True when any changed path enters the CI surface. */
export function shouldRunTnaCi(paths) {
  return paths.some((p) => p.startsWith(CI_SURFACE));
}

/** Diff base for one pushed line: remote sha, else merge-base, else null. */
function diffBase(line) {
  if (line.remoteSha && line.remoteSha !== ZERO) return line.remoteSha;
  try {
    return execFileSync('git', ['merge-base', line.localSha, 'origin/master'],
      { cwd: ROOT, encoding: 'utf8' }).trim();
  } catch {
    // No tip~ fallback: a single-commit diff would silently miss workflow
    // changes in earlier unpushed commits — partial is fail-open, so the
    // caller treats an unverifiable range as a trigger instead.
    return null;
  }
}

/** Changed paths for one push line; null when the range cannot be diffed. */
function changedPaths(line) {
  const base = diffBase(line);
  if (!base) return null;
  try {
    const out = execFileSync('git', ['diff', '--name-only', `${base}..${line.localSha}`],
      { cwd: ROOT, encoding: 'utf8' });
    return out.split('\n').map((p) => p.trim()).filter(Boolean);
  } catch {
    return null;
  }
}

// ---- CLI ----
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let stdin = '';
  try { stdin = readFileSync(0, 'utf8'); } catch { /* no stdin */ }
  const lines = parsePushLines(stdin).filter((l) => l.localSha !== ZERO); // deletes skip
  if (!lines.length) process.exit(0);

  let trigger = false;
  for (const line of lines) {
    const paths = changedPaths(line);
    if (paths === null || shouldRunTnaCi(paths)) { trigger = true; break; }
  }
  if (!trigger) process.exit(0);

  console.log('CI surface changed in this push — running the validate job locally (tna-ci)...\n');
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'tna-ci.mjs')],
    { cwd: ROOT, stdio: 'inherit' });
  process.exit(r.status ?? 1);
}
