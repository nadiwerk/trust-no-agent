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
import { readFileSync, existsSync } from 'node:fs';

// Local-only contamination gate: its third-party blocklist must not ship, so a
// clean clone has no module to import. Present locally, the scan runs; absent,
// pre-push still enforces the CI-surface parity decision below.
let gate = null;
try { gate = await import('../.trust/local-gate/contamination-gate.mjs'); } catch { /* local-only */ }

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

/**
 * Committed-state doctrine (staging-miss incidents 2026-12-06, twice in one
 * release): the mirror validates the bytes the tests read — the working tree —
 * but the push ships the committed tree. When the two diverge the green run is
 * fiction: fixes sat uncommitted in the working tree while the mirror passed.
 * The mirror may only run when the tree IS the pushed commit.
 *
 * Tracked modifications block everywhere; untracked files block only inside
 * trees the suites enumerate (a stray note at the root is not mirror input).
 */
export const MIRROR_TREES = ['scripts/', 'skills/', 'plugin/', 'docs/', '.github/', 'veto-hooks/', 'evals/'];

export function parseDivergence(porcelain) {
  const blocking = [];
  for (const line of String(porcelain).split('\n')) {
    if (!line.trim()) continue;
    const xy = line.slice(0, 2);
    const path = line.slice(3).replace(/^"|"$/g, '').split(' -> ').pop();
    if (xy === '??') {
      if (MIRROR_TREES.some((t) => path.startsWith(t))) blocking.push({ path, kind: 'untracked-in-mirror-tree' });
    } else {
      blocking.push({ path, kind: 'tracked-modified' });
    }
  }
  return blocking;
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

  // Contamination scan — every push, before anything else. Contamination can
  // enter through any file, so this cannot be conditional on the CI surface:
  // third-party names and machine-local artifacts must never reach the shared
  // remote (standing goal no-local-no-third-party-in-shipped-surface). Scans
  // each pushed ref name plus the committed tip tree, baseline-ratcheted.
  if (gate) {
    let baseline = {};
    const baselinePath = join(ROOT, '.trust', 'local-gate', 'contamination-baseline.json');
    if (existsSync(baselinePath)) {
      try { baseline = JSON.parse(readFileSync(baselinePath, 'utf8')); } catch { /* malformed = no pins */ }
    }
    const contaminated = [];
    for (const line of lines) contaminated.push(...gate.scanRefName(line.localRef));
    const tips = [...new Set(lines.map((l) => l.localSha))];
    for (const tip of tips) {
      try {
        const { violations } = gate.scanTree(ROOT, tip);
        contaminated.push(...gate.applyBaseline(violations, baseline).fresh);
      } catch {
        console.error(`pre-push: contamination scan could not read ${tip} — an unverifiable push is not a clean one`);
        process.exit(1);
      }
    }
    if (contaminated.length) {
      console.error(`pre-push: contamination gate — ${contaminated.length} fresh violation(s) must never reach the remote:`);
      for (const v of contaminated.slice(0, 10)) console.error(`  ${v.file}:${v.line} [${v.pattern}]`);
      console.error('remove them, or pin intentional exceptions in the whitelist with owner sign-off');
      process.exit(1);
    }
  }

  let trigger = false;
  for (const line of lines) {
    const paths = changedPaths(line);
    if (paths === null || shouldRunTnaCi(paths)) { trigger = true; break; }
  }
  if (!trigger) process.exit(0);

  // Committed-state gate: the mirror validates the working tree, but the push
  // ships the committed tree — a divergence makes the green run fiction.
  let porcelain = '';
  try {
    porcelain = execFileSync('git', ['status', '--porcelain'], { cwd: ROOT, encoding: 'utf8' });
  } catch { /* unreadable tree is not proof of divergence; the suites decide */ }
  const blocking = parseDivergence(porcelain);
  if (blocking.length) {
    console.error(`pre-push: working tree diverges from the commit being pushed in ${blocking.length} file(s):`);
    for (const b of blocking.slice(0, 10)) console.error(`  ${b.kind}: ${b.path}`);
    console.error('the mirror would validate bytes you are not pushing — commit or stash them, then push again');
    process.exit(1);
  }

  console.log('CI surface changed in this push — running the validate job locally (tna-ci)...\n');
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'tna-ci.mjs')],
    { cwd: ROOT, stdio: 'inherit' });
  process.exit(r.status ?? 1);
}
