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
 * merge-base against the event base/default branch (GITHUB_BASE_REF /
 * GITHUB_EVENT_PATH, origin/HEAD, origin/master, origin/main, or the remote's
 * HEAD commit from ls-remote — the detached PR checkout shape). A branch
 * delete carries a zero local sha and is skipped. A diff failure fails closed
 * — an unverifiable push range is not proof the surface is clean, so we run
 * the suite rather than guess; we never fall back to diffing only the tip
 * commit, which would silently miss workflow changes in earlier unpushed
 * commits.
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

function gitOut(args, cwd, env, timeout = 15000) {
  try {
    return execFileSync('git', args, {
      cwd,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout,
    }).trim();
  } catch {
    return null;
  }
}

/** Default/base branch names announced by the CI event environment, if any. */
export function eventBranches(env = process.env) {
  const names = [];
  const eventPath = env.GITHUB_EVENT_PATH;
  if (eventPath) {
    try {
      const event = JSON.parse(readFileSync(eventPath, 'utf8'));
      const base = event?.pull_request?.base?.ref;
      const repoDefault = event?.repository?.default_branch;
      if (typeof base === 'string' && base.trim()) names.push(base.trim());
      if (typeof repoDefault === 'string' && repoDefault.trim()) names.push(repoDefault.trim());
    } catch { /* unreadable event is not a branch source */ }
  }
  if (typeof env.GITHUB_BASE_REF === 'string' && env.GITHUB_BASE_REF.trim()) {
    names.push(env.GITHUB_BASE_REF.trim());
  }
  return [...new Set(names)];
}

function resolveCommit(ref, cwd, env, fetchBranch) {
  const verify = (r) => gitOut(['rev-parse', '--verify', '--quiet', `${r}^{commit}`], cwd, env);
  const existing = verify(ref);
  if (existing) return existing;
  if (fetchBranch) {
    // Shallow PR checkouts have no origin/<default> ref; fetch it on demand.
    gitOut(['fetch', '--quiet', '--no-tags', 'origin', fetchBranch], cwd, env);
    const fetched = gitOut(['rev-parse', '--verify', '--quiet', 'FETCH_HEAD^{commit}'], cwd, env);
    if (fetched) return fetched;
  }
  return null;
}

/**
 * Diff base for one pushed line: remote sha, else merge-base against a
 * resolvable default branch, else null (fail closed in the caller).
 */
export function resolveDiffBase(line, opts = {}) {
  const cwd = opts.cwd ?? ROOT;
  const env = opts.env ?? process.env;
  if (line.remoteSha && line.remoteSha !== ZERO) return line.remoteSha;

  const branchNames = eventBranches(env);
  const lsRemote = gitOut(['ls-remote', '--symref', 'origin', 'HEAD'], cwd, env);
  if (lsRemote) {
    for (const l of lsRemote.split('\n')) {
      const sym = /^ref:\s+refs\/heads\/(\S+)\s+HEAD$/.exec(l.trim());
      if (sym) branchNames.push(sym[1]);
    }
  }
  branchNames.push('master', 'main');

  const sym = gitOut(['symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD'], cwd, env);
  const candidates = [];
  const add = (ref, fetchBranch = null) => {
    if (!ref) return;
    if (!candidates.some((c) => c.ref === ref)) candidates.push({ ref, fetchBranch });
  };
  for (const branch of branchNames) {
    add(`refs/remotes/origin/${branch}`, branch);
    add(`origin/${branch}`, branch);
    add(branch, branch);
  }
  if (sym) add(sym);
  add('origin/HEAD', 'HEAD');
  // Detached PR workspace: origin has no branch refs, but its HEAD resolves to
  // the checked-out base commit; that commit is already present in a clone.
  const remoteHead = lsRemote?.split('\n').map((l) => l.trim()).find((l) => /^[0-9a-f]{40}\tHEAD$/.test(l))?.split('\t')[0];
  if (remoteHead) add(remoteHead, 'HEAD');

  for (const { ref, fetchBranch } of candidates) {
    const commit = resolveCommit(ref, cwd, env, fetchBranch);
    if (!commit) continue;
    const base = gitOut(['merge-base', line.localSha, commit], cwd, env);
    if (base) return base;
  }
  return null;
}

/** Changed paths for one push line; null when the range cannot be diffed. */
export function changedPathsForPush(line, opts = {}) {
  const cwd = opts.cwd ?? ROOT;
  const env = opts.env ?? process.env;
  const base = resolveDiffBase(line, opts);
  if (!base) return null;
  const out = gitOut(['diff', '--name-only', `${base}..${line.localSha}`], cwd, env);
  if (out === null) return null;
  return out.split('\n').map((p) => p.trim()).filter(Boolean);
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
    const paths = changedPathsForPush(line);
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
