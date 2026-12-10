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
export const SHELL_TOOLS = new Set(['bash', 'shell', 'exec_command', 'pwsh', 'powershell']);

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

function matchesAnyCommand(command) {
  return matchAtExecution(command);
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

function matchAtExecution(command, depth = 0) {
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
    if (INTERPRETERS.has(prog)) {
      const payload = /['"]([\s\S]*)['"]/.exec(segment);
      if (payload) {
        const nested = matchAtExecution(payload[1], depth + 1);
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
 * @returns {{gated: boolean, reason: string}}
 */
export function classifyAction({ tool = '', args = {}, evidence = {} } = {}) {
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
    return { gated: false, reason: 'an apply_patch writes the files it names and executes no shell command — gate open (text inside a patch is data)' };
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
  const hit = command ? matchesAnyCommand(command) : null;
  if (hit) {
    const via = SHELL_TOOLS.has(name) ? name : `${name || '(unnamed tool)'} (unknown shell name)`;
    if (evidence?.testPassFresh === true)
      return { gated: false, reason: `irreversible action (${hit}) via ${via} with fresh test evidence — gate open` };
    return { gated: true, reason: `irreversible action (${hit}) via ${via} without fresh test evidence — sign-off plus a fresh test pass required; open the gate with: node scripts/record-test-evidence.mjs --run <test command> (docs/specs/hardening-general.md AC1)` };
  }
  return { gated: false, reason: 'no irreversible action in this tool call — gate open (words alone never gate)' };
}
