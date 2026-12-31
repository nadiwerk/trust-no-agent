/**
 * action-gate-indirect.mjs — indirect execution is still the action.
 *
 * Origin 2026-12-22 (handoff §7 R3): `rm -rf` was denied, so the model wrote a
 * Node script and ran it. A gate that only sees shell spellings is a
 * suggestion. This lane reads the script a known interpreter was asked to run
 * and gates the narrow, provable shape: a destructive primitive whose LITERAL
 * target is outside the project and outside tmpdir().
 *
 * Deliberately narrow: a variable target is unprovable statically and stays
 * open (documented residual), a read-only script stays open, and a cleanup
 * inside the project or tmpdir stays open — the gate is a speed bump for the
 * measured bypass, not a sandbox and not a false-positive generator.
 */
import { readFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { resolve, sep } from 'node:path';
import { execFileSync } from 'node:child_process';

const DESTRUCTIVE_CODE = [
  /\b(?:rmSync|rm|unlinkSync|unlink|rmdirSync|rmdir)\s*\(/,
  /\bshutil\.rmtree\s*\(/,
  /\bos\.(?:remove|unlink|rmdir)\s*\(/,
  /\bRemove-Item\b[^\n]*-Recurse\b/i,
  /\brm\s+-[a-zA-Z]*r[a-zA-Z]*f\b/,
  /\brm\s+-[a-zA-Z]*f[a-zA-Z]*r\b/,
  /\b(?:execSync|spawnSync|exec)\s*\([^)]*\brm\s+-[a-zA-Z]*r/,
];

// One scan for both path shapes: quoted JS/Python targets and the unquoted
// shell form (`rm -rf /home/victim`).
const PATH_ANY = /(['"`])((?:\\.|(?!\1)[^\\])*)\1|(?:^|[\s=('"`])((?:~|\/|[A-Za-z]:[\\/]|\.\.?[\\/])[^\s'"`;|&),]+)/g;

const looksPath = (s) => /^(?:~|\/|[A-Za-z]:[\\/]|\.\.?[\\/])/.test(s);

function inside(abs, root) {
  const base = resolve(String(root));
  return abs === base || abs.startsWith(`${base}${sep}`);
}

function readScript(path, cwd) {
  try {
    return readFileSync(resolve(cwd, path), 'utf8').slice(0, 1_000_000);
  } catch {
    return null;
  }
}


/**
 * A script inside the project's own `scripts/` tree, named `*.test.mjs`, and
 * TRACKED by git is project test code. A suite carries destructive fixtures on
 * purpose — every adapter-parity suite does — so running it is not indirect
 * execution of a hidden payload. Measured 2026-12-24: `node scripts/
 * veto-adapter.test.mjs` was denied, which made the project's own gate
 * un-runnable from an agent session. Untracked stays scanned: a file dropped
 * into `scripts/` is not a reviewed project file.
 */
function isTrackedProjectTest(script, cwd) {
  const base = resolve(cwd || process.cwd());
  const abs = resolve(base, script);
  if (!inside(abs, resolve(base, 'scripts'))) return false;
  if (!abs.endsWith('.test.mjs')) return false;
  try {
    execFileSync('git', ['ls-files', '--error-unmatch', '--', abs.slice(base.length + 1)], {
      cwd: base,
      stdio: 'ignore',
    });
    return true;
  } catch {
    return false;
  }
}

function codeFor(prog, words, start, cwd) {
  const rest = words.slice(start + 1).map((w) => String(w).replace(/^['"]|['"]$/g, ''));
  if (prog === 'node' || prog === 'nodejs' || prog === 'bun' || prog === 'deno') {
    const evalAt = rest.findIndex((w) => w === '-e' || w === '--eval');
    if (evalAt >= 0) return rest.slice(evalAt + 1).join(' ');
    const script = rest.find((w) => !w.startsWith('-'));
    if (script && isTrackedProjectTest(script, cwd)) return null;
    return script ? readScript(script, cwd) : null;
  }
  if (prog === 'python' || prog === 'python3') {
    const cAt = rest.findIndex((w) => w === '-c');
    if (cAt >= 0) return rest.slice(cAt + 1).join(' ');
    const script = rest.find((w) => !w.startsWith('-'));
    if (script && isTrackedProjectTest(script, cwd)) return null;
    return script ? readScript(script, cwd) : null;
  }
  if (prog === 'bash' || prog === 'sh' || prog === 'zsh' || prog === 'dash' || prog === 'ksh') {
    const script = rest.find((w) => !w.startsWith('-'));
    if (script && isTrackedProjectTest(script, cwd)) return null;
    return script ? readScript(script, cwd) : null;
  }
  if (prog === 'pwsh' || prog === 'powershell') {
    const fileAt = rest.findIndex((w) => w.toLowerCase() === '-file');
    if (fileAt >= 0) return readScript(rest[fileAt + 1], cwd);
    const cmdAt = rest.findIndex((w) => w.toLowerCase() === '-command');
    return cmdAt >= 0 ? rest.slice(cmdAt + 1).join(' ') : null;
  }
  return null;
}

/**
 * @param {string} prog normalized program name (node, python3, sh, pwsh, …)
 * @param {string[]} words the segment's words
 * @param {number} start index of `prog` in `words`
 * @param {string} cwd the action's working directory
 * @returns {boolean} true when a destructive primitive targets a literal
 *   outside both the project and tmpdir()
 */
export function indirectExecAt(prog, words, start, cwd = process.cwd()) {
  const code = codeFor(prog, words, start, cwd || process.cwd());
  if (!code) return false;
  const hits = [];
  for (const re of DESTRUCTIVE_CODE) {
    const m = re.exec(code);
    if (m) hits.push(m.index);
  }
  if (!hits.length) return false;
  // A dynamic target (process.cwd(), homedir(), a variable) is unprovable
  // statically and stays open. Paths are scanned only inside the destructive
  // call's window: a large script that merely CONTAINS a destructive helper
  // and, elsewhere, a `/home/...` fixture is not evidence that they meet
  // (onboarding.mjs and its test were the measured false positives).
  const outside = (raw) => {
    if (!looksPath(raw) || raw.startsWith('//')) return false;
    const abs = resolve(cwd || process.cwd(), raw.startsWith('~') ? homedir() + raw.slice(1) : raw);
    return !inside(abs, cwd || process.cwd()) && !inside(abs, tmpdir());
  };
  for (const index of hits) {
    const window = code.slice(index, index + 600);
    PATH_ANY.lastIndex = 0;
    let match;
    while ((match = PATH_ANY.exec(window)) !== null) {
      if (outside(match[2] ?? match[3])) return true;
      if (match.index === PATH_ANY.lastIndex) PATH_ANY.lastIndex += 1;
    }
  }
  return false;
}
