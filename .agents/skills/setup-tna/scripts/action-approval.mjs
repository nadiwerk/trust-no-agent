#!/usr/bin/env node
/** One exact command, target and state per approval; raw commands are not stored.
 * Agent-writable .trust is an audit trail, not a cryptographic boundary.
 * Only prepare, record and consume write the store; validation stays pure.
 */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, closeSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// Resolve beside this module: adopters may have no scripts directory, and
// user-level hooks must never prefer a project-controlled executable.
const APPROVAL_CLI = join(dirname(fileURLToPath(import.meta.url)), 'would-deny.mjs');
export function wouldDenyCommand(args = '') {
  return `node ${JSON.stringify(APPROVAL_CLI)}${args ? ` ${args}` : ''}`;
}

export const APPROVAL_MAX_AGE_MS = 10 * 60 * 1000;
const CLOCK_SKEW_MS = 60 * 1000;
const PRUNE_AGE_MS = 24 * 3600 * 1000;
const LOCK_STALE_MS = 30 * 1000;
const ARTIFACT = join('.trust', 'action-approvals.json');
const LOCK = join('.trust', 'action-approvals.lock');

const sha256 = (s) => createHash('sha256').update(String(s)).digest('hex');

/** SHA-256 of the exact command after outer trim. Inner quoting/whitespace is load-bearing. */
export function hashCommand(command) {
  return sha256(String(command ?? '').trim());
}

// Producers and consumers must preserve the canonical key order.
export function computeFingerprint({ hit, commandHash, stateHash, target }) {
  const canonical = JSON.stringify({
    commandHash: String(commandHash),
    hit: String(hit),
    schema: 1,
    stateHash: String(stateHash),
    target: String(target),
  });
  return sha256(canonical).slice(0, 24);
}

// ---- git state probes (all best-effort, never throwing) ----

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

/** Extract the message file argument of `git commit -F <file>` / `--file <file>` / `--file=<file>`. */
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
  // Any short cluster carrying `m` is a message spelling — `-m`, `-am`, `-ma`,
  // and the glued `-m"msg"` form included. `--amend` cannot match: it starts
  // with `--`, and the cluster pattern only accepts a single leading dash.
  return String(command ?? '').split(/\s+/).some((w) => /^-[a-zA-Z]*m/.test(w) || /^--message(?:=|$)/.test(w));
}

// Missing state must deny approval, never fall back to command-only binding.
export function computeStateHash(hit, { command = '', target = '' } = {}) {
  const h = String(hit ?? '').toLowerCase();
  const dir = String(target ?? '');
  const parts = [];

  if (h === 'git commit') {
    // Editor-only commits are refused for approval: the message would be
    // written after approval in an editor the gate cannot see, so no state
    // binding could cover it. Use -m or -F (spec §5).
    const msgFile = commitMessageFile(command);
    if (!msgFile && !hasCommitMessageInline(command)) {
      return { hash: null, reason: 'editor-only commits cannot be approved — use -m or -F so the exact message is bound into the fingerprint' };
    }
    const head = gitOut(dir, ['rev-parse', 'HEAD']); // may be null on an unborn branch — that is a state, not an error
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
    // push/merge/reset/clean/branch/tag delete: HEAD + the full ref picture.
    const head = gitOut(dir, ['rev-parse', 'HEAD']);
    const refs = gitOut(dir, ['show-ref']);
    parts.push(`head:${head === null ? '(unborn)' : head.trim()}`);
    parts.push(`refs:${sha256(refs ?? '(unreadable)')}`);
    return { hash: sha256(parts.join('\n')) };
  }

  if (/^(gh |npm |pnpm |yarn )/.test(h)) {
    // PR/release/publish: git state when in a repo + the package manifest when present.
    const head = gitOut(dir, ['rev-parse', 'HEAD']);
    const refs = gitOut(dir, ['show-ref']);
    parts.push(`head:${head === null ? '(unborn)' : head.trim()}`);
    parts.push(`refs:${sha256(refs ?? '(none)')}`);
    const manifest = fileHash(join(dir, 'package.json'));
    parts.push(`manifest:${manifest ?? '(absent)'}`);
    return { hash: sha256(parts.join('\n')) };
  }

  if (h === 'tna installer') {
    // Install/refresh: the installer script's own bytes + the destination root.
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
    // Writes/deletes whose state is the destination itself: bind the resolved
    // destination spellings. Content pre-hashing is meaningless for a delete
    // target and unbounded for a copy source, so the binding is the exact
    // path set — a changed destination is a changed fingerprint (spec §5).
    parts.push(`command:${hashCommand(command)}`);
    parts.push(`home:${homedir()}`);
    parts.push(`cwd:${dir}`);
    return { hash: sha256(parts.join('\n')) };
  }

  // Unknown future families fail closed: no state binding, no approval.
  return { hash: null, reason: `no state-hash binding implemented for hit "${hit}" — approval refused` };
}

// ---- artifact io: strict schema, atomic writes, pruning ----

const HEX24 = /^[0-9a-f]{24}$/;
// eslint-disable-next-line no-control-regex
const CONTROL_OR_BIDI = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/;

function validEntry(e) {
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

// Both filesystem and in-memory stores must discard malformed entries.
export function sanitizeApprovals(parsed) {
  if (!parsed || parsed.schema !== 1 || typeof parsed.requests !== 'object' || parsed.requests === null) {
    return { schema: 1, requests: {} };
  }
  const requests = {};
  for (const [key, entry] of Object.entries(parsed.requests)) {
    if (!HEX24.test(key)) continue;
    if (validEntry(entry)) requests[key] = entry;
  }
  return { schema: 1, requests };
}

/** Strict read: malformed file or any malformed entry reads as no approval — never a partial trust. */
export function readApprovals(root) {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(join(String(root), ARTIFACT), 'utf8'));
  } catch {
    return { schema: 1, requests: {} };
  }
  return sanitizeApprovals(parsed);
}

function writeApprovals(root, data, now = new Date()) {
  // Prune on write: expired or consumed records older than 24h drop out.
  const cutoff = now.getTime() - PRUNE_AGE_MS;
  for (const [key, e] of Object.entries(data.requests)) {
    const staleAt = e.status === 'consumed' && e.consumedAt ? Date.parse(e.consumedAt) : Date.parse(e.expiresAt);
    if (!Number.isNaN(staleAt) && staleAt < cutoff) delete data.requests[key];
  }
  const dir = join(String(root), '.trust');
  mkdirSync(dir, { recursive: true });
  const final = join(dir, 'action-approvals.json');
  const tmpPath = `${final}.tmp-${process.pid}`;
  writeFileSync(tmpPath, JSON.stringify(data, null, 2) + '\n');
  renameSync(tmpPath, final); // atomic on posix and Windows within one volume
}

function sleepSync(ms) {
  const sab = new SharedArrayBuffer(4);
  const ia = new Int32Array(sab);
  Atomics.wait(ia, 0, 0, ms);
}

// Serialize one-shot consumers; recover abandoned locks after 30 seconds.
function acquireLock(root) {
  mkdirSync(join(String(root), '.trust'), { recursive: true }); // the lock lives inside .trust — first use must create it
  const path = join(String(root), LOCK);
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      const fd = openSync(path, 'wx');
      return fd;
    } catch {
      try {
        if (Date.now() - statSync(path).mtimeMs > LOCK_STALE_MS) rmSync(path, { force: true });
      } catch { /* lock vanished or unreadable — retry */ }
      sleepSync(25);
    }
  }
  return null;
}

function releaseLock(fd, root) {
  try { if (fd !== null) closeSync(fd); } catch { /* best effort */ }
  try { rmSync(join(String(root), LOCK), { force: true }); } catch { /* best effort */ }
}

// Only preparation creates entries; plain dry runs never write.
export function prepareApproval({ hit, command, target, now = new Date(), displayCommand = command }) {
  if (!hit || !target) return { ok: false, reason: 'prepare requires the classified hit and the resolved target' };
  const normTarget = resolve(String(target));
  if (CONTROL_OR_BIDI.test(normTarget)) return { ok: false, reason: 'target contains control or bidi characters — refused before any output' };
  const state = computeStateHash(hit, { command, target: normTarget });
  if (!state.hash) return { ok: false, reason: state.reason ?? 'state hash could not be computed' };
  const commandHash = hashCommand(command);
  const fingerprint = computeFingerprint({ hit, commandHash, stateHash: state.hash, target: normTarget });
  const createdAt = now;
  const expiresAt = new Date(now.getTime() + APPROVAL_MAX_AGE_MS);
  const proposal = `Setujui ${JSON.stringify(displayCommand)} di ${JSON.stringify(normTarget)} sebelum ${expiresAt.toISOString()}?`;
  const entry = {
    proposalHash: hashCommand(proposal),
    fingerprint,
    hit: String(hit),
    target: normTarget,
    commandHash,
    stateHash: state.hash,
    createdAt: createdAt.toISOString(),
    expiresAt: expiresAt.toISOString(),
    status: 'pending',
    approvedAt: null,
    approvedVia: null,
    consumedAt: null,
  };
  const fd = acquireLock(normTarget);
  if (fd === null) return { ok: false, reason: 'approval store is locked by another process — try again' };
  try {
    const data = readApprovals(normTarget);
    data.requests[fingerprint] = entry;
    writeApprovals(normTarget, data, now);
  } finally {
    releaseLock(fd, normTarget);
  }
  return { ok: true, fingerprint, expiresAt: expiresAt.toISOString(), target: normTarget, proposal };
}

// Prompt and manual approvals share the same locked pending-to-approved transition.
export function recordApproval(fingerprint, { root, now = new Date(), via = 'manual', offer, proposal } = {}) {
  if (!HEX24.test(String(fingerprint ?? ''))) return { ok: false, reason: 'fingerprint must be 24 lowercase hex chars' };
  const normRoot = resolve(String(root));
  const fd = acquireLock(normRoot);
  if (fd === null) return { ok: false, reason: 'approval store is locked by another process — try again' };
  try {
    const data = readApprovals(normRoot);
    const entry = data.requests[fingerprint];
    if (!entry) return { ok: false, reason: 'no pending request with that fingerprint in this target' };
    const temporal = temporalValidity(entry, now);
    if (!temporal.ok) return { ok: false, reason: temporal.reason };
    if (entry.status !== 'pending') return { ok: false, reason: `request is already ${entry.status}` };
    if (offer) {
      const pending = Object.values(data.requests).filter(e => e.status === 'pending' && temporalValidity(e, now).ok);
      if (pending.length !== 1 || entry.target !== normRoot || entry.fingerprint !== fingerprint ||
          offer !== approvalOffer(entry.hit, fingerprint, entry.expiresAt)) {
        return { ok: false, reason: 'ambiguous or outdated offer; ask for one fresh proposal' };
      }
    }
    // Recheck under the lock: re-preparing the same command reuses its fingerprint.
    if (proposal !== undefined && entry.proposalHash !== hashCommand(proposal))
      return { ok: false, reason: 'proposal changed; request fresh consent' };
    entry.status = 'approved';
    entry.approvedAt = now.toISOString();
    entry.approvedVia = via;
    writeApprovals(normRoot, data, now);
    return { ok: true, fingerprint };
  } finally {
    releaseLock(fd, normRoot);
  }
}

export function approvalOffer(hit, fingerprint, expiresAt) {
  const verb = new Map([['git commit', 'commit'], ['git push', 'push'], ['gh pr merge', 'merge'],
    ['npm publish', 'publish'], ['pnpm publish', 'publish'], ['yarn npm publish', 'publish']]).get(hit);
  return verb ? `TNA-NEXT ${verb} ${fingerprint} ${expiresAt}` : null;
}

function temporalValidity(entry, now) {
  const created = Date.parse(entry.createdAt);
  const expires = Date.parse(entry.expiresAt);
  const t = now.getTime();
  if (created - CLOCK_SKEW_MS > t) return { ok: false, reason: 'approval is future-dated beyond clock skew — rejected' };
  if (expires <= t) return { ok: false, reason: 'approval expired (10-minute TTL)' };
  return { ok: true };
}

// Recomputing the fingerprint invalidates command and state drift without mutation.
export function validateApproval({ hit, command, target, now = new Date() }) {
  return validateIn(readApprovals(resolve(String(target ?? ''))), { hit, command, target, now });
}

// V2 uses ctx.storage on hosts that discard hook filesystem writes.
export function validateIn(data, { hit, command, target, now = new Date() }) {
  if (!hit || !target) return { valid: false, reason: 'missing hit or target' };
  const normTarget = resolve(String(target));
  const state = computeStateHash(hit, { command, target: normTarget });
  if (!state.hash) return { valid: false, reason: state.reason ?? 'state hash could not be computed' };
  const fingerprint = computeFingerprint({ hit, commandHash: hashCommand(command), stateHash: state.hash, target: normTarget });
  const entry = data?.requests?.[fingerprint];
  if (!entry) return { valid: false, fingerprint, reason: 'no approval matches this exact action and state — run --prepare-approval again' };
  if (entry.status === 'consumed') return { valid: false, fingerprint, reason: 'approval already consumed (one-shot) — re-prepare for a new attempt' };
  if (entry.status !== 'approved') return { valid: false, fingerprint, reason: `approval is ${entry.status} — show the exact proposal and ask the owner to reply “approve”` };
  const temporal = temporalValidity(entry, now);
  if (!temporal.ok) return { valid: false, fingerprint, reason: temporal.reason };
  return { valid: true, fingerprint };
}

// Burn before execution, even if the action subsequently fails.
export function consumeApproval({ fingerprint, root, now = new Date() }) {
  if (!HEX24.test(String(fingerprint ?? ''))) return { ok: false, reason: 'fingerprint must be 24 lowercase hex chars' };
  const normRoot = resolve(String(root));
  const fd = acquireLock(normRoot);
  if (fd === null) return { ok: false, reason: 'approval store is locked by another process' };
  try {
    const data = readApprovals(normRoot);
    const r = consumeIn(data, { fingerprint, now });
    if (r.ok) writeApprovals(normRoot, data, now);
    return r;
  } finally {
    releaseLock(fd, normRoot);
  }
}

/** Consume against an in-memory artifact (ticket 04): flips status under the caller's serialization. */
export function consumeIn(data, { fingerprint, now = new Date() }) {
  if (!HEX24.test(String(fingerprint ?? ''))) return { ok: false, reason: 'fingerprint must be 24 lowercase hex chars' };
  const entry = data?.requests?.[fingerprint];
  if (!entry) return { ok: false, reason: 'no such approval' };
  if (entry.status !== 'approved') return { ok: false, reason: `cannot consume a ${entry.status} approval` };
  entry.status = 'consumed';
  entry.consumedAt = now.toISOString();
  return { ok: true };
}
