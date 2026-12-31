/**
 * evidence-binding — bind recorded test evidence to the content fingerprint of
 * the worktree instead of a wall-clock window.
 *
 * Time alone is the wrong axis: unchanged code should keep its green evidence
 * past 30 minutes, and edited code should lose it immediately. The fingerprint
 * hashes the changed/untracked worktree files (git) or every non-state file
 * (non-git). A recorded HEAD sha, when present, also invalidates evidence after
 * a commit moves the branch.
 *
 * Zero dependencies (node builtins only).
 */
import { readFileSync, readdirSync, lstatSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { join, relative, resolve } from 'node:path';

const SKIP_DIRS = new Set(['.trust', '.git', 'node_modules']);

function hashFile(h, rel, abs) {
  h.update(`\0${rel}\0`);
  try {
    h.update(readFileSync(abs));
  } catch {
    h.update('<unreadable>');
  }
}

function git(args, cwd) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', timeout: 10000 });
  return { ok: r.status === 0, out: (r.stdout ?? '').trim() };
}

function gitFingerprint(dir) {
  const inside = git(['rev-parse', '--is-inside-work-tree'], dir);
  if (!inside.ok || inside.out !== 'true') return null;
  const head = git(['rev-parse', '--verify', 'HEAD'], dir);
  const status = spawnSync('git', ['status', '--porcelain=v1', '-z', '--untracked-files=all'], {
    cwd: dir, encoding: 'utf8', timeout: 10000,
  });
  if (status.status !== 0) return null;
  const entries = [];
  const tokens = String(status.stdout ?? '').split('\0');
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (!tok) continue;
    const path = tok.slice(3);
    if (!path) continue;
    entries.push(path);
    if (tok[0] === 'R' || tok[0] === 'C') {
      const orig = tokens[i + 1];
      if (orig) { entries.push(orig); i++; }
    }
  }
  const normalized = [...new Set(entries.map((p) => p.replace(/\\/g, '/')))].sort();
  const h = createHash('sha256');
  for (const rel of normalized) {
    if (rel.startsWith('.trust/') || rel === '.trust') continue;
    hashFile(h, rel, join(dir, rel));
  }
  return { hash: h.digest('hex'), head: head.ok && head.out ? head.out : null };
}

function walk(dir, root, out) {
  let names;
  try { names = readdirSync(dir); } catch { return; }
  for (const name of names.sort()) {
    if (SKIP_DIRS.has(name)) continue;
    const abs = join(dir, name);
    let st;
    try { st = lstatSync(abs); } catch { continue; }
    if (st.isDirectory()) walk(abs, root, out);
    else if (st.isFile()) out.push(relative(root, abs).replace(/\\/g, '/'));
  }
}

function plainFingerprint(dir) {
  const files = [];
  walk(dir, dir, files);
  files.sort();
  const h = createHash('sha256');
  for (const rel of files) hashFile(h, rel, join(dir, rel));
  return { hash: h.digest('hex'), head: null };
}

/**
 * @returns {{hash: string, head: string|null}} content fingerprint of `dir`'s
 * worktree (state under `.trust` excluded).
 */
export function treeFingerprint(dir) {
  const root = String(dir ?? '');
  if (!root || !existsSync(root)) return { hash: 'missing', head: null };
  const resolved = resolve(root);
  try {
    return gitFingerprint(resolved) ?? plainFingerprint(resolved);
  } catch {
    return { hash: 'unreadable', head: null };
  }
}

/**
 * Is recorded evidence still valid for the current worktree?
 * Only a content-bound fingerprint can open the gate: a state without a
 * sha256 `treeHash` is rejected even when its timestamp is recent. A bound
 * state ignores age entirely and stales the moment the worktree changes.
 */
export function evidenceStatus(state, dir) {
  if (!state || state.testPassFresh !== true) return { fresh: false, stale: false };
  if (typeof state.treeHash !== 'string' || !/^[a-f0-9]{64}$/.test(state.treeHash)) {
    return { fresh: false, stale: true, reason: 'unbound-evidence' };
  }
  const current = treeFingerprint(dir);
  if (!current.hash || current.hash === 'missing' || current.hash === 'unreadable' || current.hash !== state.treeHash) {
    return { fresh: false, stale: true, reason: 'content-changed' };
  }
  if (typeof state.headSha === 'string' && state.headSha) {
    if (!current.head || current.head !== state.headSha) {
      return { fresh: false, stale: true, reason: 'head-changed' };
    }
  }
  return { fresh: true, stale: false };
}

/** Fields to add when recording evidence in `dir`. */
export function bindingFields(dir) {
  const fp = treeFingerprint(dir);
  return fp.head ? { treeHash: fp.hash, headSha: fp.head } : { treeHash: fp.hash };
}
