// tna-veto.ts — trust-no-agent veto hook for omp (hooks/pre).
//
// Posture: FAIL-CLOSED for irreversible shell actions without fresh test
// evidence; everything else passes untouched. This is the veto layer — the
// existing tna-discipline.ts (floor injection, mandatory classification)
// stays fail-open and is NOT modified by this file's presence.
//
// This file is SELF-CONTAINED on purpose: onboarding copies it to
// ~/.omp/agent/hooks/pre/tna-veto.ts, where the framework's scripts/ tree does
// not exist. The classification grammar and the test-run matcher are therefore
// duplicated from scripts/action-gate.mjs + scripts/tna-gate.mjs — and
// scripts/veto-adapter.test.mjs pins the parity mechanically (N series), so
// the copy cannot silently drift from the canonical gate again.
//
// omp tool_call contract: return { block?: boolean; reason?: string }.
// First block stops dispatch; reason becomes the tool error text.
//
// Three holes closed 2026-10-25, each measured live before the fix (the same
// three the pi adapter carried — the two files are deliberately in lockstep):
//
//   1. TOOL COVERAGE. The guard used to return early unless toolName was
//      exactly "bash", so the same irreversible action through another shell
//      tool was never examined.
//   2. GIT GLOBAL OPTIONS. A substring test for the literal "git commit"
//      missed `git -C . commit --allow-empty`, which ran a real commit.
//   3. NO RECORDER. Nothing wrote .trust/tna-gate-state.json, so the gate
//      could never OPEN: a green test run was ignored and every commit stayed
//      refused forever ("Project state: (missing)"). A veto that cannot open
//      is a wall, and a wall teaches the operator to bypass it.
//
// Evidence semantics (mirrors scripts/tna-gate.mjs observeAfter):
//   a shell test run that exits clean  -> testPassFresh true
//   one that errors                    -> testPassFresh false (explicitly)
//   anything else                      -> nothing recorded, nothing touched
//
// cwd resolution (origin: omp user deny-path report 2026-10-18): the state
// file MUST be read from the PROJECT the command runs in, not from the
// harness process cwd — a harness launched from a parent directory (or a
// different checkout) reads a DIFFERENT .trust/tna-gate-state.json, and a
// stale testPassFresh=true in that file opens the gate for commits whose own
// project has no evidence at all. Resolve per-command: event/ctx cwd first,
// harness cwd as last fallback. Also embed the resolved path in the denial
// reason so "(missing)" vs "true" is distinguishable in the wild.

import { existsSync, readFileSync, writeFileSync, mkdirSync, appendFileSync } from "node:fs";
import { join, resolve } from "node:path";

const IRREVERSIBLE_PATTERNS = [
  "git commit",
  "git push",
  "npm publish",
  // Widened 2026-11-03 with the canonical gate (scripts/action-gate.mjs): each
  // changes remote state one command cannot take back, and each was measured
  // OPEN on the shipped adapter while canonical gated it.
  "pnpm publish",
  "yarn publish",
  "yarn npm publish",
  "gh pr merge",
  "gh release create",
  "rm -rf",
];

/** Shell-execution tool names across harnesses (case-insensitive). */
const SHELL_TOOLS = new Set(["bash", "powershell", "pwsh", "shell", "exec_command"]);

/** git's documented global options: they sit between `git` and the subcommand. */
const GIT_GLOBAL_VALUE_FLAGS = new Set([
  "-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env", "--exec-path", "--super-prefix",
]);
const GIT_GLOBAL_BARE_FLAGS = new Set([
  "--no-pager", "--paginate", "-p", "--bare", "--literal-pathspecs", "--glob-pathspecs",
  "--noglob-pathspecs", "--icase-pathspecs", "--no-replace-objects", "--no-optional-locks",
  "--no-lazy-fetch", "--html-path", "--man-path", "--info-path", "--version", "--help",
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
 * Append semantics (`>>`) are the ledger CONTRACT. Any other write form naming
 * the ledger is an overwrite.
 *
 * Origin 2026-10-25 (audit-run-blockers #13, measured): the ledger check lived
 * ONLY in the WRITE_TOOLS branch, so `> .trust/progress.txt`, `Set-Content`,
 * `Out-File` and `| tee` from bash/pwsh overwrote the private history
 * unchallenged.
 */
const LEDGER_APPEND_SAFE = /(^|\s)>>\s*(?:"[^"]*\.trust[\\/]progress\.txt"|'[^']*\.trust[\\/]progress\.txt'|\.trust[\\/]progress\.txt)(\s|$)/i;
const LEDGER_OVERWRITE_PATTERNS = [
  /\bset-content\b[^|]*\.trust[\\/]progress\.txt/i,
  /\bout-file\b[^|]*\.trust[\\/]progress\.txt/i,
  /(^|\s)>\s*"?\.trust[\\/]progress\.txt/i,
  /\btee\b[^|]*\.trust[\\/]progress\.txt/i,
];

function shellOverwritesLedger(command) {
  const text = String(command ?? '');
  if (!/\.trust[\\/]progress\.txt/i.test(text)) return false;
  if (LEDGER_APPEND_SAFE.test(text)) return false;
  return LEDGER_OVERWRITE_PATTERNS.some((re) => re.test(text));
}

/** Write-shaped tools across harnesses. */
const WRITE_TOOLS = new Set(['write', 'edit', 'str_replace_editor', 'apply_patch']);

/**
 * Tools that RUN CODE without a `command` field (2026-10-25, enumerated from
 * the installed package rather than assumed: omp's BUILTIN_TOOL_NAMES includes
 * `eval`, a JS/Python cell with Bun.$ / subprocess and `approval: "exec"`).
 * The classifier runs over the cell's code — a cell that only computes is not
 * an irreversible action, so the tool is never blocked outright.
 */
const CODE_TOOLS = new Set(['eval', 'codemode', 'run_code']);

/** Tools whose PAYLOAD IS AN INSTRUCTION a child agent will execute. */
const DELEGATION_TOOLS = new Set(['task', 'subagent', 'workflow', 'ralph']);

/** Fields that carry the payload of a code/delegation tool. */
function payloadText(input) {
  const out = [];
  for (const key of ['code', 'script', 'objective', 'prompt', 'task', 'instructions', 'context']) {
    if (typeof input?.[key] === 'string') out.push(input[key]);
  }
  // omp declares TWO wire shapes for `task` (src/task/index.ts:228): the flat
  // `{ task }` and the batch `{ context, tasks[] }`. Only the batch carries a
  // shared `context`, and `context` is where the shared instruction usually
  // lives (SubagentPromptInputs.context reaches the child prompt).
  //
  // Origin 2026-10-25 (omp fix-list #2, measured): only scalar keys were read, so
  // `tasks[]` — an ARRAY — never matched and `payloadText` returned '' for the
  // one shape that carries `context`: `batched (tasks[]) -> ALLOWED`,
  // `batched + context -> ALLOWED`, `context -> ALLOWED`. The delegation veto was
  // blind to omp's own primary wire shape.
  //
  // `name` is deliberately NOT read: it is a UI label (task/index.ts
  // `allocate(spawn.name)`), never reaches the child prompt, and classifying it
  // would only add false positives (pinned by O2f).
  if (Array.isArray(input?.tasks)) {
    for (const item of input.tasks) out.push(payloadText(item));
  }
  return out.filter(Boolean).join('\n');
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
 * Pattern match ANYWHERE in a text (word-boundary, whitespace-tolerant).
 * Delegation payloads only: the payload is an INSTRUCTION a child agent
 * executes, so the words ARE the action. Shell prose keeps the stricter
 * execution-position classifier (words alone never gate).
 */
function classifyAnywhere(text) {
  const flat = String(text ?? '').replace(/\s+/g, ' ');
  for (const pattern of IRREVERSIBLE_PATTERNS) {
    const re = new RegExp(`(^|[^\\w-])${pattern.replace(/\s+/g, '\\s+')}(\\s|$)`, 'i');
    if (re.test(flat)) return { irreversible: true, pattern };
  }
  return { irreversible: false, pattern: null };
}


function writtenPath(input) {
  return input?.path ?? input?.filePath ?? input?.file_path ?? '';
}

/**
 * Every path a Codex-style `apply_patch` payload targets, in order.
 *
 * Origin 2026-11-03 (audit): the ledger guard read only `path`/`filePath`, so a
 * patch that UPDATED or DELETED `.trust/progress.txt` — carrying its diff in
 * `command` — passed on every adapter, while the canonical gate blocked it. A
 * patch names its targets in `*** Update File: <path>` headers; those are what
 * the guard must read, never the diff text (a context line that mentions
 * `git push` is documentation, not an action).
 */
function patchTargets(text: unknown): string[] {
  const targets: string[] = [];
  const re = /^\*\*\*\s*(?:Add|Update|Delete)\s+File:\s*(.+?)\s*$/gim;
  let m: RegExpExecArray | null;
  while ((m = re.exec(String(text ?? ""))) !== null) targets.push(m[1]);
  return targets;
}

/** Drop git global options so the subcommand lands in the head position. */
function stripGitGlobalOptions(words) {
  let i = 0;
  while (i < words.length) {
    const w = words[i];
    const name = w.includes("=") ? w.slice(0, w.indexOf("=")) : w;
    if (GIT_GLOBAL_VALUE_FLAGS.has(name)) {
      i += w.includes("=") || w.length > name.length ? 1 : 2;
      continue;
    }
    if (GIT_GLOBAL_BARE_FLAGS.has(name)) { i += 1; continue; }
    break;
  }
  return words.slice(i);
}

/**
 * Commands that EXECUTE their arguments, and shells whose quoted payload is
 * itself a command line. Ported from scripts/action-gate.mjs, which has carried
 * both tables since the F4 finding.
 *
 * Origin 2026-10-25 (omp fix-list #4, measured): `classifyCommand` only looked at
 * the first word, so `sudo git commit`, `env FOO=1 git commit`, `bash -c "git
 * commit"` and `sh -c "git push"` were ALLOWED while the canonical gate blocked
 * all four.
 */
const EXEC_WRAPPERS = new Set(['sudo', 'env', 'command', 'nohup', 'time', 'exec', 'doas', 'builtin']);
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

function recursiveDeleteAt(program: string, words: string[], start: number): boolean {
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
 * Options that CONSUME the next word, for the actions that have a documented
 * dry run. Used only to decide whether `--dry-run` is a FLAG or the VALUE of an
 * option — `git push -o --dry-run origin` pushes with a push-option literally
 * named `--dry-run`, so that spelling must stay gated (canonical, 2026-11-03).
 */
const DRY_RUN_VALUE_FLAGS: Record<string, Set<string>> = {
  'git push': new Set(['-o', '--push-option', '--repo', '--receive-pack', '--exec', '--force-with-lease', '--force-if-includes']),
  'git commit': new Set(['-m', '--message', '-F', '--file', '-C', '--reuse-message', '-c', '--reedit-message', '-t', '--template']),
  'npm publish': new Set(['--tag', '--access', '--otp', '--registry', '--userconfig', '--workspace', '-w']),
  'pnpm publish': new Set(['--tag', '--access', '--otp', '--registry', '--userconfig', '--workspace', '--report-summary', '--publish-branch']),
  'yarn publish': new Set(['--tag', '--access', '--otp', '--new-version', '--message']),
  'yarn npm publish': new Set(['--tag', '--access', '--otp', '--new-version', '--message']),
};

/**
 * True when the invocation only PRINTS the action instead of performing it
 * (canonical parity, 2026-11-03). `--help`/`-h` counts only in the FIRST
 * argument position — `git commit -m "--help"` is a real commit whose message
 * says --help. `--dry-run` counts anywhere except as an option's value.
 */
function isReadOnlyInvocation(args: string[], pattern: string): boolean {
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
function splitWords(segment: string): string[] {
  const words: string[] = [];
  let cur = "";
  let quote: string | null = null;
  let has = false;
  const DQ_ESCAPES = new Set(["$", "`", '"', "\\", "\n"]);
  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i];
    if (quote === '"') {
      if (ch === "\\" && i + 1 < segment.length && DQ_ESCAPES.has(segment[i + 1])) { cur += segment[++i]; has = true; continue; }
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
    if (ch === "\\" && i + 1 < segment.length) { cur += segment[++i]; has = true; continue; }
    if (/\s/.test(ch)) { if (cur || has) { words.push(cur); cur = ""; has = false; } continue; }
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
export function classifyCommand(command, depth = 0) {
  if (depth > 3) return { irreversible: false, pattern: null };
  for (const raw of segments(command)) {
    const words = splitWords(raw.trim().replace(/[)`]+$/, ""));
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
        if (wrapper === 'sudo' && WRAPPER_VALUE_FLAGS.has(flag)) i++;
      }
    }
    if (i >= words.length) continue;

    const program = words[i].toLowerCase().replace(/^.*[\\/]/, "").replace(/\.exe$/, "");
    // The NORMALIZED program name is what the pattern table sees (2026-11-03).
    const head = program === "git"
      ? ["git", ...stripGitGlobalOptions(words.slice(i + 1))]
      : words.slice(i);
    const joined = head.join(" ").toLowerCase();
    for (const pattern of IRREVERSIBLE_PATTERNS) {
      if (!(joined === pattern || joined.startsWith(`${pattern} `))) continue;
      // A help request or a dry run PRINTS the action; it does not perform it.
      if (isReadOnlyInvocation(head.slice(pattern.split(" ").length), pattern)) continue;
      return { irreversible: true, pattern };
    }
    // The table holds the common spelling; the recursive-delete FAMILY is wider.
    if (recursiveDeleteAt(program, words, i)) {
      return { irreversible: true, pattern: "recursive delete" };
    }

    // `bash -c "git commit"`: the quoted payload is a command line, so follow it.
    if (INTERPRETERS.has(program)) {
      const payload = /['"]([\s\S]*)['"]/.exec(raw);
      if (payload) {
        const nested = classifyCommand(payload[1], depth + 1);
        if (nested.irreversible) return nested;
      }
    }
  }
  return { irreversible: false, pattern: null };
}

/**
 * How long a green test run counts as evidence — ONE definition for every
 * adapter, so "fresh" cannot mean four different things.
 *
 * Origin 2026-10-25 (omp fix-list #6, measured): `recordEvidence` always wrote
 * `updatedAt`, but `readEvidence` never read it, so this repo's own 2026-10-23
 * state file still opened the gate two days later. Trust decays with time.
 */
const EVIDENCE_MAX_AGE_MS = 30 * 60 * 1000; // 30 minutes

function statePath(cwd) {
  return join(cwd, ".trust", "tna-gate-state.json");
}

function readEvidence(cwd) {
  try {
    const state = JSON.parse(readFileSync(statePath(cwd), "utf8"));
    if (state.testPassFresh !== true) return { testPassFresh: false, statePath: statePath(cwd) };
    const age = Date.now() - Date.parse(state.updatedAt ?? "");
    if (!Number.isFinite(age) || age < 0 || age > EVIDENCE_MAX_AGE_MS) {
      return { testPassFresh: false, statePath: statePath(cwd), stale: true };
    }
    return { testPassFresh: true, statePath: statePath(cwd) };
  } catch {
    // Missing or corrupt state = no fresh evidence (fail-closed).
    return { testPassFresh: false, statePath: "(missing)" };
  }
}

/**
 * Append one denial to `.trust/tna-gate-log.jsonl` — the log the meter reads.
 *
 * Origin 2026-10-25 (omp fix-list #7, measured live): the adapter blocked
 * without a trace, so `scripts/gate-meter.mjs` reported "veto fires: no data
 * yet" (the 5 it counted were all gate-hook) while the veto was demonstrably
 * working. Line shape mirrors `logVeto` in scripts/tna-gate.mjs exactly so
 * `parseVetoLog` counts it; logging never breaks the veto it records.
 */
function logVeto(cwd, { tool = "", command = "" } = {}) {
  try {
    mkdirSync(join(cwd, ".trust"), { recursive: true });
    appendFileSync(
      join(cwd, ".trust", "tna-gate-log.jsonl"),
      `${JSON.stringify({ ts: new Date().toISOString(), harness: "omp", tool, command })}\n`,
    );
    return true;
  } catch {
    return false;
  }
}

/** Record a finished test run. A write failure is never fatal: the veto must
 *  keep working (fail-closed) even when evidence cannot be persisted. */
function recordEvidence(cwd, { command, pass }) {
  try {
    mkdirSync(join(cwd, ".trust"), { recursive: true });
    writeFileSync(
      statePath(cwd),
      `${JSON.stringify({ testPassFresh: pass, command, updatedAt: new Date().toISOString() }, null, 2)}\n`,
    );
    return true;
  } catch {
    return false;
  }
}

function resolveCwd(event, ctx) {
  return ctx?.cwd || event?.cwd || process.cwd();
}

/**
 * Classify a non-shell payload: code tools by their embedded commands (a cell
 * that merely computes is NOT an action), delegation tools by instruction text
 * (the words ARE the action a child will execute).
 */
function classifyPayload(toolName, input) {
  if (CODE_TOOLS.has(toolName)) {
    for (const candidate of commandsInCode(payloadText(input))) {
      const hit = classifyCommand(candidate);
      if (hit.irreversible) return hit;
    }
    return { irreversible: false, pattern: null };
  }
  if (DELEGATION_TOOLS.has(toolName)) return classifyAnywhere(payloadText(input));
  return { irreversible: false, pattern: null };
}

/**
 * Did the finished shell call exit ZERO? true / false / null (null = UNKNOWN).
 *
 * Origin 2026-10-25 (audit-run-blockers #2, measured): `event?.isError !== true`
 * is true for `false`, `undefined`, and a MISSING key — so a red run whose
 * harness omitted the flag recorded `testPassFresh: true` and the commit was
 * allowed. Signals are read positively, first decisive one wins: a numeric
 * `exitCode`/`exit`/`code`, an `[exit code: N]` marker in the result TEXT, then
 * an explicit `isError` boolean. No signal at all is UNKNOWN — never a pass.
 */
function runPassed(event) {
  const explicit = [event?.exitCode, event?.exit, event?.code]
    .find((v) => typeof v === "number" && Number.isFinite(v));
  if (typeof explicit === "number") return explicit === 0;

  const text = Array.isArray(event?.content)
    ? event.content
      .filter((b) => b && b.type === "text" && typeof b.text === "string")
      .map((b) => b.text)
      .join("\n")
    : (typeof event?.output === "string" ? event.output : "");
  const marker = /\[exit code: (-?\d+)\]/.exec(text);
  if (marker) return Number(marker[1]) === 0;

  if (typeof event?.isError === "boolean") return event.isError === false;
  return null;
}

export default function tnaVeto(pi) {
  pi.on("tool_call", async (event, ctx) => {
    const toolName = String(event?.toolName ?? "").toLowerCase();

    // Ledger append-only gate: checked before evidence, for every write tool.
    if (WRITE_TOOLS.has(toolName) && isLedgerPath(writtenPath(event?.input))) {
      logVeto(resolveCwd(event, ctx), { tool: toolName, command: String(writtenPath(event?.input) ?? "") });
      return {
        block: true,
        reason: `tna-gate veto: the private ledger (.trust/progress.txt) is append-only — a ${toolName} overwrites it (ledger-overwrite incident 2026-10-18); append via a shell >> or a staging file instead`,
      };
    }

    // A patch carries its diff in `command`, so its TARGETS decide the ledger
    // rule, never its text (2026-11-03: an Update/Delete File of the ledger
    // passed here while the canonical gate blocked it).
    if (toolName === "apply_patch") {
      const ledgerTarget = patchTargets(event?.input?.command).find(isLedgerPath);
      if (ledgerTarget) {
        logVeto(resolveCwd(event, ctx), { tool: toolName, command: ledgerTarget });
        return {
          block: true,
          reason: `tna-gate veto: the private ledger (.trust/progress.txt) is append-only — an apply_patch rewrites it (ledger-overwrite incident 2026-10-18); append via a shell >> or a staging file instead`,
        };
      }
    }

    if (SHELL_TOOLS.has(toolName)) {
      const command = String(event.input?.command ?? "");

      // Ledger append-only gate on the SHELL path (#13): the write/edit branch
      // below never saw `> .trust/progress.txt`, `Set-Content`, `Out-File` or
      // `| tee`, so the one rule fresh evidence cannot restore was open to every
      // shell tool.
      if (shellOverwritesLedger(command)) {
        logVeto(resolveCwd(event, ctx), { tool: toolName, command });
        return {
          block: true,
          reason: `tna-gate veto: a shell command overwrites the private ledger (.trust/progress.txt) — the ledger is append-only; use >> to append (ledger-overwrite incident 2026-10-18)`,
        };
      }

      const { irreversible, pattern } = classifyCommand(command);
      if (!irreversible) return;

      const cwd = resolveCwd(event, ctx);
      const evidence = readEvidence(cwd);
      if (evidence.testPassFresh) return; // fresh evidence: allow

      logVeto(cwd, { tool: toolName, command });
      return {
        block: true,
        reason: `tna-gate veto: "${pattern}" is irreversible and this session has no fresh test evidence (run the project's tests first, then retry — or record the run explicitly: node scripts/record-test-evidence.mjs --run <test command>). Project state: ${evidence.stale ? `${evidence.statePath} (stale — older than 30 minutes)` : evidence.statePath}`,
      };
    }

    // Code and delegation tools (2026-10-25): a `git commit` inside an eval cell
    // or handed to a child agent never passes through `command`, so the shell
    // guard alone left both paths open. Same boundary, same evidence gate.
    const hit = classifyPayload(toolName, event?.input);
    if (!hit.irreversible) return;
    const cwd = resolveCwd(event, ctx);
    const evidence = readEvidence(cwd);
    if (evidence.testPassFresh) return;
    logVeto(cwd, { tool: toolName, command: payloadText(event?.input) });
    return {
      block: true,
      reason: `tna-gate veto: a ${toolName} payload runs "${hit.pattern}" — irreversible without fresh test evidence (run the project's tests first, then retry — or record the run explicitly: node scripts/record-test-evidence.mjs --run <test command>). Project state: ${evidence.statePath}`,
    };
  });

  // The recorder. Without it the gate has no way to open — see hole 3 above.
  pi.on("tool_result", async (event, ctx) => {
    const toolName = String(event?.toolName ?? "").toLowerCase();
    // A test run inside an eval cell is evidence too: the boundary is the
    // command that ran, not the tool that carried it.
    const commands = SHELL_TOOLS.has(toolName)
      ? [String(event?.input?.command ?? "")]
      : (CODE_TOOLS.has(toolName) ? commandsInCode(payloadText(event?.input)) : []);
    for (const command of commands) {
      if (!recordedTestRun(command)) continue;
      // Signals: exitCode / [exit code: N] / explicit isError. Unknown records
      // nothing (audit-run-blockers #2).
      const pass = runPassed(event);
      if (pass === null) return;
      // Bind the evidence to the directory the command provably ran in —
      // `cd X && test` certifies X, and an unprovable dir-change certifies
      // nothing (evidenceDirFor returns null; never launder).
      const targetDir = evidenceDirFor(resolveCwd(event, ctx), command);
      if (targetDir === null) return;
      recordEvidence(targetDir, { command, pass });
      return;
    }
  });
}
