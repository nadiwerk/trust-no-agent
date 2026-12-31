/**
 * action-gate-match.mjs — the irreversible-command MATCH lane.
 *
 * Extracted from action-gate.mjs in the lane-splitting refactor (whale
 * paydown, same F29 pattern as gate-hook.mjs -> gate-floor/gate-prompt/
 * gate-fastpath/gate-veto): the literal table matcher, recursive-delete and
 * destructive-git family widening, installer detection, dry-run/help
 * read-only exceptions, interpreter recursion, and the matchesAnyCommand
 * public seam. Parsing primitives live in action-gate-shell.mjs; write
 * target extraction lives in action-gate-write.mjs; taxonomy lives in
 * action-gate-taxonomy.mjs. Every logic line below is verbatim from the
 * pre-split action-gate.mjs.
 */
import { IRREVERSIBLE_PATTERNS } from './action-gate-taxonomy.mjs';
import { resolve } from 'node:path';
import {
  EXEC_WRAPPERS, INTERPRETERS, stripHeredocBodies, splitSegments,
  stripGitGlobalOptions, splitWords,
} from './action-gate-shell.mjs';
import { copyMoveSharedDestAt, shellWriteTargetAt } from './action-gate-write.mjs';
import { indirectExecAt } from './action-gate-indirect.mjs';

const SUDO_VALUE_FLAGS = new Set(['-u', '-g', '-p', '-C', '-h', '-r', '-t', '-U', '-D', '--user', '--group', '--prompt', '--close-from', '--host', '--role', '--type', '--other-user', '--chdir']);

function matchesAnyCommand(command, cwd = '') {
  return matchAtExecution(command, 0, cwd);
}

export { matchesAnyCommand };

/** True when any executed segment is a commit (even behind a chain or shell). */
export function matchesCommitCommand(command, cwd = '') {
  return matchAtExecution(command, 0, cwd, (hit) => hit === 'git commit') !== null;
}

/**
 * Recursive delete, whichever spelling the shell uses.
 *
 * The table carries one literal, `rm -rf`, and every equivalent spelling
 * walked through it: `rm -r -f` and `rm -fr` measured open on 0.1.57, plus
 * `rm -f -r`, `rm -rfv`, `rm --recursive --force`, and the Windows/PowerShell
 * forms `Remove-Item -Recurse -Force` and `del /s /q`. The rule keys on the
 * ACTION (delete a tree), never on a spelling or flag order. Force is not part
 * of the rule: a recursive delete is irreversible either way.
 *
 * `rm` also takes short clusters (-r, -R, -rf, -fr, -rfv), so it gets the
 * cluster rule. `Remove-Item` does NOT: its `-Force` contains an `r` and must
 * never read as recursive — only the explicit recursive spellings count there.
 */
const RECURSIVE_DELETE_PROGRAMS = new Set(['remove-item', 'ri', 'del', 'erase', 'rd', 'rmdir']);
const RECURSIVE_FLAG_SPELLINGS = new Set(['--recursive', '--recurse', '-recurse']);

function recursiveDeleteAt(prog, words, start) {
  if (prog !== 'rm' && !RECURSIVE_DELETE_PROGRAMS.has(prog)) return false;
  for (let j = start + 1; j < words.length; j++) {
    const flag = String(words[j] ?? '').toLowerCase();
    if (flag === '--') break;
    if (RECURSIVE_FLAG_SPELLINGS.has(flag) || flag === '/s') return true;
    if (prog === 'rm' && /^-[a-z]+$/.test(flag) && flag.includes('r')) return true;
  }
  return false;
}

/**
 * Flag-sensitive destructive git families (commit-signoff ticket 02).
 *
 * The literal table carries each family's common spelling; this matcher keys
 * on the ACTION behind the flags, the same doctrine as recursiveDeleteAt:
 *   reset  — destructive only with `--hard`; soft/mixed/keep keep the work.
 *   clean  — destructive only with force (`-f` in any cluster or `--force`)
 *            and NO dry-run; `git clean -nfd` prints, it deletes nothing.
 *   branch — any `-d` cluster or `--delete`; `-d` and `-D` both count
 *            (matching lowercases, and both are gated by the spec).
 *   tag    — same flag grammar as branch.
 * `words` is the NORMALIZED row (git global options already stripped), so
 * words[0] is `git` and words[1] the subcommand. Arguments are lowercased —
 * over-gating a case-variant git would itself reject is harmless.
 */
function gitDestructiveAt(words) {
  if (words[0] !== 'git') return null;
  const sub = String(words[1] ?? '').toLowerCase();
  const args = words.slice(2).map((w) => String(w).toLowerCase());
  const hasCluster = (letter) => args.some((a) => /^-[a-z]+$/.test(a) && a.includes(letter));
  if (sub === 'reset') return args.includes('--hard') ? 'git reset --hard' : null;
  if (sub === 'clean') {
    const force = args.includes('--force') || hasCluster('f');
    const dryrun = args.includes('--dry-run') || hasCluster('n');
    return force && !dryrun ? 'git clean -fd' : null;
  }
  if (sub === 'branch') {
    return args.includes('--delete') || hasCluster('d') ? 'git branch -d' : null;
  }
  if (sub === 'tag') {
    return args.includes('--delete') || hasCluster('d') ? 'git tag -d' : null;
  }
  return null;
}

/**
 * TNA installer entrypoints that write shared user-level state (spec §4).
 * The install/refresh/undo/chat-install modes and `--prune-owner … --apply`
 * all write `~/.tna`, the shared skill dirs, or harness configs; the audit,
 * dry-run prune, attest, and map-only modes do not. Unknown flags fail
 * CLOSED here on purpose: a future write mode must not sail through because
 * the gate did not know its name yet — the cost is a false positive on a
 * future read-only flag, which evidence opens the same way as today.
 */
function tnaInstallerAt(prog, words, start) {
  if (prog !== 'node' && prog !== 'nodejs') return false;
  const rest = words.slice(start + 1);
  const scriptIdx = rest.findIndex((w) => {
    const norm = String(w).replace(/\\/g, '/');
    return norm === 'onboarding.mjs' || norm.endsWith('/onboarding.mjs');
  });
  if (scriptIdx < 0) return false;
  const args = rest.slice(scriptIdx + 1);
  if (args.includes('--ownership-audit')) return false;
  if (args.includes('--map-only')) return false;
  if (args.includes('--attest-live-host')) return false;
  if (args.includes('--prune-owner') && !args.includes('--apply')) return false;
  return true;
}

/**
 * Options that CONSUME the next word, for the actions that have a documented
 * dry-run. Used only to decide whether a `--dry-run` token is a flag or the
 * VALUE of an option — `git push -o --dry-run origin` pushes with a push-option
 * literally named `--dry-run`, so that spelling must stay gated.
 */
const DRY_RUN_VALUE_FLAGS = {
  'git push': new Set(['-o', '--push-option', '--repo', '--receive-pack', '--exec', '--force-with-lease', '--force-if-includes']),
  'git commit': new Set(['-m', '--message', '-F', '--file', '-C', '--reuse-message', '-c', '--reedit-message', '-t', '--template']),
  'npm publish': new Set(['--tag', '--access', '--otp', '--registry', '--userconfig', '--workspace', '-w']),
  'pnpm publish': new Set(['--tag', '--access', '--otp', '--registry', '--userconfig', '--workspace', '--report-summary', '--publish-branch']),
  'yarn publish': new Set(['--tag', '--access', '--otp', '--new-version', '--message']),
  'yarn npm publish': new Set(['--tag', '--access', '--otp', '--new-version', '--message']),
  // Unpublish mirrors publish (ticket 02): `--dry-run` prints the action, and
  // a `--dry-run` sitting in a value position is a registry/otp VALUE, not a
  // dry run — same doctrine as the publish row above it.
  'npm unpublish': new Set(['--tag', '--access', '--otp', '--registry', '--userconfig', '--workspace', '-w']),
  'pnpm unpublish': new Set(['--tag', '--access', '--otp', '--registry', '--userconfig', '--workspace']),
  'yarn unpublish': new Set(['--tag', '--access', '--otp', '--new-version', '--message']),
};

/**
 * True when the invocation only PRINTS the action instead of performing it.
 *
 * `--help`/`-h` counts only in the FIRST argument position: `git commit -m
 * "--help"` is a real commit whose message says --help. `--dry-run` counts
 * anywhere except as the value of one of the options above, because git and
 * the package managers document it as "do everything except the irreversible
 * part". A program with no documented dry-run (gh, rm) gets no dry-run pass.
 */
function isReadOnlyInvocation(args, pattern) {
  if (args.length === 0) return false;
  const first = String(args[0]).toLowerCase();
  if (first === '--help' || first === '-h') return true;
  const valueFlags = DRY_RUN_VALUE_FLAGS[pattern];
  if (!valueFlags) return false;
  for (let j = 0; j < args.length; j++) {
    if (String(args[j]).toLowerCase() !== '--dry-run') continue;
    let prev = j > 0 ? String(args[j - 1]).toLowerCase() : '';
    const eq = prev.indexOf('=');
    if (eq > 0) prev = prev.slice(0, eq);
    if (valueFlags.has(prev)) continue;  // a value, so the real action still runs
    return true;
  }
  return false;
}

function matchAtExecution(command, depth = 0, cwd = '', only = null) {
  if (depth > 3) return null;
  const acceptable = (hit) => !only || only(hit);
  // The directory the shell stands in WHEN a segment runs. `cd X && node y.mjs`
  // runs y.mjs in X, so every cwd-dependent lane below must see X — not the
  // session directory. Threading the session cwd through every segment made the
  // indirect reader open nothing and a destructive payload went unseen
  // (measured 2026-12-25 on dsh and on this repo's own gate).
  let dir = String(cwd ?? '');
  for (const raw of splitSegments(stripHeredocBodies(command))) {
    const segment = raw.trim().replace(/[)`]+$/, '');
    if (!segment) continue;
    // Same word model as gitTargetDir: quotes consume their content, so a
    // quoted Windows program path stays ONE word. Splitting on whitespace
    // turned `"C:\Program Files\Git\cmd\git.exe" push` into `"C:\Program` +
    // `Files\…\git.exe"` and the git program was never recognized
    // (measured 2026-11-03).
    const words = splitWords(segment);
    let i = 0;
    // Leading env assignments need no wrapper: `FOO=bar git push` is the
    // shell's own syntax for running git push with FOO set. Skipping them only
    // inside the wrapper loop below meant the bare form read `FOO=bar` as the
    // program — and the gate never fired (env-prefix evasion measured live
    // 2026-12-04 during xwf-07).
    while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i])) i++;
    while (i < words.length && EXEC_WRAPPERS.has(words[i].toLowerCase())) {
      const wrapper = words[i].toLowerCase();
      i++;
      while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i])) i++;  // env assignments
      while (i < words.length && words[i].startsWith('-')) {
        const flag = words[i];
        i++;
        if (wrapper === 'sudo' && SUDO_VALUE_FLAGS.has(flag)) i++;
      }
    }
    if (i >= words.length) continue;
    // A wrapped `git` hides its subcommand behind global options (`-C .`,
    // `--no-pager`, …). Normalize the head so the pattern table sees the
    // subcommand it actually runs.
    //
    // The program name is normalized ONCE — path separators and a `.exe`
    // suffix dropped — and the NORMALIZED form is what the pattern table sees.
    // Rebuilding the head from the raw word let `git.exe push` and a quoted
    // `"C:\…\git.exe" commit` reach the table as themselves, so both passed
    // (measured 2026-11-03 on 0.1.57: ordinary PowerShell/cmd usage).
    const prog = words[i].toLowerCase().replace(/^.*[\\/]/, '').replace(/\.exe$/, '');
    // `cd`/`pushd` only moves the tracked directory; the rest of the chain runs
    // there. A bare `cd`, `cd -` or a variable is not a resolvable target, so it
    // leaves the tracked directory where it was (same rule as gitTargetDir).
    if (prog === 'cd' || prog === 'pushd') {
      const dest = words[i + 1];
      if (dest && dir && !dest.startsWith('-') && !dest.startsWith('$')) dir = resolve(dir, dest);
      continue;
    }
    const normalized = prog === 'git'
      ? ['git', ...stripGitGlobalOptions(words.slice(i + 1))]
      : words.slice(i);
    const head = normalized.join(' ').toLowerCase();
    for (const p of IRREVERSIBLE_PATTERNS) {
      const needle = String(p).toLowerCase();
      if (!(head === needle || head.startsWith(`${needle} `))) continue;
      // A help request or a dry run PRINTS the action; it does not perform it
      // (P series: `git push --dry-run`, `git commit --help`, `npm publish
      // --dry-run` were all gated on 0.1.57 — punishing the read-only way to
      // check the action the gate exists for).
      if (isReadOnlyInvocation(normalized.slice(needle.split(' ').length), needle)) continue;
      if (acceptable(p)) return p;
    }
    // The table holds the common spelling; the recursive-delete FAMILY is
    // wider and must not depend on how the flags were arranged (N series).
    if (recursiveDeleteAt(prog, words, i) && acceptable('recursive delete')) return 'recursive delete';
    // Same doctrine for the flag-sensitive git families (ticket 02): the
    // literal catches the common spelling, this catches every other order.
    if (prog === 'git') {
      const destructive = gitDestructiveAt(normalized);
      if (destructive && acceptable(destructive)) return destructive;
    }
    // Installer entrypoints that write shared user-level state, and
    // copy/move/rsync destinations inside a shared root (spec §4).
    if (tnaInstallerAt(prog, words, i) && acceptable('tna installer')) return 'tna installer';
    if (copyMoveSharedDestAt(prog, words, i, dir) && acceptable('shared-root write')) return 'shared-root write';
    if (shellWriteTargetAt(prog, words, i, segment, dir) && acceptable('shared-root write')) return 'shared-root write';
    if (INTERPRETERS.has(prog)) {
      const payload = /['"]([\s\S]*)['"]/.exec(segment);
      if (payload) {
        const nested = matchAtExecution(payload[1], depth + 1, dir, only);
        if (nested) return nested;
      }
    }
    // R3: the interpreter was asked to run a script, and the script carries a
    // destructive primitive with a literal target outside the project/tmp.
    if (indirectExecAt(prog, words, i, dir) && acceptable('indirect exec')) return 'indirect exec';
  }
  return null;
}
