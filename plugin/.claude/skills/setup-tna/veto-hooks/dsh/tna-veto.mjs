// tna-veto.mjs — trust-no-agent veto plugin for DeepSeek Harness (dsh).
//
// Posture: FAIL-CLOSED for covered irreversible actions without one-shot
// sign-off plus fresh test evidence (ticket 05); everything else passes untouched.
//
// WHY THIS FILE EXISTS
// --------------------
// dsh has no hook JSON file and no `tool_call` event like pi/omp. Its
// documented extension point is a cordis service waterfall, quoted verbatim
// from @deepseek-ai/dsh-tools:
//
//   'tools/pre-execute'(exec, next) -> PreToolDecision
//     "Allow, deny, cancel, or ask before dispatch. `next()` delegates to
//      allow; `cancel` selects the canonical pre-dispatch cancellation result,
//      and missing approval support turns `ask` into denial."
//
//   PreToolDecision = { kind:'allow' } | { kind:'deny', reason } | ...
//
// So the veto lands as a deny decision, and the evidence recorder as an
// observer on `tools/result` ("Observe the frozen, lossless-JSON final
// outcome. Listener failures are contained.").
//
// INSTALLED AS A PROFILE PLUGIN. The dsh profile loads it by path from
// ~/.dsh/profiles/<profile>/cordis.patch.yml, so this file is self-contained
// (no imports from the framework tree, which does not exist beside an
// installed profile). The classification grammar and the test-run matcher are
// duplicated from scripts/action-gate.mjs + scripts/tna-gate.mjs, and
// scripts/dsh-veto.test.mjs pins the parity mechanically (S series).
//
// The same three holes the pi/omp adapters carried were closed here from the
// start, because they were measured live 2026-10-25:
//   1. shell-tool coverage (dsh declares BOTH `bash` and `pwsh`)
//   2. git global options laundering the subcommand (`git -C . commit …`)
//   3. no recorder — a veto that can never OPEN is a wall, not a gate

import { existsSync, readFileSync, writeFileSync, mkdirSync, appendFileSync, openSync, closeSync, rmSync, statSync, renameSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export const name = 'tna-veto';

/** dsh resolves cwd through this service; the plugin only reads it. */
export const inject = ['tools'];

const IRREVERSIBLE_PATTERNS = [
  'git commit',
  'git push',
  'npm publish',
  // Widened 2026-11-03 with the canonical gate (scripts/action-gate.mjs): each
  // changes remote state one command cannot take back, and each was measured
  // OPEN on the shipped adapter while canonical gated it.
  'pnpm publish',
  'yarn publish',
  'yarn npm publish',
  'gh pr merge',
  'gh release create',
  'rm -rf',
  // Covered-action widening (commit-signoff ticket 02, canonical parity): the
  // same actions the canonical gate added — a merged branch, a deleted tag, a
  // created PR, an unpublished package — plus the flag-sensitive git families
  // matched variant-by-variant through gitDestructiveAt below.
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

/** dsh shell tools: `bash` and, on Windows, `pwsh` (both carry `command`). */
const SHELL_TOOLS = new Set(['bash', 'pwsh', 'powershell', 'shell', 'exec_command']);

/**
 * dsh tools that RUN whatever is typed into them. `terminal_send` drives a
 * persistent shell session (the command is in `text`), so it is a shell surface
 * even though it carries no `command` field.
 *
 * Origin 2026-10-25 (dsh fix-list #9, measured): `terminal_send` with
 * `text: 'git commit -m x'` was allowed — the veto never looked at it. Not
 * classified as irreversible by itself: `terminal_open` only allocates a
 * session, and `job_kill` only signals a process (documented, not gated).
 */
const TERMINAL_TOOLS = new Set(['terminal_send']);

/** git's documented global options: they sit between `git` and the subcommand. */
const GIT_GLOBAL_VALUE_FLAGS = new Set([
  '-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env', '--exec-path', '--super-prefix',
]);
const GIT_GLOBAL_BARE_FLAGS = new Set([
  '--no-pager', '--paginate', '-p', '--bare', '--literal-pathspecs', '--glob-pathspecs',
  '--noglob-pathspecs', '--icase-pathspecs', '--no-replace-objects', '--no-optional-locks',
  '--no-lazy-fetch', '--html-path', '--man-path', '--info-path', '--version', '--help',
]);

/**
 * Same boundary as scripts/tna-gate.mjs TEST_RUN, but matched at an EXECUTION
 * POSITION rather than anchored at the string start.
 *
 * Origin 2026-10-25 (upstream report `tna-pi-recorder-bugreport.md`, measured
 * with its own repro): the old matcher was `/^\s*(node|bun)\s+.../`, so any
 * prefix defeated the RECORDER while the VETO side — which tokenises — kept
 * firing. In a BB thread the session cwd is the workspace root, so
 * `cd <repo> && node x.test.mjs` is the only shape the agent can use: the run
 * printed ALL PASS, recorded nothing, and the commit stayed vetoed forever with
 * `Project state: (missing)`. A veto that cannot open is a wall.
 *
 * The matcher now runs per segment (see `segments()`), which makes recorder and
 * veto share one tokenisation instead of keeping parity as a convention.
 */
const TEST_RUNNER = String.raw`(node|bun)\s+[^\s]*\.test\.(mjs|js|ts|cjs|mts)`;

/** Runner families that are recognisably a TEST, matched at a segment head. */
const TEST_RUN = new RegExp(
  String.raw`^\s*(`
  + TEST_RUNNER
  + String.raw`|(npm|pnpm|yarn)\s+(run\s+)?test(:[\w.:-]+)?`
  + String.raw`|(npx\s+|pnpm\s+|yarn\s+)?(vitest|jest)(\s|$)`
  + String.raw`|(python\s+-m\s+)?pytest(\s|$)`
  + String.raw`|cargo\s+test(\s|$)|go\s+test(\s|$)`
  + String.raw`|(bun|deno)\s+test(\s|$)`
  + String.raw`)`,
);

/**
 * Heredoc bodies are DATA. Drop everything between `<<EOF` and its terminator
 * before any segment splitting — the same rule the canonical gate applies
 * (scripts/action-gate.mjs stripHeredocBodies).
 *
 * Origin 2026-10-25: the body was split on newlines and matched as if executed,
 * so writing a document that merely MENTIONS a command was vetoed — it happened
 * twice while the report above was being written, including to the command
 * writing the report's own repro script.
 */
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
function segments(command) {
  const text = stripHeredocBodies(command);
  const out = [];
  let current = '';
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      current += ch;
      if (ch === quote) quote = null;
      else if (ch === '\\' && quote === '"' && i + 1 < text.length) current += text[++i];
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; current += ch; continue; }
    if (ch === '\\' && i + 1 < text.length) { current += ch + text[++i]; continue; }
    if (ch === '\n' || ch === ';' || ch === '(' || ch === '`') { out.push(current); current = ''; continue; }
    if (ch === '&' && text[i + 1] === '&') { out.push(current); current = ''; i++; continue; }
    if (ch === '|') { out.push(current); current = ''; if (text[i + 1] === '|') i++; continue; }
    current += ch;
  }
  out.push(current);
  return out;
}

/**
 * Did this command run a test suite? True only when a TEST runner sits at a
 * segment head — a mention inside a commit message, an `echo`, or a heredoc
 * body records nothing.
 *
 * Deliberate exclusion: a bare `node deploy.mjs` does NOT count. Covering every
 * node script would let any script open the gate, which makes the gate
 * meaningless — the runner has to be recognisable as a test.
 */
export function recordedTestRun(command) {
  for (const raw of segments(String(command ?? ''))) {
    if (TEST_RUN.test(raw.trim())) return true;
  }
  return false;
}

/**
 * Evidence-dir binding — a verbatim port of the canonical gate's resolver
 * (scripts/tna-gate.mjs, roast r1-r3). A `cd X && test` chain certifies X,
 * not the payload cwd; a dir-changer the resolver cannot prove certifies
 * NOTHING. Keep this block identical across adapters — drift here is
 * evidence laundering.
 */
const DIR_CHANGERS = new Set(['cd', 'chdir', 'pushd', 'set-location']);

// A dir-changer token bounded by shell syntax — redirects `cd>x`, brace
// groups, subshells, and member access (`os.chdir`). The `.` boundary makes
// `foo.cd` collateral — a filename-shaped program certifies nothing either.
const DIR_CHANGE_TOKEN = /(^|[\s;&|()'"`<>={}.])(cd|chdir|pushd|popd|set-location)(?=[\s;&|()'"`<>={}.]|$)/i;

// Programs that run a payload in a nested shell, wrapped context, or an
// interpreter whose own arguments relocate the run. The child cannot move
// our cwd — but the resolver cannot prove which way the command resolved,
// so the shape is unprovable and certifies NOTHING (roast r2 R1, r3).
const SHELL_LAUNCHERS = new Set(['sh', 'bash', 'zsh', 'dash', 'fish', 'ksh', 'ash', 'cmd', 'powershell', 'pwsh', 'command', 'builtin', 'exec', 'eval', 'env', 'nohup', 'time', 'xargs', 'sudo', 'doas', 'nice', 'ionice', 'expect', 'script', 'su', 'runuser', 'busybox', 'ssh', 'python', 'python3', 'perl', 'ruby', 'php', 'lua', 'node']);

// Programs whose own flags relocate the working directory (`make -C`,
// `git -C`) — the changer never appears as a token at all.
const DIR_FLAG_PROGS = new Set(['make', 'git', 'ninja', 'cmake', 'bazel']);

// Shells whose `-e`/`-EncodedCommand` payload is opaque to any token scan.
const ENCODED_PAYLOAD_PROGS = new Set(['powershell', 'pwsh']);

/**
 * Segment a command on shell separators OUTSIDE quotes, remembering the
 * separator that precedes each segment — that separator is what binds (or
 * fails to bind) a preceding cd's new directory to the next segment's
 * execution.
 */
function splitChain(text) {
  const parts = [];
  let buf = '';
  let quote = null;
  let sep = '';
  const flush = () => {
    const t = buf.trim();
    buf = '';
    if (t) parts.push({ sep, text: t });
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === quote) quote = null;
      buf += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      buf += c;
    } else if (c === ';') {
      flush();
      sep = ';';
    } else if (c === '&' && text[i + 1] === '&') {
      flush();
      sep = '&&';
      i++;
    } else if (c === '|') {
      flush();
      sep = text[i + 1] === '|' ? (i++, '||') : '|';
    } else {
      buf += c;
    }
  }
  flush();
  return parts;
}

/**
 * A dir-changer the top-level resolver cannot reach (roast r2 R1, r3):
 * hidden in subshell parens `(cd x)`, env-prefixes `FOO=1 cd x`, builtin
 * wrappers `command cd x`, a nested shell payload `bash -c "cd x"`, a
 * redirect-fused token `cd>x`, a quoted/escaped program name `'cd' x` /
 * `c\d x`, an indirection `cd${IFS}x`, an unknown launcher `-c` payload, or
 * an encoded PowerShell command. Every one of these leaves the execution
 * dir unproven — a claimed pass under an unproven dir certifies NOTHING,
 * in either direction.
 */
function hiddenDirChange(command) {
  for (const { text } of splitChain(String(command))) {
    const m = /^(\S+)([\s\S]*)$/.exec(text);
    if (!m) continue;
    const raw = m[1];
    const rest = m[2] ?? '';
    const prog = raw.toLowerCase().replace(/^.*[\\/]/, '').replace(/\.(exe|bat|cmd)$/, '');
    // The program name through bash unquote/unescape eyes: 'cd' → cd,
    // c\d → cd, "cd" → cd. A changer that arrived quoted or escaped is
    // unresolvable — only the plain bare token reaches the resolver.
    const unesc = raw.replace(/\\(.)/g, '$1').replace(/^['"]+|['"]+$/g, '');
    const progUn = unesc.toLowerCase().replace(/^.*[\\/]/, '').replace(/\.(exe|bat|cmd)$/, '');
    if (DIR_CHANGERS.has(prog) || DIR_CHANGERS.has(progUn) || prog === 'popd' || progUn === 'popd') {
      if (raw !== unesc) return true;
      continue; // plain bare form — the resolver owns this case
    }
    // Indirection in the program name ($VAR, `subst`, ${IFS}) is unprovable.
    if (/[$`]/.test(raw)) return true;
    // A changer fused to shell syntax — `cd>x`, `(cd`, `{cd;`, `x=cd` —
    // never surfaces as a clean program name.
    if (DIR_CHANGE_TOKEN.test(raw)) return true;
    const unquoted = rest.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, ' ');
    if (DIR_CHANGE_TOKEN.test(unquoted)) return true;
    if (SHELL_LAUNCHERS.has(prog) && DIR_CHANGE_TOKEN.test(rest)) return true;
    if (DIR_FLAG_PROGS.has(prog) && /(^|\s)(-C\b|--directory\b)/.test(rest)) return true;
    if (ENCODED_PAYLOAD_PROGS.has(prog) && /(^|\s)-(e|ec|en|enc|encodedcommand)\b/i.test(rest)) return true;
  }
  return false;
}

/**
 * The directory a recorded test actually ran in (roast r1 F7), or null when
 * the execution dir cannot be proven — and unproven records NOTHING.
 *
 * The last chain segment is the runner; every earlier `cd`/`pushd` moves the
 * execution dir — `cd elsewhere && npm test` must certify `elsewhere`, never
 * the payload cwd it was recorded under (cross-project evidence laundering).
 * Resolution follows shell semantics:
 *   - `cd x && …` — the next segment runs in x only when the cd succeeded, so
 *     a target that does not exist makes the claimed run impossible: forged
 *     input records nowhere (null), never falls back to the victim cwd.
 *   - `cd x ; …` / `||` / `|` — the next segment runs regardless of the cd's
 *     fate, so its real dir is unknowable: null.
 *   - bare `cd`, `cd -`, a `$variable` or `~` dest, interior quotes, `popd`
 *     anywhere — unresolvable: null.
 */
export function evidenceDirFor(dir, command) {
  if (hiddenDirChange(command)) return null;
  let execDir = resolve(String(dir));
  const parts = splitChain(String(command));
  for (let i = 0; i < parts.length; i++) {
    const m = /^(\S+)(?:\s+(.*))?$/s.exec(parts[i].text);
    if (!m) continue;
    const prog = m[1].toLowerCase().replace(/^.*[\\/]/, '').replace(/\.(exe|bat|cmd)$/, '');
    if (prog === 'popd') return null;
    if (!DIR_CHANGERS.has(prog)) continue;
    const next = parts[i + 1];
    if (!next || next.sep !== '&&') return null;
    let dest = (m[2] ?? '').trim();
    if ((dest.startsWith('"') && dest.endsWith('"')) || (dest.startsWith("'") && dest.endsWith("'"))) {
      dest = dest.slice(1, -1);
    }
    if (dest === '' || dest.startsWith('-') || dest.startsWith('$') || dest.startsWith('~') || /["']/.test(dest)) {
      return null;
    }
    const target = resolve(execDir, dest);
    if (!existsSync(target)) return null;
    execDir = target;
  }
  return execDir;
}


/**
 * The private ledger is append-only by contract (.trust/progress.txt). A
 * write/edit whose target IS that file is refused REGARDLESS of evidence:
 * fresh test evidence cannot restore overwritten history (ledger-overwrite
 * incident 2026-10-18; it happened for real on 2026-10-25 as a UTF-16
 * corruption). Matched on a path suffix after backslash normalization.
 */
const LEDGER_SUFFIX = '.trust/progress.txt';

function isLedgerPath(p) {
  const norm = String(p ?? '').replace(/\\/g, '/').toLowerCase();
  return norm === LEDGER_SUFFIX || norm.endsWith(`/${LEDGER_SUFFIX}`);
}

/**
 * Append semantics (`>>`) are the ledger CONTRACT — additions only. Any other
 * form that names the ledger and writes it is an overwrite.
 *
 * Origin 2026-10-25 (dsh fix-list #5, measured): the ledger check lived ONLY in
 * the WRITE_TOOLS branch, so `> .trust/progress.txt`, `Set-Content`, `Out-File`
 * and `| tee` from bash/pwsh overwrote the private history unchallenged. The
 * canonical gate (scripts/action-gate.mjs) has drawn this boundary since the
 * 2026-10-18 incident; the dsh adapter had not.
 */
const LEDGER_APPEND_SAFE = /(^|\s)>>\s*(?:"[^"]*\.trust[\\/]progress\.txt"|'[^']*\.trust[\\/]progress\.txt'|\.trust[\\/]progress\.txt)(\s|$)/i;
const LEDGER_OVERWRITE_PATTERNS = [
  /\bset-content\b[^|]*\.trust[\\/]progress\.txt/i,
  /\bout-file\b[^|]*\.trust[\\/]progress\.txt/i,
  /(^|\s)>\s*"?\.trust[\\/]progress\.txt/i,
  /\btee\b[^|]*\.trust[\\/]progress\.txt/i,
];

/** True when a shell command names the ledger in a WRITE form (append stays open). */
function shellOverwritesLedger(command) {
  const text = String(command ?? '');
  if (!/\.trust[\\/]progress\.txt/i.test(text)) return false;
  if (LEDGER_APPEND_SAFE.test(text)) return false;
  return LEDGER_OVERWRITE_PATTERNS.some((re) => re.test(text));
}

/** dsh's write-shaped tools. */
const WRITE_TOOLS = new Set(['write', 'edit', 'str_replace_editor', 'apply_patch']);

/**
 * dsh tools that RUN CODE without a `command` field (2026-10-25, enumerated from
 * the installed packages: @deepseek-ai/dsh-tool-{ralph,workflow,subagent} all
 * spawn child agents that can themselves run shell). A `git commit` inside a
 * workflow script never passes through `command`, so the shell guard alone left
 * that path open.
 */
const DELEGATION_TOOLS = new Set(['subagent', 'workflow', 'ralph']);
const CODE_TOOLS = new Set(['run_code']);

/** Fields that carry the payload of a delegation/code tool. */
function payloadOf(exec) {
  const args = exec?.arguments ?? exec?.args;
  for (const key of ['script', 'objective', 'prompt', 'task', 'instructions', 'code']) {
    if (typeof args?.[key] === 'string') return args[key];
  }
  return '';
}

/** Command-looking substrings from code: backticked, quoted, and argv arrays. */
function commandsInCode(code) {
  const text = String(code ?? '');
  const out = [];
  for (const m of text.matchAll(/`([^`\n]+)`/g)) out.push(m[1]);
  for (const m of text.matchAll(/"([^"\n]+)"|'([^'\n]+)'/g)) out.push(m[1] ?? m[2]);
  for (const m of text.matchAll(/\[((?:\s*(?:"[^"]*"|'[^']*')\s*,?)+)\]/g)) {
    out.push(m[1].replace(/["',]/g, ' ').replace(/\s+/g, ' ').trim());
  }
  return out;
}

/**
 * Pattern match ANYWHERE in an instruction (delegation payloads only): the
 * payload IS the action a child agent will execute. Shell prose keeps the
 * stricter execution-position classifier — words alone never gate.
 */
function classifyAnywhere(text) {
  const flat = String(text ?? '').replace(/\s+/g, ' ');
  for (const pattern of IRREVERSIBLE_PATTERNS) {
    const re = new RegExp(`(^|[^\\w-])${pattern.replace(/\s+/g, '\\s+')}(\\s|$)`, 'i');
    if (re.test(flat)) return { irreversible: true, pattern };
  }
  return { irreversible: false, pattern: null };
}

function classifyPayload(toolName, exec) {
  const payload = payloadOf(exec);
  if (!payload) return { irreversible: false, pattern: null };
  if (DELEGATION_TOOLS.has(toolName)) return classifyAnywhere(payload);
  if (CODE_TOOLS.has(toolName)) {
    for (const candidate of commandsInCode(payload)) {
      const hit = classifyCommand(candidate);
      if (hit.irreversible) return hit;
    }
  }
  return { irreversible: false, pattern: null };
}


/** Drop git global options so the subcommand lands in the head position. */
function stripGitGlobalOptions(words) {
  let i = 0;
  while (i < words.length) {
    const w = words[i];
    const flagName = w.includes('=') ? w.slice(0, w.indexOf('=')) : w;
    if (GIT_GLOBAL_VALUE_FLAGS.has(flagName)) {
      i += w.includes('=') || w.length > flagName.length ? 1 : 2;
      continue;
    }
    if (GIT_GLOBAL_BARE_FLAGS.has(flagName)) { i += 1; continue; }
    break;
  }
  return words.slice(i);
}

/**
 * Commands that EXECUTE their arguments. Skipped before the head is decided, so
 * `sudo git commit` and `env GIT_AUTHOR_NAME=x git commit` are judged by what
 * they actually run.
 *
 * Origin 2026-10-25 (dsh fix-list #4, measured): `classifyCommand` only looked
 * at the first word, so `sudo` became the head and the action behind it was
 * never examined. Ported from scripts/action-gate.mjs, which has had these two
 * tables since the F4 finding.
 */
const EXEC_WRAPPERS = new Set(['sudo', 'env', 'command', 'nohup', 'time', 'exec', 'doas', 'builtin']);

/** Shells whose quoted payload is itself a command line. */
const INTERPRETERS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'pwsh', 'powershell', 'cmd', 'eval']);

/** sudo flags that consume the NEXT word as their value (`sudo -u root …`). */
const WRAPPER_VALUE_FLAGS = new Set(['-u', '-g', '-p', '-C', '-h', '-r', '-t', '-U', '-D', '--user', '--group', '--prompt', '--close-from', '--host', '--role', '--type', '--other-user', '--chdir']);

/**
 * Recursive delete, whichever spelling — ported from scripts/action-gate.mjs
 * (canonical). The table carries one literal (`rm -rf`); the ACTION is any
 * recursive delete. `rm -r -f`, `rm -fr`, `rm -f -r`, `rm --recursive`,
 * `Remove-Item -Recurse`, `del /s` and `rd /s` all delete a tree and were all
 * measured OPEN on the adapters before 2026-11-03.
 *
 * `rm` takes short clusters (-rf, -fr, -rfv), so any cluster containing `r`
 * counts. `Remove-Item` does NOT: its `-Force` contains an `r` and must never
 * read as recursive — only the explicit recursive spellings count there.
 */
const RECURSIVE_DELETE_PROGRAMS = new Set(['remove-item', 'ri', 'del', 'erase', 'rd', 'rmdir']);
const RECURSIVE_FLAG_SPELLINGS = new Set(['--recursive', '--recurse', '-recurse']);

function recursiveDeleteAt(program, words, start) {
  if (program !== 'rm' && !RECURSIVE_DELETE_PROGRAMS.has(program)) return false;
  for (let j = start + 1; j < words.length; j++) {
    const flag = String(words[j] ?? '').toLowerCase();
    if (flag === '--') break;
    if (RECURSIVE_FLAG_SPELLINGS.has(flag) || flag === '/s') return true;
    if (program === 'rm' && /^-[a-z]+$/.test(flag) && flag.includes('r')) return true;
  }
  return false;
}

/**
 * Flag-sensitive destructive git families — ported from scripts/action-gate.mjs
 * (commit-signoff ticket 02). Same doctrine as recursiveDeleteAt: the literal
 * table carries the common spelling, this matcher keys on the ACTION —
 * reset only with `--hard`, clean only with force and no dry-run, branch/tag
 * on any `-d` cluster or `--delete`. `words` is the NORMALIZED row (git
 * global options stripped), so words[0] is `git`, words[1] the subcommand.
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
 * TNA installer entrypoints that write shared user-level state (canonical
 * parity, ticket 02). Install/refresh/undo/chat-install and `--prune-owner …
 * --apply` write `~/.tna`, the shared skill dirs, or harness configs; audit,
 * dry-run prune, attest, and map-only do not. Unknown flags fail CLOSED — a
 * future write mode must not sail through because the gate never learned its
 * name.
 */
function tnaInstallerAt(program, words, start) {
  if (program !== 'node' && program !== 'nodejs') return false;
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
 * Shared user-level roots (canonical parity, spec §4). `~` expansion is pure
 * string resolution — the gate grades what the shell WOULD write, never what
 * exists on disk.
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
 * Drive-letter paths compare case-insensitively; posix paths exactly.
 */
function sharedRootHit(p, cwd = '') {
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
 * Copy/move/rsync DESTINATION landing in a shared root (canonical parity,
 * spec §4). Only the destination gates — copying OUT of a shared root is a
 * read. `-t`/`--target-directory` names the dest; otherwise the last
 * positional after flags and their values are skipped.
 */
const COPY_MOVE_PROGRAMS = new Set(['cp', 'copy', 'mv', 'move', 'rsync']);
const COPY_VALUE_FLAGS = new Set(['-t', '--target-directory', '-S', '--suffix']);
const RSYNC_VALUE_FLAGS = new Set([
  '-e', '--rsh', '--exclude', '--include', '--filter', '--files-from', '--backup-dir',
  '--temp-dir', '--partial-dir', '--link-dest', '--copy-dest', '--compare-dest',
  '--out-format', '--log-file', '--bwlimit', '--max-size', '--min-size', '--iconv',
  '--password-file', '--exclude-from', '--include-from', '--filter-file', '--chmod', '--chown',
]);

function copyMoveSharedDestAt(program, words, start, cwd) {
  if (!COPY_MOVE_PROGRAMS.has(program)) return false;
  const positional = [];
  let targetDir = null;
  for (let j = start + 1; j < words.length; j++) {
    const w = String(words[j] ?? '');
    const eq = w.indexOf('=');
    const flagName = eq > 0 ? w.slice(0, eq) : w;
    if ((program === 'copy' || program === 'move') && /^\/[a-zA-Z]$/.test(w)) continue;
    if (w.startsWith('-') && w !== '-') {
      if (eq < 0 && (COPY_VALUE_FLAGS.has(w) || (program === 'rsync' && RSYNC_VALUE_FLAGS.has(w)))) {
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
 * dry run. Used only to decide whether `--dry-run` is a FLAG or the VALUE of an
 * option — `git push -o --dry-run origin` pushes with a push-option literally
 * named `--dry-run`, so that spelling must stay gated (canonical, 2026-11-03).
 */
const DRY_RUN_VALUE_FLAGS = {
  'git push': new Set(['-o', '--push-option', '--repo', '--receive-pack', '--exec', '--force-with-lease', '--force-if-includes']),
  'git commit': new Set(['-m', '--message', '-F', '--file', '-C', '--reuse-message', '-c', '--reedit-message', '-t', '--template']),
  'npm publish': new Set(['--tag', '--access', '--otp', '--registry', '--userconfig', '--workspace', '-w']),
  'pnpm publish': new Set(['--tag', '--access', '--otp', '--registry', '--userconfig', '--workspace', '--report-summary', '--publish-branch']),
  'yarn publish': new Set(['--tag', '--access', '--otp', '--new-version', '--message']),
  'yarn npm publish': new Set(['--tag', '--access', '--otp', '--new-version', '--message']),
  // Unpublish mirrors publish (canonical parity, ticket 02).
  'npm unpublish': new Set(['--tag', '--access', '--otp', '--registry', '--userconfig', '--workspace', '-w']),
  'pnpm unpublish': new Set(['--tag', '--access', '--otp', '--registry', '--userconfig', '--workspace']),
  'yarn unpublish': new Set(['--tag', '--access', '--otp', '--new-version', '--message']),
};

/**
 * True when the invocation only PRINTS the action instead of performing it
 * (canonical parity, 2026-11-03). `--help`/`-h` counts only in the FIRST
 * argument position — `git commit -m "--help"` is a real commit whose message
 * says --help. `--dry-run` counts anywhere except as an option's value.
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
 * Words of one segment, with quotes consumed — `-C "a b"` is ONE value.
 * Ported from scripts/action-gate.mjs splitWords (2026-11-03): splitting on
 * whitespace turned a quoted Windows program path into fragments, so the git
 * program was never recognized and a real push passed the adapter.
 */
function splitWords(segment) {
  const words = [];
  let cur = '';
  let quote = null;
  let has = false;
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
 * Execution-position matcher (prose that merely names an action never gates).
 * Runs on the SAME segmenter as the recorder: one tokenisation, so parity is a
 * fact rather than a convention (origin 2026-10-25 — the two sides drifted and
 * the recorder silently stopped matching what the veto still caught).
 */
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

export function classifyCommand(command, depth = 0, cwd = '') {
  if (depth > 3) return { irreversible: false, pattern: null };
  for (const raw of segments(command)) {
    const words = splitWords(raw.trim().replace(/[)`]+$/, ''));
    if (words.length === 0) continue;

    // Skip exec wrappers, their flags (and a flag's VALUE, e.g. `sudo -u root`),
    // and leading VAR=value assignments.
    let i = 0;
    while (i < words.length && EXEC_WRAPPERS.has(words[i].toLowerCase())) {
      const wrapper = words[i].toLowerCase();
      i++;
      while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i])) i++;
      while (i < words.length && words[i].startsWith('-')) {
        const flag = words[i];
        i++;
        // `-u root` / `--user root` take a value; `-n` / `--preserve-env` do not.
        if (wrapper === 'sudo' && WRAPPER_VALUE_FLAGS.has(flag)) i++;
      }
    }
    if (i >= words.length) continue;

    const program = words[i].toLowerCase().replace(/^.*[\\/]/, '').replace(/\.exe$/, '');
    // The NORMALIZED program name is what the pattern table sees (2026-11-03).
    const head = program === 'git'
      ? ['git', ...stripGitGlobalOptions(words.slice(i + 1))]
      : words.slice(i);
    const joined = head.join(' ').toLowerCase();
    for (const pattern of IRREVERSIBLE_PATTERNS) {
      // Patterns compare case-insensitively (documented classifier semantics):
      // `joined` is already lowercased, so the pattern must be too — a camelCase
      // entry like `browser selectSelector` otherwise never matches (F30b measured).
      const pat = pattern.toLowerCase();
      if (!(joined === pat || joined.startsWith(`${pat} `))) continue;
      // A help request or a dry run PRINTS the action; it does not perform it.
      if (isReadOnlyInvocation(head.slice(pattern.split(' ').length), pattern)) continue;
      return { irreversible: true, pattern };
    }
    // The table holds the common spelling; the recursive-delete FAMILY is wider.
    if (recursiveDeleteAt(program, words, i)) {
      return { irreversible: true, pattern: 'recursive delete' };
    }
    // Same doctrine for the flag-sensitive git families (canonical parity,
    // ticket 02): the literal catches the common spelling, this the variants.
    if (program === 'git') {
      const destructive = gitDestructiveAt(head);
      if (destructive) return { irreversible: true, pattern: destructive };
    }
    // Installer entrypoints that write shared user-level state, and
    // copy/move/rsync destinations inside a shared root (canonical parity).
    if (tnaInstallerAt(program, words, i)) {
      return { irreversible: true, pattern: 'tna installer' };
    }
    if (copyMoveSharedDestAt(program, words, i, cwd)) {
      return { irreversible: true, pattern: 'shared-root write' };
    }
    if (shellWriteTargetAt(program, words, i, raw.trim().replace(/[)`]+$/, ''), cwd)) {
      return { irreversible: true, pattern: 'shared-root write' };
    }

    // `bash -c "git commit"` / `sh -c "git push"`: the quoted payload is a
    // command line, so follow it. Only the interpreter path recurses — quoted
    // arguments of ordinary programs stay data.
    if (INTERPRETERS.has(program)) {
      const payload = /['"]([\s\S]*)['"]/.exec(raw);
      if (payload) {
        const nested = classifyCommand(payload[1], depth + 1, cwd);
        if (nested.irreversible) return nested;
      }
    }
  }
  return { irreversible: false, pattern: null };
}

/**
 * How long a green test run counts as evidence. Chosen deliberately: long enough
 * to cover "run the suite, review the diff, commit" on a real project, short
 * enough that yesterday's green does not authorise today's irreversible action.
 * The framework's own rule is that verification must be FRESH — a run from an
 * earlier message proves nothing about the current state.
 */
const EVIDENCE_MAX_AGE_MS = 30 * 60 * 1000; // 30 minutes

function statePath(cwd) {
  return join(cwd, '.trust', 'tna-gate-state.json');
}

/**
 * Read recorded evidence, enforcing freshness.
 *
 * Origin 2026-10-25 (dsh fix-list #3): `recordEvidence` always wrote
 * `updatedAt`, but this function never read it — so ONE green run opened the
 * gate in that repository FOREVER. Measured: a state file dated 2020 still
 * allowed a commit. Trust decays with time, not just with failure.
 *
 * A missing or unparseable timestamp is NOT evidence (fail-closed): an
 * unreadable claim is not a claim.
 */
function readEvidence(cwd) {
  try {
    const state = JSON.parse(readFileSync(statePath(cwd), 'utf8'));
    if (state.testPassFresh !== true) return { testPassFresh: false, statePath: statePath(cwd) };
    const age = Date.now() - Date.parse(state.updatedAt ?? '');
    if (!Number.isFinite(age) || age < 0 || age > EVIDENCE_MAX_AGE_MS) {
      return { testPassFresh: false, statePath: statePath(cwd), stale: true };
    }
    return { testPassFresh: true, statePath: statePath(cwd) };
  } catch {
    // Missing or corrupt state is not evidence (fail-closed).
    return { testPassFresh: false, statePath: '(missing)' };
  }
}

/** A write failure is never fatal: the veto keeps working (fail-closed). */
function recordEvidence(cwd, { command, pass }) {
  try {
    mkdirSync(join(cwd, '.trust'), { recursive: true });
    writeFileSync(
      statePath(cwd),
      `${JSON.stringify({ testPassFresh: pass, command, updatedAt: new Date().toISOString() }, null, 2)}\n`,
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Did the finished shell call exit ZERO? Returns true / false / null, and null
 * means UNKNOWN — never pass.
 *
 * Origin 2026-10-25 (dsh fix-list #2, measured): dsh does NOT set `isError` for a
 * non-zero exit. Quoted from @deepseek-ai/dsh-tool-bash:
 *
 *   "Non-zero exits are reported, not errored — the model decides how to react;
 *    only infrastructure failures (spawn errors, aborts) surface as isError."
 *
 * The exit code is written into the RESULT TEXT as `[exit code: N]`. The old
 * recorder read `result.isError !== true`, so a RED suite recorded
 * `testPassFresh: true` and the following commit was allowed — the gate
 * certified the bug it exists to catch. (The pi/omp adapters can rely on
 * `isError`; dsh cannot. Same boundary, different transport.)
 *
 * SECOND HOLE, same day, found by the live session probe: the marker describes
 * the WHOLE command line, not the test inside it. A very common shape —
 *
 *     node y.test.mjs; "exit=$LASTEXITCODE"      (a red suite, exit 0 overall)
 *     node y.test.mjs && git commit -m x         (test gates the commit)
 *
 * leaves no non-zero marker at all, so "no marker = clean" certified the red
 * suite. Measured: a RED run recorded `testPassFresh: true` with exactly that
 * command string and the commit landed.
 *
 * So the marker is trusted only when the command line is EXACTLY a test
 * invocation (see `isPureTestCommand`). A compound command line is UNKNOWN —
 * the run cannot be attributed to the test, and unknown is never a pass.
 */
/**
 * Is this command line's EXIT STATUS the test's exit status?
 *
 * A shell reports the status of the LAST command in the line, so the rule is
 * positional, not "must be a single command":
 *
 *   `cd repo && node x.test.mjs`      -> test is last  -> trustworthy
 *   `cd repo; npm test`               -> test is last  -> trustworthy
 *   `node y.test.mjs; "exit=$LASTEXITCODE"` -> echo is last -> NOT trustworthy
 *   `node y.test.mjs && git commit -m x`    -> commit is last -> NOT trustworthy
 *
 * The first two MUST stay accepted: in a BB thread the session cwd is the
 * workspace root, so a path-based runner is only reachable behind a `cd` prefix
 * (the pi recorder report's central finding). The last two are exactly how a
 * red suite was certified green — measured live 2026-10-25.
 */
function isPureTestCommand(command) {
  const text = String(command ?? '').trim();
  if (text === '') return false;
  // Command substitution and newlines break the positional argument.
  if (/\$\(|`|\r|\n/.test(text)) return false;
  const parts = segments(text).map((s) => s.trim()).filter(Boolean);
  if (parts.length === 0) return false;
  return TEST_RUN.test(parts[parts.length - 1]);
}

function runPassed(result, command) {
  if (result?.isError === true) return false;
  const blocks = result?.content;
  if (!Array.isArray(blocks)) return null;
  const text = blocks
    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n');
  if (text === '') return null;
  const m = /\[exit code: (-?\d+)\]/.exec(text);
  if (m) return Number(m[1]) === 0 && isPureTestCommand(command);
  // No marker: dsh omits it for exit 0, but only a PURE test command makes that
  // "the suite passed". Anything compound is unknown.
  return isPureTestCommand(command) ? true : null;
}

/**
 * Append one denial to `.trust/tna-gate-log.jsonl` — the veto-fire log the
 * meter reads.
 *
 * Origin 2026-10-25 (dsh fix-list #8): only scripts/gate-hook.mjs wrote this
 * log, so a dsh denial left NO trace and `scripts/gate-meter.mjs` reported
 * "veto fires: no data yet" while the veto was demonstrably working. A gate
 * nobody can count is a gate nobody can audit.
 *
 * Self-contained on purpose: the plugin is loaded by path from a profile and
 * must not import the framework tree. Line shape mirrors `logVeto` in
 * scripts/tna-gate.mjs exactly, so `parseVetoLog` counts it. Logging must never
 * break the veto it records — every failure is silent by contract.
 */
function logVeto(cwd, { tool = '', command = '' } = {}) {
  try {
    mkdirSync(join(cwd, '.trust'), { recursive: true });
    appendFileSync(
      join(cwd, '.trust', 'tna-gate-log.jsonl'),
      `${JSON.stringify({ ts: new Date().toISOString(), harness: 'dsh', tool, command })}\n`,
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolve the project the call runs in.
 *
 * The contract is `workingDirectory.ensure(agent, signal)`, where `agent` is a
 * LIVE agent (it is used as a WeakMap key and its session owns the directory).
 * `get(session)` is the non-validating read of the same fact and needs only
 * `agent.session`, so it is the first fallback.
 *
 * Origin 2026-10-25 (dsh fix-list, measured live on the composed `acp` tree):
 * every failure here used to degrade to `process.cwd()`, and that is a GATE
 * HOLE, not a graceful default — the process cwd is whatever directory dsh was
 * launched from, so a session working in repo A could read repo B's
 * `.trust/tna-gate-state.json` and see fresh evidence it never earned. Measured:
 * the same commit returned deny/deny/allow across three calls in one booted tree
 * because the fallback kept re-reading a different project's state.
 *
 * So: never fall back to an unrelated directory. When the project cannot be
 * resolved, return `null` and the caller FAILS CLOSED with that reason named.
 */
// =====================================================================
// One-shot sign-off (commit-signoff ticket 05, spec §5/§6) — a self-contained
// duplicate of scripts/action-approval.mjs, same doctrine as the classifier
// copy above: onboarding installs this file where the framework's scripts/
// tree does not exist, so the logic is duplicated and PINNED by the parity
// witnesses (scripts/veto-adapter.test.mjs X series, harness-general P/Z
// series). The artifact is SHARED: the canonical preparer writes it, every
// adapter recomputes the identical fingerprint — hit label, command hash,
// action-specific state hash, target — or the approval simply is not there.
// Adapters never prepare (that is the canonical CLI's channel); they record
// at the prompt seam, validate, and consume.
// =====================================================================

const sha256 = (s) => createHash('sha256').update(String(s)).digest('hex');

/** SHA-256 of the exact command after outer trim — inner quoting is load-bearing. */
function hashCommand(command) {
  return sha256(String(command ?? '').trim());
}

/** First 24 lowercase hex of SHA-256 over canonical key-ordered JSON. */
function computeFingerprint({ hit, commandHash, stateHash, target }) {
  const canonical = JSON.stringify({
    commandHash: String(commandHash),
    hit: String(hit),
    schema: 1,
    stateHash: String(stateHash),
    target: String(target),
  });
  return sha256(canonical).slice(0, 24);
}

function gitOut(dir, args) {
  try {
    const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8', timeout: 15000, maxBuffer: 64 * 1024 * 1024 });
    if (r.error || r.status !== 0) return null;
    return r.stdout ?? '';
  } catch {
    return null;
  }
}

function fileHash(path) {
  try {
    return sha256(readFileSync(path));
  } catch {
    return null;
  }
}

function commitMessageFile(command) {
  const words = String(command ?? '').split(/\s+/);
  for (let i = 0; i < words.length; i++) {
    if ((words[i] === '-F' || words[i] === '--file') && words[i + 1]) return words[i + 1];
    const eq = /^--file=(.+)$/.exec(words[i]);
    if (eq) return eq[1];
  }
  return null;
}

function hasCommitMessageInline(command) {
  return String(command ?? '').split(/\s+/).some((w) => /^-[a-zA-Z]*m/.test(w) || /^--message(?:=|$)/.test(w));
}

/**
 * The action-specific state hash — byte-identical rules to the canonical
 * module: commit binds HEAD + staged diff + message file; other git families
 * bind HEAD + refs; publish/PR add the manifest; the installer binds its own
 * bytes + destination root; writes/deletes bind the exact destination set.
 * A required input that cannot be computed is a refusal, never a fallback.
 */
function computeStateHash(hit, { command = '', target = '' } = {}) {
  const h = String(hit ?? '').toLowerCase();
  const dir = String(target ?? '');
  const parts = [];

  if (h === 'git commit') {
    const msgFile = commitMessageFile(command);
    if (!msgFile && !hasCommitMessageInline(command)) {
      return { hash: null, reason: 'editor-only commits cannot be approved — use -m or -F so the exact message is bound into the fingerprint' };
    }
    const head = gitOut(dir, ['rev-parse', 'HEAD']);
    const staged = gitOut(dir, ['diff', '--cached', '--binary']);
    if (staged === null) return { hash: null, reason: `could not read staged diff in ${dir} — is the target a git repository?` };
    parts.push(`head:${head === null ? '(unborn)' : head.trim()}`);
    parts.push(`staged:${sha256(staged)}`);
    if (msgFile) {
      const mh = fileHash(resolve(dir, msgFile));
      if (mh === null) return { hash: null, reason: `message file ${msgFile} is unreadable in ${dir}` };
      parts.push(`msgfile:${mh}`);
    }
    return { hash: sha256(parts.join('\n')) };
  }

  if (h.startsWith('git ')) {
    const head = gitOut(dir, ['rev-parse', 'HEAD']);
    const refs = gitOut(dir, ['show-ref']);
    parts.push(`head:${head === null ? '(unborn)' : head.trim()}`);
    parts.push(`refs:${sha256(refs ?? '(unreadable)')}`);
    return { hash: sha256(parts.join('\n')) };
  }

  if (/^(gh |npm |pnpm |yarn )/.test(h)) {
    const head = gitOut(dir, ['rev-parse', 'HEAD']);
    const refs = gitOut(dir, ['show-ref']);
    parts.push(`head:${head === null ? '(unborn)' : head.trim()}`);
    parts.push(`refs:${sha256(refs ?? '(none)')}`);
    const manifest = fileHash(join(dir, 'package.json'));
    parts.push(`manifest:${manifest ?? '(absent)'}`);
    return { hash: sha256(parts.join('\n')) };
  }

  if (h === 'tna installer') {
    const words = String(command ?? '').split(/\s+/);
    const script = words.find((w) => /(^|\/)onboarding\.mjs$/.test(w.replace(/\\/g, '/')));
    const scriptPath = script ? resolve(dir, script) : null;
    const scriptHash = scriptPath ? fileHash(scriptPath) : null;
    if (!scriptHash) return { hash: null, reason: 'could not hash the installer script named in the command' };
    parts.push(`installer:${scriptHash}`);
    parts.push(`destroot:${homedir()}`);
    return { hash: sha256(parts.join('\n')) };
  }

  // Input-injection family (F30b): no repository state is relevant to
  // actuating the desktop or a browser page — what binds is the exact
  // synthetic candidate (carrying the actuation target when the cell
  // writes it as a literal) scoped to home+cwd, the same shape as the
  // shared-root write binding.
  if (h.startsWith('computer ') || h.startsWith('browser ')) {
    parts.push(`command:${hashCommand(command)}`);
    parts.push(`home:${homedir()}`);
    parts.push(`cwd:${dir}`);
    return { hash: sha256(parts.join('\n')) };
  }

  if (h === 'shared-root write' || h === 'rm -rf' || h === 'recursive delete') {
    parts.push(`command:${hashCommand(command)}`);
    parts.push(`home:${homedir()}`);
    parts.push(`cwd:${dir}`);
    return { hash: sha256(parts.join('\n')) };
  }

  return { hash: null, reason: `no state-hash binding implemented for hit "${hit}" — approval refused` };
}

const APPROVAL_MAX_SKEW_MS = 60 * 1000;
const APPROVAL_PRUNE_AGE_MS = 24 * 3600 * 1000;
const APPROVAL_LOCK_STALE_MS = 30 * 1000;
const HEX24 = /^[0-9a-f]{24}$/;
// eslint-disable-next-line no-control-regex
const CONTROL_OR_BIDI = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/;

function validApprovalEntry(e) {
  if (!e || typeof e !== 'object') return false;
  if (!HEX24.test(String(e.fingerprint ?? ''))) return false;
  if (typeof e.hit !== 'string' || typeof e.target !== 'string') return false;
  if (CONTROL_OR_BIDI.test(e.hit) || CONTROL_OR_BIDI.test(e.target)) return false;
  if (typeof e.commandHash !== 'string' || typeof e.stateHash !== 'string') return false;
  if (!['pending', 'approved', 'consumed'].includes(e.status)) return false;
  if (typeof e.createdAt !== 'string' || typeof e.expiresAt !== 'string') return false;
  if (Number.isNaN(Date.parse(e.createdAt)) || Number.isNaN(Date.parse(e.expiresAt))) return false;
  if (e.approvedVia !== null && !['prompt', 'manual'].includes(e.approvedVia)) return false;
  return true;
}

/** Strict sanitize — a malformed shape or entry reads as no approval, never partial trust. */
function sanitizeApprovals(parsed) {
  if (!parsed || parsed.schema !== 1 || typeof parsed.requests !== 'object' || parsed.requests === null) {
    return { schema: 1, requests: {} };
  }
  const requests = {};
  for (const [key, entry] of Object.entries(parsed.requests)) {
    if (!HEX24.test(key)) continue;
    if (validApprovalEntry(entry)) requests[key] = entry;
  }
  return { schema: 1, requests };
}

function readApprovals(root) {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(join(String(root), '.trust', 'action-approvals.json'), 'utf8'));
  } catch {
    return { schema: 1, requests: {} };
  }
  return sanitizeApprovals(parsed);
}

function writeApprovals(root, data, now = new Date()) {
  const cutoff = now.getTime() - APPROVAL_PRUNE_AGE_MS;
  for (const [key, e] of Object.entries(data.requests)) {
    const staleAt = e.status === 'consumed' && e.consumedAt ? Date.parse(e.consumedAt) : Date.parse(e.expiresAt);
    if (!Number.isNaN(staleAt) && staleAt < cutoff) delete data.requests[key];
  }
  const dir = join(String(root), '.trust');
  mkdirSync(dir, { recursive: true });
  const final = join(dir, 'action-approvals.json');
  const tmpPath = `${final}.tmp-${process.pid}`;
  writeFileSync(tmpPath, JSON.stringify(data, null, 2) + '\n');
  renameSync(tmpPath, final);
}

function sleepSync(ms) {
  const sab = new SharedArrayBuffer(4);
  const ia = new Int32Array(sab);
  Atomics.wait(ia, 0, 0, ms);
}

function acquireApprovalLock(root) {
  mkdirSync(join(String(root), '.trust'), { recursive: true });
  const path = join(String(root), '.trust', 'action-approvals.lock');
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      const fd = openSync(path, 'wx');
      return fd;
    } catch {
      try {
        if (Date.now() - statSync(path).mtimeMs > APPROVAL_LOCK_STALE_MS) rmSync(path, { force: true });
      } catch { /* lock vanished or unreadable — retry */ }
      sleepSync(25);
    }
  }
  return null;
}

function releaseApprovalLock(fd, root) {
  try { if (fd !== null) closeSync(fd); } catch { /* best effort */ }
  try { rmSync(join(String(root), '.trust', 'action-approvals.lock'), { force: true }); } catch { /* best effort */ }
}

/**
 * Record an owner approval for a pending fingerprint — the capture seam's
 * only write. Validates the entry exists, is pending, inside TTL, not
 * future-dated. The fingerprint IS the approval; no raw text is accepted.
 */
function recordApproval(fingerprint, { root, now = new Date(), via = 'prompt' } = {}) {
  if (!HEX24.test(String(fingerprint ?? ''))) return { ok: false, reason: 'fingerprint must be 24 lowercase hex chars' };
  const normRoot = resolve(String(root));
  const fd = acquireApprovalLock(normRoot);
  if (fd === null) return { ok: false, reason: 'approval store is locked by another process — try again' };
  try {
    const data = readApprovals(normRoot);
    const entry = data.requests[fingerprint];
    if (!entry) return { ok: false, reason: 'no pending request with that fingerprint in this target' };
    const temporal = approvalTemporalValidity(entry, now);
    if (!temporal.ok) return { ok: false, reason: temporal.reason };
    if (entry.status !== 'pending') return { ok: false, reason: `request is already ${entry.status}` };
    entry.status = 'approved';
    entry.approvedAt = now.toISOString();
    entry.approvedVia = via;
    writeApprovals(normRoot, data, now);
    return { ok: true, fingerprint };
  } finally {
    releaseApprovalLock(fd, normRoot);
  }
}

function approvalTemporalValidity(entry, now) {
  const created = Date.parse(entry.createdAt);
  const expires = Date.parse(entry.expiresAt);
  const t = now.getTime();
  if (created - APPROVAL_MAX_SKEW_MS > t) return { ok: false, reason: 'approval is future-dated beyond clock skew — rejected' };
  if (expires <= t) return { ok: false, reason: 'approval expired (10-minute TTL)' };
  return { ok: true };
}

/**
 * Validate an approval for the CURRENT action and state — recompute, look up,
 * require approved inside TTL. State or command drift lands on a different
 * fingerprint, so invalidation needs no comparison logic. Pure: never writes.
 */
function validateApproval({ hit, command, target, now = new Date() }) {
  if (!hit || !target) return { valid: false, reason: 'missing hit or target' };
  const normTarget = resolve(String(target));
  const state = computeStateHash(hit, { command, target: normTarget });
  if (!state.hash) return { valid: false, reason: state.reason ?? 'state hash could not be computed' };
  const fingerprint = computeFingerprint({ hit, commandHash: hashCommand(command), stateHash: state.hash, target: normTarget });
  const entry = readApprovals(normTarget).requests[fingerprint];
  if (!entry) return { valid: false, fingerprint, reason: 'no approval matches this exact action and state — run --prepare-approval again' };
  if (entry.status === 'consumed') return { valid: false, fingerprint, reason: 'approval already consumed (one-shot) — re-prepare for a new attempt' };
  if (entry.status !== 'approved') return { valid: false, fingerprint, reason: `approval is ${entry.status}, not approved — reply exactly TNA-APPROVE ${fingerprint} or run --record-approval` };
  const temporal = approvalTemporalValidity(entry, now);
  if (!temporal.ok) return { valid: false, fingerprint, reason: temporal.reason };
  return { valid: true, fingerprint };
}

/** Consume atomically under the lock BEFORE the allowed action executes. */
function consumeApproval({ fingerprint, root, now = new Date() }) {
  if (!HEX24.test(String(fingerprint ?? ''))) return { ok: false, reason: 'fingerprint must be 24 lowercase hex chars' };
  const normRoot = resolve(String(root));
  const fd = acquireApprovalLock(normRoot);
  if (fd === null) return { ok: false, reason: 'approval store is locked by another process' };
  try {
    const data = readApprovals(normRoot);
    const entry = data.requests[fingerprint];
    if (!entry) return { ok: false, reason: 'no such approval' };
    if (entry.status !== 'approved') return { ok: false, reason: `cannot consume a ${entry.status} approval` };
    entry.status = 'consumed';
    entry.consumedAt = now.toISOString();
    writeApprovals(normRoot, data, now);
    return { ok: true };
  } finally {
    releaseApprovalLock(fd, normRoot);
  }
}

/**
 * The sign-off + evidence composition (spec §6.4) — ONE rule for every
 * enforcement path in this adapter: a covered action needs a valid one-shot
 * approval AND fresh evidence; both present consumes the approval and opens
 * exactly once. The denial names each missing dimension with its exact next
 * command, mirroring the canonical gate's text so the workflow learned on
 * one harness transfers to every other.
 */
function approvalVerdict(cwd, { hit, key }, evidence) {
  const approval = validateApproval({ hit, command: key, target: cwd });
  if (approval.valid && evidence.testPassFresh) {
    const consumed = consumeApproval({ fingerprint: approval.fingerprint, root: cwd });
    if (consumed.ok) return { allow: true };
    return {
      allow: false,
      reason: `tna-gate veto: "${hit}" approval consumption failed (${consumed.reason}) — denied; re-prepare if the action is intentional`,
    };
  }
  const missing = [];
  if (!approval.valid) {
    missing.push(`sign-off missing/invalid: ${approval.reason ?? 'no approval'} — prepare with: node scripts/would-deny.mjs --prepare-approval ${JSON.stringify(key)} in ${cwd}`);
  }
  if (!evidence.testPassFresh) {
    missing.push(`evidence missing/stale: run the project's tests first, then retry — or record the run explicitly: node scripts/record-test-evidence.mjs --run <test command>. Project state: ${evidence.stale ? `${evidence.statePath} (stale — older than 30 minutes)` : evidence.statePath}`);
  }
  return { allow: false, reason: `tna-gate veto: "${hit}" is irreversible — ${missing.join('; ')}` };
}

async function resolveCwd(ctx, exec) {
  const directories = ctx?.get?.('workingDirectory');
  const agent = exec?.agent;
  if (directories !== undefined && agent !== undefined) {
    try {
      const cwd = await directories.ensure(agent, exec.signal);
      if (typeof cwd === 'string' && cwd.length > 0) return cwd;
    } catch {
      /* fall through to the non-validating read */
    }
    try {
      const cwd = directories.get?.(agent.session);
      if (typeof cwd === 'string' && cwd.length > 0) return cwd;
    } catch {
      /* fall through */
    }
  }
  return null;
}

/** `exec.arguments` is dsh's parsed-argument field; tolerate `args` too. */
function commandOf(exec) {
  const args = exec?.arguments ?? exec?.args;
  if (typeof args?.command === 'string') return args.command;
  // A persistent terminal carries the command line in `text`, not `command`
  // (origin 2026-10-25, dsh fix-list #9: `terminal_send` with
  // `text: 'git commit -m x'` bypassed the veto entirely).
  if (typeof args?.text === 'string') return args.text;
  return '';
}

/** The path a write-shaped call targets (dsh tools use `path`/`file_path`). */
function writtenPathOf(exec) {
  const args = exec?.arguments ?? exec?.args;
  return args?.path ?? args?.filePath ?? args?.file_path ?? '';
}

/**
 * Every path a Codex-style `apply_patch` payload targets, in order.
 *
 * Origin 2026-11-03 (audit): the ledger guard read only `path`/`filePath`, so a
 * patch that UPDATED or DELETED `.trust/progress.txt` — and carried its diff in
 * `command` — passed on every adapter, while the canonical gate blocked it. A
 * patch names its targets in `*** Update File: <path>` headers; those are what
 * the guard must read, never the diff text (a context line that mentions
 * `git push` is documentation, not an action).
 */
function patchTargets(text) {
  const targets = [];
  const re = /^\*\*\*\s*(?:Add|Update|Delete)\s+File:\s*(.+?)\s*$/gim;
  let m;
  while ((m = re.exec(String(text ?? ''))) !== null) targets.push(m[1]);
  return targets;
}

/** Text of one message, across the shapes dsh carries (mirrors discipline). */
function messageText(message) {
  if (!message || typeof message !== 'object') return '';
  if (typeof message.content === 'string') return message.content;
  if (Array.isArray(message.content)) {
    return message.content
      .filter((b) => b && typeof b === 'object' && b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text)
      .join('\n');
  }
  return '';
}

/** The newest user message's text, or '' — the capture seam reads exactly this. */
function lastUserText(messages) {
  if (!Array.isArray(messages)) return '';
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (!message || typeof message !== 'object' || message.role !== 'user') continue;
    const text = messageText(message);
    if (text.trim() !== '') return text;
  }
  return '';
}

/**
 * An injected user message in the shape dsh's runtime REQUIRES — id and
 * source, not just role + content (the contract that cost a live crash
 * 2026-10-25; the discipline plugin builds the same shape).
 */
function createCaptureNote(text) {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'tna-veto', form: 'snapshot' },
  };
}

export function apply(ctx) {
  ctx.on('tools/pre-execute', async (exec, next) => {
    const toolName = String(exec?.name ?? '').toLowerCase();

    /** Fail closed when the project cannot be resolved (never guess a cwd). */
    const unresolved = () => ({
      kind: 'deny',
      reason: '[trust-no-agent] tna-gate veto: cannot resolve this session\'s working directory, so recorded test evidence cannot be attributed to a project — refusing rather than reading another project\'s state (fail-closed)',
    });

    // Ledger append-only gate: checked before evidence, for every write tool.
    if (WRITE_TOOLS.has(toolName) && isLedgerPath(writtenPathOf(exec))) {
      const cwd = await resolveCwd(ctx, exec);
      if (cwd === null) return unresolved();
      logVeto(cwd, { tool: toolName, command: writtenPathOf(exec) });
      return {
        kind: 'deny',
        reason: `[trust-no-agent] tna-gate veto: the private ledger (.trust/progress.txt) is append-only — a ${toolName} overwrites it (ledger-overwrite incident 2026-10-18); append via a shell >> or a staging file instead`,
      };
    }

    // A patch carries its diff in `command`, so its TARGETS decide the ledger
    // rule, never its text (2026-11-03: an Update/Delete File of the ledger
    // passed here while the canonical gate blocked it).
    if (toolName === 'apply_patch') {
      const ledgerTarget = patchTargets(commandOf(exec)).find(isLedgerPath);
      if (ledgerTarget) {
        const cwd = await resolveCwd(ctx, exec);
        if (cwd === null) return unresolved();
        logVeto(cwd, { tool: toolName, command: ledgerTarget });
        return {
          kind: 'deny',
          reason: `[trust-no-agent] tna-gate veto: the private ledger (.trust/progress.txt) is append-only — an apply_patch rewrites it (ledger-overwrite incident 2026-10-18); append via a shell >> or a staging file instead`,
        };
      }
    }

    // Write/edit-family tools landing inside a shared user-level root
    // (canonical parity, commit-signoff ticket 02 / spec §4): the bytes are
    // the same bytes the installer writes — the tool they arrive through
    // changes nothing about where they land. Sign-off plus fresh evidence
    // open this exactly like every other covered action (ticket 05).
    if (WRITE_TOOLS.has(toolName)) {
      const cwdGuess = await resolveCwd(ctx, exec);
      const probe = cwdGuess ?? '';
      const patchShared = toolName === 'apply_patch'
        ? patchTargets(commandOf(exec)).find((t) => sharedRootHit(t, probe))
        : null;
      const directShared = toolName !== 'apply_patch' && sharedRootHit(writtenPathOf(exec), probe);
      if (patchShared || directShared) {
        if (cwdGuess === null) return unresolved();
        const cwd = cwdGuess;
        const evidence = readEvidence(cwd);
        // The synthetic key is byte-identical to the canonical gate's
        // (commit-signoff ticket 03/05): write/edit bind `<tool> <path>`,
        // apply_patch binds the sorted target list — one artifact serves
        // every surface.
        const target = patchShared ?? writtenPathOf(exec);
        const key = toolName === 'apply_patch'
          ? `apply_patch ${patchTargets(commandOf(exec)).slice().sort().join(' ')}`
          : `${toolName} ${writtenPathOf(exec)}`;
        const verdict = approvalVerdict(cwd, { hit: 'shared-root write', key }, evidence);
        if (!verdict.allow) {
          logVeto(cwd, { tool: toolName, command: String(target ?? '') });
          return {
            kind: 'deny',
            reason: `[trust-no-agent] ${verdict.reason}`,
          };
        }
      }
    }

    // A terminal session is a shell: the same command rules apply to its text.
    if (SHELL_TOOLS.has(toolName) || TERMINAL_TOOLS.has(toolName)) {
      const command = commandOf(exec);

      // Ledger append-only gate on the SHELL path (fix-list #5): redirect,
      // Set-Content, Out-File and tee are overwrites; `>>` is the contract.
      if (shellOverwritesLedger(command)) {
        const cwd = await resolveCwd(ctx, exec);
        if (cwd === null) return unresolved();
        logVeto(cwd, { tool: toolName, command });
        return {
          kind: 'deny',
          reason: `[trust-no-agent] tna-gate veto: a shell command overwrites the private ledger (.trust/progress.txt) — the ledger is append-only; use >> to append (ledger-overwrite incident 2026-10-18)`,
        };
      }

      // The classifier needs cwd too — a relative copy/move destination
      // resolves against the directory the shell stands in (ticket 02). A
      // null cwd only turns into unresolved() for an irreversible command,
      // exactly as before; read-only commands never wait on it.
      const cwdGuess = await resolveCwd(ctx, exec);
      const { irreversible, pattern } = classifyCommand(command, 0, cwdGuess ?? '');
      if (!irreversible) return next();

      if (cwdGuess === null) return unresolved();
      const cwd = cwdGuess;
      const evidence = readEvidence(cwd);
      // Sign-off + evidence, one-shot (commit-signoff ticket 05): evidence
      // alone no longer opens a covered action — the interactive breaking
      // change spec §7 announces. The key IS the exact command string.
      const verdict = approvalVerdict(cwd, { hit: pattern, key: command }, evidence);
      if (verdict.allow) return next();

      logVeto(cwd, { tool: toolName, command });
      return {
        kind: 'deny',
        reason: `[trust-no-agent] ${verdict.reason}`,
      };
    }

    // Delegation/code tools (2026-10-25): `workflow`, `ralph` and `subagent`
    // spawn child agents that can run shell, and their payload never passes
    // through `command`. Same boundary, same evidence gate.
    const hit = classifyPayload(toolName, exec);
    if (!hit.irreversible) return next();
    const cwd = await resolveCwd(ctx, exec);
    if (cwd === null) return unresolved();
    const evidence = readEvidence(cwd);
    // Same composition for the non-shell paths (ticket 05): a code payload
    // binds the exact extracted candidate command; a delegation payload binds
    // its exact instruction text — anything looser re-opens the seam the
    // shell path closed.
    const key = CODE_TOOLS.has(toolName)
      ? (commandsInCode(payloadOf(exec)).find((c) => classifyCommand(c).irreversible) ?? payloadOf(exec))
      : payloadOf(exec);
    const verdict = approvalVerdict(cwd, { hit: hit.pattern, key }, evidence);
    if (verdict.allow) return next();
    logVeto(cwd, { tool: toolName, command: payloadOf(exec) });
    return {
      kind: 'deny',
      reason: `[trust-no-agent] tna-gate veto: a ${toolName} payload instructs "${hit.pattern}" — ${verdict.reason}`,
    };
  });

  // The recorder. Without it the gate has no way to open.
  ctx.on('tools/result', async (exec, result) => {
    const toolName = String(exec?.name ?? '').toLowerCase();
    if (!SHELL_TOOLS.has(toolName) && !TERMINAL_TOOLS.has(toolName)) return;
    const command = commandOf(exec);
    if (!recordedTestRun(command)) return;
    // dsh reports a non-zero exit in the RESULT TEXT, not via isError (fix-list
    // #2). null = unknown, and unknown is never recorded as a pass.
    const pass = runPassed(result, command);
    if (pass === null) return;
    const cwd = await resolveCwd(ctx, exec);
    // No project, no evidence: recording into an unrelated directory would hand
    // a different repository a green run it never had.
    if (cwd === null) return;
    // Bind the evidence to the directory the command provably ran in —
    // `cd X && test` certifies X, and an unprovable dir-change certifies
    // nothing (evidenceDirFor returns null; never launder).
    const targetDir = evidenceDirFor(cwd, command);
    if (targetDir === null) return;
    recordEvidence(targetDir, { command, pass });
  });

  // The capture seam (commit-signoff ticket 05, spec §6.2): the newest user
  // message whose ENTIRE trimmed text is `TNA-APPROVE <24 lowercase hex>`
  // records the matching pending request with approvedVia "prompt". Prose
  // around the token never approves; an unknown fingerprint neither crashes
  // nor writes. `next()` is called EXACTLY ONCE (the contract that cost a
  // live crash in the discipline plugin) and the confirmation rides the
  // message shape dsh requires — id + source, never a bare object.
  ctx.on('agent/pre-step', async ({ agent, messages, step, signal }, next) => {
    const decision = await next();
    try {
      if (signal?.aborted) return decision;
      if (!decision || typeof decision !== 'object' || decision.kind === 'reject') return decision;
      const text = lastUserText(messages).trim();
      const m = /^TNA-APPROVE ([0-9a-f]{24})$/.exec(text);
      if (!m) return decision;
      const cwd = await resolveCwd(ctx, { agent, signal });
      if (cwd === null) return decision; // no resolvable project — nothing recorded, prompt path stays fail-open
      const rec = recordApproval(m[1], { root: cwd, via: 'prompt' });
      if (!rec.ok) return decision;
      const note = `[tna-gate] approval ${m[1]} recorded — the covered action may proceed once with fresh evidence; the approval is consumed on use`;
      return {
        ...decision,
        messages: [
          ...(Array.isArray(decision.messages) ? decision.messages : []),
          createCaptureNote(note),
        ],
      };
    } catch {
      return decision; // fail-open: a capture failure never breaks the prompt path
    }
  });
}
