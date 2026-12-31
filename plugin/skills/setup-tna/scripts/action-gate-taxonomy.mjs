/**
 * action-gate-taxonomy.mjs — the action taxonomy + filesystem-target lane.
 *
 * Extracted from action-gate.mjs in the lane-splitting refactor (whale
 * paydown, same F29 pattern as gate-hook.mjs -> gate-floor/gate-prompt/
 * gate-fastpath/gate-veto): the irreversible-action table, shell-tool names,
 * ledger append-only taxonomy, patch target extraction, and the shared
 * user-level root containment test. Pure logic only — no I/O beyond homedir
 * resolution and no process state. Every logic line below is verbatim from
 * the pre-split action-gate.mjs; `export` markers are the only mechanical
 * addition where the entrypoint and sibling lanes consume a private helper.
 */
import { homedir } from 'node:os';
import { resolve } from 'node:path';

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
 * The private ledger is append-only by contract (`.trust/progress.txt`) and
 * the evidence state file is written only by the recorder. A write/edit
 * targeting either is gated REGARDLESS of evidence: fresh test evidence
 * cannot restore lost history or stand in for a content-bound run. Other
 * state files stay fail-open (the framework itself writes onboarding.json
 * via non-gated paths). Matched on a path suffix after backslash
 * normalization, so absolute and relative forms both hit — and a cultivated
 * `notes-on-progress.txt`-style sibling never matches.
 */
export const LEDGER_PATH = '.trust/progress.txt';
export const GATE_STATE_PATH = '.trust/tna-gate-state.json';

/**
 * Tools that write a file wholesale, so the ledger guard must see all of them.
 * `apply_patch` is here for its optional `filePath`; its diff is judged
 * separately by `patchTargets` (it can name several files in one call).
 * Measured 2026-11-03: the guard keyed on `write`/`edit` only, so `multiedit`,
 * `notebookedit`, and `str_replace_editor` could replace the ledger.
 */
export const LEDGER_WRITE_TOOLS = new Set(['write', 'edit', 'multiedit', 'multi_edit', 'notebookedit', 'str_replace_editor', 'apply_patch']);

/** Every path a Codex `apply_patch` payload touches, in order. */
export function patchTargets(patch) {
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
export const LEDGER_APPEND_SAFE = /(^|\s)>>\s*(?:"[^"]*\.trust[\\/]progress\.txt"|'[^']*\.trust[\\/]progress\.txt'|\.trust[\\/]progress\.txt)(\s|$)/i;
export const LEDGER_OVERWRITE_PATTERNS = [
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

export function isLedgerPath(p) {
  const norm = String(p ?? '').replace(/\\/g, '/').toLowerCase();
  return norm === '.trust/progress.txt' || norm.endsWith('/.trust/progress.txt');
}

/**
 * Shell write forms targeting the evidence state file. Unlike the ledger
 * there is no safe append form — the recorder owns every write — so both
 * truncate and append redirections are vetoed. Read-only commands naming the
 * path stay open.
 *
 * Depth-1 defense-in-depth: the outer gate only scans commands that mention
 * the literal path, and the interpreter patterns require both the path and a
 * write primitive (or an in-place edit flag). Obfuscated/variable-computed
 * paths in arbitrary code remain outside a text scanner; the JSON state is a
 * discipline record, not a sandbox boundary against a process with filesystem
 * access — the gate protects its literal write forms and the recorder bounds
 * what legitimately writes it.
 */
export const GATE_STATE_OVERWRITE_PATTERNS = [
  /\b(?:set-content|add-content|clear-content|out-file)\b[^|]*\.trust[\\/]tna-gate-state\.json/i,
  /(^|\s)>>?\s*(?:"[^"]*\.trust[\\/]tna-gate-state\.json"|'[^']*\.trust[\\/]tna-gate-state\.json'|[^\s"'|;&]*\.trust[\\/]tna-gate-state\.json)/i,
  /\btee\b[^|]*\.trust[\\/]tna-gate-state\.json/i,
  /\b(?:cp|mv|install|ln)\s+[^|;&]*\s(?:"[^"]*\.trust[\\/]tna-gate-state\.json"|'[^']*\.trust[\\/]tna-gate-state\.json'|\.trust[\\/]tna-gate-state\.json)\s*(?:$|[|;&])/i,
  /\bdd\b[^|;&]*\bof=["']?[^"'\s]*\.trust[\\/]tna-gate-state\.json/i,
  /\bsed\b[^|;&]*\s-i\S*(?:\s|$)[^|;&]*\.trust[\\/]tna-gate-state\.json/i,
  /\bperl\b[^|;&]*\s-[a-z]*i[a-z]*\b[^|;&]*\.trust[\\/]tna-gate-state\.json/i,
  /\bnode(?:\.exe)?\s+-e\b(?=[\s\S]*\.trust[\\/]tna-gate-state\.json)(?=[\s\S]*\b(?:writeFileSync|writeFile|createWriteStream|appendFileSync)\s*\()/i,
  /\bpython3?\s+-c\b(?=[\s\S]*\.trust[\\/]tna-gate-state\.json)(?=[\s\S]*\b(?:open\s*\([^)]*['"][rw+x]*w[xbt+]*['"]|(?:write_text|write_bytes)\s*\())/i,
  /\bruby\s+-e\b(?=[\s\S]*\.trust[\\/]tna-gate-state\.json)(?=[\s\S]*\b(?:File\.(?:write|open)|FileUtils\.|IO\.write)\b)/i,
  /\bperl\s+-e\b(?=[\s\S]*\.trust[\\/]tna-gate-state\.json)(?=[\s\S]*\bopen\s*\([^)]*['"]\s*>)/i,
  /\bphp\s+-r\b(?=[\s\S]*\.trust[\\/]tna-gate-state\.json)(?=[\s\S]*\bfile_put_contents\s*\()/i,
];

export function isGateStatePath(p) {
  const norm = String(p ?? '').replace(/\\/g, '/').toLowerCase();
  return norm === '.trust/tna-gate-state.json' || norm.endsWith('/.trust/tna-gate-state.json');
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
