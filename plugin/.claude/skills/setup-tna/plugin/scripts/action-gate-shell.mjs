/**
 * action-gate-shell.mjs — the shell command parsing + target-resolution lane.
 *
 * Extracted from action-gate.mjs in the lane-splitting refactor (whale
 * paydown, same F29 pattern as gate-hook.mjs -> gate-floor/gate-prompt/
 * gate-fastpath/gate-veto): execution-position segmentation, quote-aware
 * shell words, heredoc stripping, git global-option normalization, and the
 * pure gitTargetDir resolution seam. No verdict composition lives here; the
 * command matcher consumes these primitives from action-gate-match.mjs.
 * Every logic line below is verbatim from the pre-split action-gate.mjs;
 * `export` markers are the only mechanical addition where sibling lanes
 * consume a private helper.
 */
import { basename, dirname, resolve } from 'node:path';
import { IRREVERSIBLE_PATTERNS } from './action-gate-taxonomy.mjs';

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
export const EXEC_WRAPPERS = new Set(['sudo', 'env', 'command', 'nohup', 'time', 'exec', 'doas', 'builtin']);
export const INTERPRETERS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'pwsh', 'powershell', 'cmd', 'eval']);

/** Heredoc bodies are data. Drop everything between `<<EOF` and its terminator. */
export function stripHeredocBodies(command) {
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
export function splitSegments(command) {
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
export function stripGitGlobalOptions(words) {
  let i = 0;
  while (i < words.length) {
    const opt = gitGlobalOption(words[i], words[i + 1]);
    if (!opt) break;
    i += opt.consumed;
  }
  return words.slice(i);
}

/** Words of one segment, with quotes consumed — `-C "a b"` is one value. */
export function splitWords(segment) {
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
