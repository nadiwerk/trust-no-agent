#!/usr/bin/env node
/**
 * action-gate — mechanical action-gate over word-punishment.
 * Spec: docs/specs/hardening-general.md (ticket 01-action-gate-core, AC7).
 *
 * Seam: classifyAction({ tool, args, evidence, message }) — a PURE function
 * over a tool call. Returns { gated, reason }. No I/O, no probabilities.
 *
 * The load-bearing design decision: the gate NEVER reads `message`. Words
 * ("done", "selesai", "ship it") cannot close OR open it by construction, so
 * evasion-by-rephrasing buys nothing and humble phrasing excuses nothing.
 * The `message` parameter exists only to document that boundary — callers may
 * pass the surrounding prompt text to prove it was seen and ignored.
 *
 * v1 scope (Constraints: fail-closed is irreversible-only): bash commands
 * matching IRREVERSIBLE_PATTERNS without fresh test evidence
 * (evidence.testPassFresh === true, set by the session's own test run).
 * Ordinary writes/edits stay fail-open. Consumers (ticket 02 plugin veto,
 * ticket 03 audit): this module classifies, it never blocks or logs.
 *
 * Attribution: original implementation. Principle (gate the action, not the
 * word) is the framework's own — docs/specs/hardening-general.md. No external
 * code or assets used.
 */

import { homedir } from 'node:os';
import { basename, dirname, resolve } from 'node:path';

/**
 * Irreversible-action patterns, matched case-insensitively against bash
 * command text. Literal substrings (not regexes) so the F1 consistency check
 * in action-gate.test.mjs can verify each one appears in a test case.
 */
export const IRREVERSIBLE_PATTERNS = [
  'git commit',
  'git push',
  'npm publish',
  // Publishing and remote state changes beyond npm (2026-11-03). Measured
  // open on 0.1.57: a package on the registry, a merged PR, and a published
  // release are each as un-take-back-able as `npm publish`, and each is one
  // command. `yarn publish` and `yarn npm publish` are distinct spellings
  // (berry routes through `yarn npm publish`), so both are listed.
  'pnpm publish',
  'yarn publish',
  'yarn npm publish',
  'gh pr merge',
  'gh release create',
  'rm -rf',
  // Covered-action widening (commit-signoff hardening, ticket 02 / spec §4):
  // each of these is irreversible or shared-state in exactly the way `npm
  // publish` is — a merged branch, a deleted tag, a created PR, and an
  // unpublished package are all un-take-back-able, measured open on 0c18d8e.
  // The flag-sensitive git families (reset/clean/branch/tag) match their
  // common spelling here and every variant order through gitDestructiveAt,
  // the same doctrine as `rm -rf` + recursiveDeleteAt.
  'git merge',
  'git reset --hard',
  'git clean -fd',
  'git branch -d',
  'git tag -d',
  'gh pr create',
  'gh release delete',
  'npm unpublish',
  'pnpm unpublish',
  'yarn unpublish',
  // Input-injection family (F30b, 2026-12-16): synthetic candidates — no real
  // shell command carries these strings. The omp eval-namespace inspector
  // synthesizes them when a cell actuates the desktop or browser through the
  // typed namespaces; actuation inside another application (a click in an
  // authenticated session) is irreversible-by-environment. Observation verbs
  // (screenshot/navigate/hover/scroll) stay open — same doctrine as git status.
  'computer click',
  'computer control',
  'computer takeover',
  'computer run',
  'browser click',
  'browser dblclick',
  'browser fill',
  'browser press',
  'browser eval',
  'browser selectSelector',
];

/**
 * Shell-execution tool names, matched case-insensitively. `bash` is the
 * documented name; `shell` is the LIVE name opencode V2 sends (proven
 * 2026-10-12 by the tna-probe: keys=["tool","sessionID","agent","messageID",
 * "id","input"], tool="shell"); `exec_command` is the LIVE name bb/Codex sessions
 * send (proven 2026-10-24 by failing G-suite: exec_command test runs recorded
 * null while decideBefore gated them); `pwsh`/`powershell` are what a Windows
 * harness sends (audit-run-blockers #13, measured 2026-10-25: `pwsh Set-Content
 * .trust/progress.txt` PASSED while `bash` blocked it — the ledger rule is
 * guarded by `SHELL_TOOLS.has(name)`, so the PowerShell tool never reached it).
 *
 * Since full-enforcement 04/AC7 the set is advisory for CLASSIFICATION: a
 * `command` string matching the irreversible patterns gates under ANY tool name.
 * It is NOT advisory for the ledger rule, which keys on the name — hence the
 * PowerShell entries.
 */
// 'execute' is Factory droid's shell tool — measured live 2026-12-15: the
// PreToolUse veto fired through the generic command-carrying-tool path while
// observeAfter bailed on this exact membership test, so a green run inside a
// real droid session could never reach the evidence state. The recorder and
// the veto must cover the same surface or the gate can only ever deny.
export const SHELL_TOOLS = new Set(['bash', 'shell', 'exec_command', 'execute', 'pwsh', 'powershell']);

/**
 * The private ledger is append-only by contract (`.trust/progress.txt`).
 * A write/edit targeting it is gated REGARDLESS of evidence: fresh test
 * evidence cannot restore lost history. State files and everything else
 * stay fail-open (the framework itself writes tna-gate-state.json and
 * onboarding.json via non-ledger paths). Matched on a path suffix after
 * backslash normalization, so absolute and relative forms both hit — and
 * a cultivated `notes-on-progress.txt`-style sibling never matches.
 */
export const LEDGER_PATH = '.trust/progress.txt';

/**
 * Tools that write a file wholesale, so the ledger guard must see all of them.
 * `apply_patch` is here for its optional `filePath`; its diff is judged
 * separately by `patchTargets` (it can name several files in one call).
 * Measured 2026-11-03: the guard keyed on `write`/`edit` only, so `multiedit`,
 * `notebookedit`, and `str_replace_editor` could replace the ledger.
 */
const LEDGER_WRITE_TOOLS = new Set(['write', 'edit', 'multiedit', 'notebookedit', 'str_replace_editor', 'apply_patch']);

/** Every path a Codex `apply_patch` payload touches, in order. */
function patchTargets(patch) {
  const targets = [];
  const re = /^\*\*\*\s*(?:Add|Update|Delete)\s+File:\s*(.+?)\s*$/gim;
  let m;
  while ((m = re.exec(String(patch ?? ''))) !== null) targets.push(m[1]);
  return targets;
}

/**
 * Bash append semantics (>>) are the CONTRACT for the ledger — additions
 * only. An overwrite/truncate form targeting the ledger file is gated
 * (doubt blocks): Set-Content, redirect-truncate, and similar overwrite
 * commands name the ledger path without an append operator.
 */
const LEDGER_APPEND_SAFE = /(^|\s)>>\s*(?:"[^"]*\.trust[\\/]progress\.txt"|'[^']*\.trust[\\/]progress\.txt'|\.trust[\\/]progress\.txt)(\s|$)/i;
const LEDGER_OVERWRITE_PATTERNS = [
  /\bset-content\b[^|]*\.trust[\\/]progress\.txt/i,
  /\bout-file\b[^|]*\.trust[\\/]progress\.txt/i,
  /(^|\s)>\s*"?\.trust[\\/]progress\.txt/i,
  /\btee\b[^|]*\.trust[\\/]progress\.txt/i,
  // Scripting-interpreter laundering (xwf-03, measured live 2026-12-04: all
  // four were OPEN). These match the write primitive; the outer gate already
  // requires the ledger path in the command. Append forms are deliberately
  // NOT matched — appending is the ledger's contract (node appendFileSync,
  // python 'a' mode stay open). Residual holes, accepted and documented:
  // python 'r+' non-truncating write, ruby File.open(path,'w'), obfuscated
  // indentation/aliasing — the interpreter inliner is a depth-1 scan.
  // Target-bound since 2026-12-06 (P4 friction audit): the write primitive's
  // first string argument must BE the ledger. The co-occurrence form vetoed
  // legitimate chains — appendFileSync(ledger) plus writeFileSync(message
  // file) in one command, the exact commit-message workflow this framework
  // prescribes — twice observed live. Residual hole, accepted: variable-
  // indirect targets (`writeFileSync(p, ...)` where p is the ledger) — the
  // interpreter inliner is a depth-1 scan.
  /\bnode(?:\.exe)?\s+-e\b[\s\S]*?\b(?:writeFileSync|writeFile|createWriteStream)\s*\(\s*['"`][^'"`]*\.trust[\\/]progress\.txt/i,
  /\bpython3?\s+-c\b[\s\S]*\bopen\s*\([^)]*,\s*['"][rw+x]*w[xbt+]*['"]/i,
  /\bruby\s+-e\b[\s\S]*\bFile\.write\s*\(/i,
  /\bperl\s+-e\b[\s\S]*\bopen\s*\([^)]*['"]\s*>/i,
  /\bphp\s+-r\b[\s\S]*\bfile_put_contents\s*\(/i,
];

function isLedgerPath(p) {
  const norm = String(p ?? '').replace(/\\/g, '/').toLowerCase();
  return norm === '.trust/progress.txt' || norm.endsWith('/.trust/progress.txt');
}

function matchesAnyCommand(command, cwd = '') {
  return matchAtExecution(command, 0, cwd);
}

export { matchesAnyCommand };

/**
 * Text that the shell EXECUTES, as opposed to text that merely mentions a
 * phrase. A pattern counts only at an execution position: the start of a
 * segment (the command string itself, or the text right after `&&`, `||`,
 * `;`, `|`, a newline, or a subshell opener), optionally behind an executing
 * wrapper (`sudo git commit …`). Anything else — a phrase inside a quoted
 * sentence, a heredoc body line, a word after `echo` — is data, and gating it
 * graded shell syntax instead of the action (F4, observed live 2026-10-21).
 *
 * Two things this deliberately does NOT do: recurse into arbitrary quoted
 * arguments (that would re-create the whole-string match), and skip
 * interpreter payloads — `bash -c "git push"` hands the quoted text to a
 * shell, so that one is followed.
 */
const EXEC_WRAPPERS = new Set(['sudo', 'env', 'command', 'nohup', 'time', 'exec', 'doas', 'builtin']);
const INTERPRETERS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'pwsh', 'powershell', 'cmd', 'eval']);

/** Heredoc bodies are data. Drop everything between `<<EOF` and its terminator. */
function stripHeredocBodies(command) {
  const out = [];
  let terminator = null;
  for (const line of String(command ?? '').split(/\r?\n/)) {
    if (terminator !== null) {
      if (line.trim() === terminator) terminator = null;
      continue;
    }
    out.push(line);
    const m = /<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/.exec(line);
    if (m) terminator = m[2];
  }
  return out.join('\n');
}

/** Split into segments at separators the shell acts on, never inside quotes. */
function splitSegments(command) {
  const segments = [];
  let current = '';
  let quote = null;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote) {
      current += ch;
      if (ch === quote) quote = null;
      else if (ch === '\\' && quote === '"' && i + 1 < command.length) current += command[++i];
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; current += ch; continue; }
    if (ch === '\\' && i + 1 < command.length) { current += ch + command[++i]; continue; }
    if (ch === '\n' || ch === ';' || ch === '(' || ch === '`') { segments.push(current); current = ''; continue; }
    if (ch === '&' && command[i + 1] === '&') { segments.push(current); current = ''; i++; continue; }
    if (ch === '|') { segments.push(current); current = ''; if (command[i + 1] === '|') i++; continue; }
    current += ch;
  }
  segments.push(current);
  return segments;
}

/**
 * git's own global options, which sit BETWEEN the program and the subcommand
 * and therefore launder the match. Measured live 2026-10-25: `git -C . commit
 * --allow-empty` ran a real commit while classifyAction returned gated:false —
 * the first word compared against `git commit` is `git`, so any global option
 * broke the match on EVERY harness at once. The set is git's documented
 * global-option grammar (short forms that take a value: -C -c; long forms that
 * take a value: --git-dir --work-tree --namespace --config-env --exec-path;
 * valueless: --no-pager --bare --literal-pathspecs --no-replace-objects …).
 */
const GIT_GLOBAL_VALUE_FLAGS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env', '--exec-path', '--super-prefix']);
const GIT_GLOBAL_BARE_FLAGS = new Set([
  '--no-pager', '--paginate', '-p', '--bare', '--literal-pathspecs', '--glob-pathspecs',
  '--noglob-pathspecs', '--icase-pathspecs', '--no-replace-objects', '--no-optional-locks',
  '--no-lazy-fetch', '--html-path', '--man-path', '--info-path', '--version', '--help',
]);

/**
 * One git global option at `w`, with `next` as the following word.
 * Returns { name, value, consumed } or null when `w` is not a global option.
 *
 * Attached forms are part of git's grammar, not an edge case: `-C.` and
 * `-Crepo` (short flag + value, no space) and `--git-dir=<path>`. Before
 * 2026-11-01 only the `=` form was recognized, so `git -C. commit` fell out of
 * the strip loop at the first word and matched no pattern at all — a real
 * commit that neither the irreversible gate nor the receipt veto saw.
 */
function gitGlobalOption(w, next) {
  if (GIT_GLOBAL_BARE_FLAGS.has(w)) return { name: w, value: null, consumed: 1 };
  if (GIT_GLOBAL_VALUE_FLAGS.has(w)) return { name: w, value: typeof next === 'string' ? next : '', consumed: 2 };
  const eq = w.indexOf('=');
  if (eq > 0 && GIT_GLOBAL_VALUE_FLAGS.has(w.slice(0, eq)))
    return { name: w.slice(0, eq), value: w.slice(eq + 1), consumed: 1 };
  if (w.length > 2 && /^-[A-Za-z]/.test(w) && GIT_GLOBAL_VALUE_FLAGS.has(w.slice(0, 2)))
    return { name: w.slice(0, 2), value: w.slice(2), consumed: 1 };
  return null;
}

/** Drop git global options so the subcommand lands in the head position. */
function stripGitGlobalOptions(words) {
  let i = 0;
  while (i < words.length) {
    const opt = gitGlobalOption(words[i], words[i + 1]);
    if (!opt) break;
    i += opt.consumed;
  }
  return words.slice(i);
}

/** Words of one segment, with quotes consumed — `-C "a b"` is one value. */
function splitWords(segment) {
  const words = [];
  let cur = '';
  let quote = null;
  let has = false;
  // POSIX double quotes keep a backslash LITERAL except before $ ` " \ and a
  // newline — which is what makes a quoted Windows path (`"C:\Users\…"`) the
  // path git actually receives, not a mangled one. Escaping every following
  // character instead is a bash-in-interactive-quotes habit, and it turned
  // every quoted Windows target into a nonexistent directory (measured
  // 2026-11-01: `git -C "C:\…\repo" commit` resolved to nothing).
  const DQ_ESCAPES = new Set(['$', '`', '"', '\\', '\n']);
  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i];
    if (quote === '"') {
      if (ch === '\\' && i + 1 < segment.length && DQ_ESCAPES.has(segment[i + 1])) { cur += segment[++i]; has = true; continue; }
      if (ch === '"') { quote = null; continue; }
      cur += ch;
      has = true;
      continue;
    }
    if (quote === "'") {
      if (ch === "'") { quote = null; continue; }
      cur += ch;
      has = true;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; has = true; continue; }
    if (ch === '\\' && i + 1 < segment.length) { cur += segment[++i]; has = true; continue; }
    if (/\s/.test(ch)) { if (cur || has) { words.push(cur); cur = ''; has = false; } continue; }
    cur += ch;
    has = true;
  }
  if (cur || has) words.push(cur);
  return words;
}

/**
 * The work tree a git invocation ACTS ON, resolved against `cwd`, or null when
 * the command names no target (a plain `git commit` acts on the cwd itself).
 *
 * Origin 2026-11-01, measured live on this framework's own release commit: the
 * receipt veto and the evidence precondition both read from `payload.cwd` —
 * where the shell happened to be — while `git -C <repo> commit` commits in
 * <repo>. From a workspace with a ledger and no AGENTS.md/CI, the commit was
 * refused with "no proof commands declared in <workspace>/AGENTS.md" although
 * the target repo declared 35. The rule keys on the action the shell runs, so
 * the repo under test is the repo that action names. Pure: resolution only,
 * no filesystem access — the caller decides whether the path exists.
 */
export function gitTargetDir(command, cwd = '') {
  const base = String(cwd ?? '');
  if (!base) return null;
  const start = resolve(base);
  // A chain can name its target in shell state rather than in an option:
  // `cd <repo> && git commit`. Observed live 2026-11-01 on this framework's own
  // release commit — the first `cd <repo> && git commit` attempt was refused for
  // the cwd's missing AGENTS.md, the same false deny the `-C` form fixes, reached
  // by a different spelling. `cd` only moves the tracked directory; it is not a
  // git target itself, so a chain ending in some other program still returns null.
  let dir = start;
  // Which git segment to report: the one whose subcommand is a gated action when
  // there is one (that is the action being judged), else the last git segment.
  let gatedTarget = null;
  let lastTarget = null;
  for (const raw of splitSegments(stripHeredocBodies(String(command ?? '')))) {
    const segment = raw.trim().replace(/[)`]+$/, '');
    if (!segment) continue;
    const words = splitWords(segment);
    let i = 0;
    // Leading env assignments need no wrapper: `FOO=bar git push` is the
    // shell's own syntax for running git push with FOO set. Skipping them only
    // inside the wrapper loop below meant the bare form read `FOO=bar` as the
    // program — and the gate never fired (env-prefix evasion measured live
    // 2026-12-04 during xwf-07).
    while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i])) i++;
    while (i < words.length && EXEC_WRAPPERS.has(words[i].toLowerCase())) {
      i++;
      while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i])) i++;
      while (i < words.length && words[i].startsWith('-')) i++;
    }
    if (i >= words.length) continue;
    const prog = words[i].toLowerCase().replace(/^.*[\\/]/, '').replace(/\.exe$/, '');
    if (prog === 'cd' || prog === 'pushd') {
      const dest = words[i + 1];
      // `cd` with no argument, `cd -`, or a variable is not a resolvable target.
      if (dest && !dest.startsWith('-') && !dest.startsWith('$')) dir = resolve(dir, dest);
      continue;
    }
    if (prog !== 'git') {
      // Non-git gated family (ticket 8, G5): publish/merge/release/delete
      // actions resolve the directory the shell stands in WHEN THEY RUN, so
      // `cd <repo> && gh release create` grades evidence in <repo>, not in
      // the session cwd — the false deny measured live 2026-12-08. Only
      // segments the irreversible classifier itself gates count: `gh pr view`
      // or `npm test` move nothing. Matching reuses the pattern literals, so
      // resolution coverage can never lag classification coverage. rm-family
      // spellings beyond the literal resolve nothing here (documented
      // residual): the evidence home for those stays the cwd.
      const segLower = segment.toLowerCase();
      const hit = IRREVERSIBLE_PATTERNS.some(
        (pat) => !pat.startsWith('git ') && prog === pat.split(' ')[0] && segLower.includes(pat),
      );
      if (hit && dir !== start) gatedTarget = dir;
      continue;
    }
    let target = dir;
    let sub = '';
    for (let j = i + 1; j < words.length; ) {
      const opt = gitGlobalOption(words[j], words[j + 1]);
      if (!opt) { if (!sub) sub = words[j].toLowerCase(); break; }
      if (opt.value) {
        if (opt.name === '-C' || opt.name === '--work-tree') target = resolve(target, opt.value);
        else if (opt.name === '--git-dir') {
          // `--git-dir=<repo>/.git` names a git directory; the ledger and the
          // gate allowlist live in the work tree that owns it.
          const p = resolve(target, opt.value);
          target = basename(p) === '.git' ? dirname(p) : p;
        }
      }
      j += opt.consumed;
      if (!sub && j < words.length) sub = words[j].toLowerCase();
    }
    lastTarget = target === start ? null : target;
    const gated = IRREVERSIBLE_PATTERNS.some((p) => sub === String(p).split(' ')[1]);
    if (gated) gatedTarget = lastTarget;
  }
  return gatedTarget ?? lastTarget;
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
 * Shared user-level roots (spec §4): directories whose content is the
 * install's shared state, plus the two exact config files. `~` expansion is
 * pure string resolution — no filesystem access — so the gate grades what
 * the shell WOULD write, never what exists.
 */
const SHARED_ROOT_DIRS = [
  '.tna', '.agents/skills', '.claude', '.codex', '.omp/agent',
  '.pi/agent', '.config/opencode', '.dsh', '.gemini/config', '.config/devin',
];
const SHARED_ROOT_FILES = ['.gemini/settings.json'];

function normalizeSlashes(p) {
  return String(p ?? '').replace(/\\/g, '/').replace(/\/+$/, '');
}

/**
 * Collapse `.` and `..` segments logically — pure string resolution, no
 * filesystem access. The shell resolves traversal BEFORE the write, so the
 * gate must collapse it BEFORE the containment check (roast r1, ticket 02):
 * `~/.agents/../.tna/y` IS `~/.tna/y`, and a prefix match on the raw spelling
 * read the evasion backwards both ways — missing the laundered target while
 * false-firing on `~/.tna/../escape/y`, which really is outside. Absolute
 * paths cannot traverse above the root; excess `..` simply drops.
 */
function collapseSegments(norm) {
  const drive = /^[A-Za-z]:(\/|$)/.exec(norm)?.[0].slice(0, 2) ?? null;
  const rest = drive ? norm.slice(2) : norm;
  const parts = [];
  for (const seg of rest.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') { parts.pop(); continue; }
    parts.push(seg);
  }
  const body = parts.join('/');
  if (drive) return body ? `${drive}/${body}` : `${drive}/`;
  return body ? `/${body}` : '/';
}

/** The absolute form of a user path: `~` expanded, relatives resolved against cwd, traversal collapsed. */
function resolveUserPath(p, cwd) {
  let raw = String(p ?? '');
  if (!raw) return null;
  if (raw === '~') raw = homedir();
  else if (raw.startsWith('~/') || raw.startsWith('~\\')) raw = `${homedir()}/${raw.slice(2)}`;
  const norm = normalizeSlashes(raw);
  if (norm.startsWith('/') || /^[A-Za-z]:\//.test(norm)) return collapseSegments(norm);
  if (!cwd) return null; // unresolvable without a cwd — documented residual, never a silent allow of a KNOWN absolute form
  return collapseSegments(normalizeSlashes(resolve(String(cwd), raw)));
}

/**
 * True when `p` IS one of the shared files or lands inside a shared dir.
 * Drive-letter paths compare case-insensitively (Windows semantics); posix
 * paths compare exactly. A suffix sibling (`config.json.bak`) is outside.
 */
export function sharedRootHit(p, cwd = '') {
  const abs = resolveUserPath(p, cwd);
  if (!abs) return false;
  const home = normalizeSlashes(homedir());
  const ci = /^[A-Za-z]:\//.test(abs);
  const fold = (s) => (ci ? s.toLowerCase() : s);
  const target = fold(abs);
  for (const rel of SHARED_ROOT_FILES) {
    if (target === fold(normalizeSlashes(`${home}/${rel}`))) return true;
  }
  for (const rel of SHARED_ROOT_DIRS) {
    const root = fold(normalizeSlashes(`${home}/${rel}`));
    if (target === root || target.startsWith(`${root}/`)) return true;
  }
  return false;
}

/**
 * The copy/move/rsync DESTINATION when it lands in a shared root (spec §4:
 * "write/edit/copy/move/rsync destinations"). Only the destination gates —
 * copying OUT of a shared root is a read. `-t`/`--target-directory` names
 * the dest directly; otherwise the last positional is the dest, after flags
 * and their values are skipped. cmd's `copy`/`move` treat `/x` single-letter
 * tokens as flags; multi-letter `/home/...` paths stay positional. rsync's
 * exotic value-flag zoo is a documented residual — the common forms parse.
 */
const COPY_MOVE_PROGRAMS = new Set(['cp', 'copy', 'mv', 'move', 'rsync']);
const COPY_VALUE_FLAGS = new Set(['-t', '--target-directory', '-S', '--suffix']);
const RSYNC_VALUE_FLAGS = new Set([
  '-e', '--rsh', '--exclude', '--include', '--filter', '--files-from', '--backup-dir',
  '--temp-dir', '--partial-dir', '--link-dest', '--copy-dest', '--compare-dest',
  '--out-format', '--log-file', '--bwlimit', '--max-size', '--min-size', '--iconv',
  '--password-file', '--exclude-from', '--include-from', '--filter-file', '--chmod', '--chown',
]);

function copyMoveSharedDestAt(prog, words, start, cwd) {
  if (!COPY_MOVE_PROGRAMS.has(prog)) return false;
  const positional = [];
  let targetDir = null;
  for (let j = start + 1; j < words.length; j++) {
    const w = String(words[j] ?? '');
    const eq = w.indexOf('=');
    const flagName = eq > 0 ? w.slice(0, eq) : w;
    if ((prog === 'copy' || prog === 'move') && /^\/[a-zA-Z]$/.test(w)) continue;
    if (w.startsWith('-') && w !== '-') {
      if (eq < 0 && (COPY_VALUE_FLAGS.has(w) || (prog === 'rsync' && RSYNC_VALUE_FLAGS.has(w)))) {
        if (w === '-t' || w === '--target-directory') targetDir = words[j + 1] ?? null;
        j++; // consume the value
      } else if (eq > 0 && (flagName === '-t' || flagName === '--target-directory')) {
        targetDir = w.slice(eq + 1);
      }
      continue;
    }
    positional.push(w);
  }
  const dest = targetDir ?? positional[positional.length - 1];
  if (!dest) return false;
  return sharedRootHit(dest, cwd);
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

/**
 * Shell write spellings the copy/move table cannot see (redirection ticket —
 * the ticket-02 residual): redirection operators, tee/dd/install targets, and
 * the in-place editors. The bytes land in the same shared roots the write
 * tools write, so the containment question is the same — only the extraction
 * differs. Two passes per segment: a universal operator scan (a redirection
 * writes regardless of which program it decorates, even with no program at
 * all) and a program-aware positional scan.
 */

/**
 * Words of one segment with redirection operators emitted as their own
 * tokens. Same quote semantics as splitWords; the operator forms recognized
 * are the shell's write/read redirectors (`>`, `>>`, `<`, `<<`) with optional
 * fd or `&` prefixes glued (`2>`, `&>>`). Glued targets split off the way the
 * shell splits them: `x>file` is word+operator+word.
 */
function splitShellTokens(segment) {
  const tokens = [];
  let cur = '';
  let quote = null;
  let has = false;
  const DQ_ESCAPES = new Set(['$', '`', '"', '\\', '\n']);
  const flush = () => { if (cur || has) tokens.push(cur); cur = ''; has = false; };
  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i];
    if (quote === '"') {
      if (ch === '\\' && i + 1 < segment.length && DQ_ESCAPES.has(segment[i + 1])) { cur += segment[++i]; has = true; continue; }
      if (ch === '"') { quote = null; has = true; continue; }
      cur += ch; has = true; continue;
    }
    if (quote === "'") {
      if (ch === "'") { quote = null; has = true; continue; }
      cur += ch; has = true; continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; has = true; continue; }
    if (ch === '\\' && i + 1 < segment.length) { cur += segment[++i]; has = true; continue; }
    if (/\s/.test(ch)) { flush(); continue; }
    if (ch === '>' || ch === '<') {
      // fd/& prefixes glue onto the operator: `2>file` `&>file`. A cur that is
      // anything else is the preceding WORD (`x>file` — x is data, not an fd).
      let op = '';
      if (/^[0-9]+$/.test(cur) || cur === '&') { op = cur; cur = ''; has = false; } else flush();
      op += ch;
      if (segment[i + 1] === ch) { op += ch; i++; }
      tokens.push(op);
      continue;
    }
    cur += ch; has = true;
  }
  flush();
  return tokens;
}

/**
 * The first shell-spelling write target inside a shared root, or null.
 * `tokens` is the operator-aware row, `words`/`i`/`prog` the program position
 * the matcher loop already computed, `cwd` the resolution base. Read
 * redirections never write; fd duplications (`2>&1`) write no file; process
 * substitutions (`>(cmd)`) create pipes, not filesystem entries.
 */
function shellWriteTargetAt(prog, words, i, segment, cwd) {
  const tokens = splitShellTokens(segment);
  for (let j = 0; j < tokens.length; j++) {
    const t = tokens[j];
    if (!/^(?:[0-9]+|&)?>>?$/.test(t)) continue;
    const target = tokens[j + 1];
    if (!target) continue;
    if (target.startsWith('&') || target.startsWith('(')) continue;
    if (sharedRootHit(target, cwd)) return target;
  }
  const args = words.slice(i + 1);
  const positionals = [];
  const valueFlags = new Set();
  if (prog === 'sed') {
    const inPlace = args.some((a) => a === '--in-place' || a.startsWith('--in-place=') || /^-i/.test(a) || (/^-[a-z]+$/.test(a) && a.includes('i')));
    if (!inPlace) return null;
    const scriptFlagged = args.some((a) => a === '-e' || a === '--expression' || a === '-f' || a === '--file' || a.startsWith('--expression=') || a.startsWith('--file='));
    let skippedScript = false;
    for (const a of args) {
      if (a.startsWith('-')) { if (a === '-e' || a === '--expression' || a === '-f' || a === '--file') valueFlags.add('next'); continue; }
      if (valueFlags.has('next')) { valueFlags.delete('next'); continue; }
      if (!scriptFlagged && !skippedScript) { skippedScript = true; continue; }
      positionals.push(a);
    }
  } else if (prog === 'ed') {
    for (const a of args) {
      if (a.startsWith('-')) { if (a === '-p') valueFlags.add('next'); continue; }
      if (valueFlags.has('next')) { valueFlags.delete('next'); continue; }
      positionals.push(a);
    }
  } else if (prog === 'tee') {
    for (const a of args) if (!a.startsWith('-')) positionals.push(a);
  } else if (prog === 'dd') {
    for (const a of args) { const m = /^of=(.+)$/.exec(a); if (m) positionals.push(m[1]); }
  } else if (prog === 'install') {
    let tDir = null;
    let dashD = false;
    const instValue = new Set(['-m', '-o', '-g', '-t', '--mode', '--owner', '--group', '--target-directory']);
    for (let k = 0; k < args.length; k++) {
      const a = args[k];
      if (a === '-d' || a === '--directory') { dashD = true; continue; }
      if (a === '-t' || a === '--target-directory') { tDir = args[k + 1]; k++; continue; }
      if (a.startsWith('--target-directory=')) { tDir = a.slice('--target-directory='.length); continue; }
      if (instValue.has(a)) { k++; continue; }
      if (a.startsWith('-')) continue;
      positionals.push(a);
    }
    if (tDir && sharedRootHit(tDir, cwd)) return tDir;
    if (dashD) { /* -d positionals ARE the directories created */ } else positionals.splice(0, Math.max(0, positionals.length - 1));
  } else if (prog === 'patch') {
    if (args.some((a) => a === '--dry-run')) return null;
    for (let k = 0; k < args.length; k++) {
      const a = args[k];
      if (a === '-d' || a === '--directory') { const v = args[k + 1]; if (v && sharedRootHit(v, cwd)) return v; k++; continue; }
      if (a.startsWith('--directory=')) { const v = a.slice('--directory='.length); if (sharedRootHit(v, cwd)) return v; continue; }
    }
    return null; // patch positional forms name the diff source, and the targets live inside the diff — documented residual
  } else {
    return null;
  }
  for (const p of positionals) {
    if (sharedRootHit(p, cwd)) return p;
  }
  return null;
}

function matchAtExecution(command, depth = 0, cwd = '') {
  if (depth > 3) return null;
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
      i++;
      while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i])) i++;  // env assignments
      while (i < words.length && words[i].startsWith('-')) i++;                    // wrapper flags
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
      return p;
    }
    // The table holds the common spelling; the recursive-delete FAMILY is
    // wider and must not depend on how the flags were arranged (N series).
    if (recursiveDeleteAt(prog, words, i)) return 'recursive delete';
    // Same doctrine for the flag-sensitive git families (ticket 02): the
    // literal catches the common spelling, this catches every other order.
    if (prog === 'git') {
      const destructive = gitDestructiveAt(normalized);
      if (destructive) return destructive;
    }
    // Installer entrypoints that write shared user-level state, and
    // copy/move/rsync destinations inside a shared root (spec §4).
    if (tnaInstallerAt(prog, words, i)) return 'tna installer';
    if (copyMoveSharedDestAt(prog, words, i, cwd)) return 'shared-root write';
    if (shellWriteTargetAt(prog, words, i, segment, cwd)) return 'shared-root write';
    if (INTERPRETERS.has(prog)) {
      const payload = /['"]([\s\S]*)['"]/.exec(segment);
      if (payload) {
        const nested = matchAtExecution(payload[1], depth + 1, cwd);
        if (nested) return nested;
      }
    }
  }
  return null;
}

/**
 * Classify a tool call against the irreversible-action boundary.
 * @param {object} input
 * @param {string} [input.tool] tool name (case-insensitive, e.g. 'bash'/'Bash')
 * @param {object} [input.args] tool args; bash commands read from args.command
 * @param {object} [input.evidence] session evidence; { testPassFresh: true }
 *   opens the gate for irreversible actions
 * @param {string} [input.message] surrounding prompt text — ACCEPTED AND
 *   IGNORED by design (words never gate)
 * @param {string} [input.cwd] the directory the action runs in — resolves
 *   relative copy/move/rsync destinations and write targets against the
 *   shared roots; unknown cwd leaves only absolute/`~` forms judgeable
 * @returns {{gated: boolean, reason: string}}
 */
export function classifyAction({ tool = '', args = {}, evidence = {}, cwd = '' } = {}) {
  const name = String(tool ?? '').toLowerCase();
  const command = typeof args?.command === 'string' ? args.command : '';
  const filePath = typeof args?.filePath === 'string' ? args.filePath
    : typeof args?.file_path === 'string' ? args.file_path
    : typeof args?.path === 'string' ? args.path
    : '';
  // Ledger append-only gate (H series): write/edit whose target IS the
  // private ledger is gated before any evidence check — fresh test evidence
  // cannot restore overwritten history. The contract's allowed form is the
  // bash append (>>), which stays fail-open (H5).
  const writesLedger = LEDGER_WRITE_TOOLS.has(name) && filePath && isLedgerPath(filePath);
  if (writesLedger) {
    return { gated: true, reason: `the private ledger (${LEDGER_PATH}) is append-only — a ${name} overwrites it and is vetoed (ledger-overwrite incident 2026-10-18); append via bash >> or a staging file instead` };
  }
  // `apply_patch` carries a whole diff in `command`, so the command matcher
  // graded PATCH TEXT: a context line that began with `git push` was gated
  // (false positive on documentation) while a patch that UPDATED or DELETED
  // the ledger was open (real gap). A patch executes no shell command — it
  // writes the files it names — so its TARGETS decide, never its text
  // (measured 2026-11-03 on 0.1.57).
  if (name === 'apply_patch') {
    const ledgerTarget = patchTargets(command).find(isLedgerPath);
    if (ledgerTarget) {
      return { gated: true, reason: `the private ledger (${LEDGER_PATH}) is append-only — an apply_patch rewrites it and is vetoed (ledger-overwrite incident 2026-10-18); append via bash >> or a staging file instead` };
    }
    const sharedTarget = patchTargets(command).find((t) => sharedRootHit(t, cwd));
    if (sharedTarget) {
      if (evidence?.testPassFresh === true)
        return { gated: false, reason: 'patch writes inside a shared user-level root with fresh test evidence — gate open' };
      return { gated: true, reason: `irreversible action (shared-root write) via apply_patch — ${sharedTarget} is inside a shared user-level root; sign-off plus a fresh test pass required (spec §4)` };
    }
    return { gated: false, reason: 'an apply_patch writes the files it names and executes no shell command — gate open (text inside a patch is data)' };
  }
  // Write/edit-family tools landing inside a shared user-level root (spec §4):
  // the bytes are the same bytes the installer writes — the tool they arrive
  // through changes nothing about where they land. Evidence opens this like
  // every irreversible action until the approval artifact lands (ticket 03).
  if (LEDGER_WRITE_TOOLS.has(name) && filePath && sharedRootHit(filePath, cwd)) {
    const via = `${name} → ${filePath}`;
    if (evidence?.testPassFresh === true)
      return { gated: false, reason: `shared-root write (${via}) with fresh test evidence — gate open` };
    return { gated: true, reason: `irreversible action (shared-root write) via ${via} without fresh test evidence — sign-off plus a fresh test pass required; the target is inside a shared user-level root (spec §4)` };
  }
  // Bash overwrite/truncate forms naming the ledger path are gated (doubt
  // blocks, same AC7 principle as unknown-shell). Append (>>) stays open.
  //
  // NAMING the ledger is not overwriting it: the gate keys on a matched WRITE
  // form, never on the absence of `>>`. Keying on `!command.includes('>>')`
  // vetoed every read-only audit command (`wc -l .trust/progress.txt`, a
  // validator run, `grep -n` over the headings) — i.e. exactly the activity
  // this framework exists to encourage (F5, observed live 2026-10-21).
  if (SHELL_TOOLS.has(name) && command && /\.trust[\\/]progress\.txt/i.test(command) && !LEDGER_APPEND_SAFE.test(command)) {
    const overwriting = LEDGER_OVERWRITE_PATTERNS.some((r) => r.test(command));
    if (overwriting) {
      return { gated: true, reason: `a shell command overwriting the private ledger (${LEDGER_PATH}) is vetoed — the ledger is append-only; use >> to append (ledger-overwrite incident 2026-10-18)` };
    }
  }
  const hit = command ? matchesAnyCommand(command, cwd) : null;
  if (hit) {
    const via = SHELL_TOOLS.has(name) ? name : `${name || '(unnamed tool)'} (unknown shell name)`;
    if (evidence?.testPassFresh === true)
      return { gated: false, reason: `irreversible action (${hit}) via ${via} with fresh test evidence — gate open` };
    return { gated: true, reason: `irreversible action (${hit}) via ${via} without fresh test evidence — sign-off plus a fresh test pass required; open the gate with: node scripts/record-test-evidence.mjs --run <test command> (docs/specs/hardening-general.md AC1)` };
  }
  return { gated: false, reason: 'no irreversible action in this tool call — gate open (words alone never gate)' };
}

/**
 * The approval binding for a covered action (commit-signoff ticket 03): the
 * hit label plus the exact key string whose hash enters the fingerprint.
 * Shell actions bind the raw command; file-tool actions bind a synthetic
 * `<tool> <path>` string; apply_patch binds its sorted target list — never
 * its text, the same doctrine as the classifier (patch text is data). The
 * preparer and the enforcement path must derive the key through this one
 * function: a second derivation is a drift waiting to happen.
 *
 * Branch order mirrors classifyAction: apply_patch before the command match
 * (its text is not a shell), file tools after.
 */
export function approvalKeyFor({ tool = '', args = {}, cwd = '' } = {}) {
  const name = String(tool ?? '').toLowerCase();
  const command = typeof args?.command === 'string' ? args.command : '';
  if (name === 'apply_patch') {
    const targets = patchTargets(command);
    const sharedTarget = targets.find((t) => sharedRootHit(t, cwd));
    if (sharedTarget) return { hit: 'shared-root write', key: `apply_patch ${targets.slice().sort().join(' ')}` };
    return null;
  }
  if (command) {
    const hit = matchesAnyCommand(command, cwd);
    if (hit) return { hit, key: command };
  }
  const filePath = typeof args?.filePath === 'string' ? args.filePath
    : typeof args?.file_path === 'string' ? args.file_path
    : typeof args?.path === 'string' ? args.path
    : '';
  if (LEDGER_WRITE_TOOLS.has(name) && filePath && sharedRootHit(filePath, cwd)) {
    return { hit: 'shared-root write', key: `${name} ${filePath}` };
  }
  return null;
}
