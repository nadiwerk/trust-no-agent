/**
 * action-gate-write.mjs — the shared-root WRITE-target extraction lane.
 *
 * Extracted from action-gate.mjs in the lane-splitting refactor (whale
 * paydown, same F29 pattern as gate-hook.mjs -> gate-floor/gate-prompt/
 * gate-fastpath/gate-veto): copy/move/rsync destination parsing and the
 * shell-spelling write target scan (redirection, tee/dd/install, in-place
 * editors). This lane answers where bytes land; action-gate-match.mjs
 * decides whether that landing gates. Every logic line below is verbatim
 * from the pre-split action-gate.mjs; `export` markers are the only
 * mechanical addition where the matcher consumes a private helper.
 */
import { sharedRootHit } from './action-gate-taxonomy.mjs';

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

export function copyMoveSharedDestAt(prog, words, start, cwd) {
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
export function shellWriteTargetAt(prog, words, i, segment, cwd) {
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
