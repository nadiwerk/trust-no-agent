#!/usr/bin/env node
/**
 * byte-verification — position-independent byte-currency proof (v1.1.4 T-A).
 *
 * The tree-comparison verifier (shippedTreeState) is architecturally impossible
 * in every real adopter position: either no canonical payload sits beside the
 * inspector (user-runtime copies), or the inspector IS the installed tree and
 * the self-referential guard correctly refuses. Measured 2026-12-15: claude
 * verifies only from positions no adopter occupies; opencode never verifies.
 *
 * This store breaks the impasse by separating the verification moment from the
 * inspection moment. When the installer/refresh runs it holds canonical bytes
 * in hand — verification there is direct measurement. It records a per-file
 * manifest of the verified payload. Later, a doctor at ANY position recomputes
 * the same per-file hashes and compares against the record: a match proves the
 * bytes are exactly the bytes that were verified canonical, no canonical tree
 * required. The verdict always names its proof source — a record is evidence
 * with a chain of custody, never a bare claim.
 *
 * Per-file manifests (not whole-tree hashes) match shippedTreeState semantics:
 * files a harness adds to its own plugin directory later do not fabricate
 * drift — only changes to payload files count.
 *
 * Threat-model note, consistent with the ownership registry: this is drift and
 * staleness detection, not a security boundary. The store is machine-local
 * user state; it never ships in the payload.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export function byteVerificationPath(home = homedir()) {
  return join(home, '.tna', 'byte-verification.json');
}

export function emptyVerificationStore() {
  return { schema: 1, records: {} };
}

export function readVerificationStore({ home = homedir() } = {}) {
  const path = byteVerificationPath(home);
  if (!existsSync(path)) return { path, existed: false, store: emptyVerificationStore(), error: null };
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || typeof parsed.records !== 'object' || parsed.records === null) {
      return { path, existed: true, store: null, error: `malformed byte-verification record: ${path}` };
    }
    return { path, existed: true, store: parsed, error: null };
  } catch {
    return { path, existed: true, store: null, error: `malformed byte-verification record: ${path}` };
  }
}

function fileSha256(path) {
  try { return createHash('sha256').update(readFileSync(path)).digest('hex'); } catch { return ''; }
}

function walkFiles(root, prefix = '') {
  const out = [];
  let entries = [];
  try { entries = readdirSync(root, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)); } catch { return out; }
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...walkFiles(join(root, entry.name), rel));
    else if (entry.isFile()) out.push(rel);
  }
  return out;
}

/** The per-file manifest of a payload tree: relpath → sha256. */
export function payloadManifest(root) {
  const files = {};
  for (const rel of walkFiles(root)) {
    files[rel] = fileSha256(join(root, ...rel.split('/')));
  }
  return files;
}

/**
 * Direct per-file comparison of an installed payload against canonical bytes
 * in hand — the verification-moment measurement. Files the harness added to
 * its own plugin directory are ignored by construction (the canonical file
 * list bounds what counts), matching shippedTreeState semantics exactly.
 */
function applyPathRemap(rel, pathRemap) {
  for (const [from, to] of pathRemap) {
    if (rel === from || rel.startsWith(`${from}/`)) return `${to}${rel.slice(from.length)}`;
  }
  return rel;
}

export function comparePayloadToCanonical(canonicalRoot, installedRoot, { pathRemap = [] } = {}) {
  const missing = [];
  const drifted = [];
  const files = walkFiles(canonicalRoot);
  if (!files.length) return { match: false, missing: [], drifted: [], empty: true };
  for (const rel of files) {
    const installedFile = join(installedRoot, ...applyPathRemap(rel, pathRemap).split('/'));
    if (!existsSync(installedFile)) { missing.push(rel); continue; }
    if (fileSha256(installedFile) !== fileSha256(join(canonicalRoot, ...rel.split('/')))) drifted.push(rel);
  }
  return { match: missing.length === 0 && drifted.length === 0, missing, drifted, empty: false };
}

/**
 * Record a verification moment: the payload at installedRoot was compared
 * against canonical bytes in hand and matched exactly. The record carries the
 * canonical file manifest, the verification time, and the installer version —
 * the chain of custody a later inspection cites as its proof source.
 */
export function writeVerificationRecord({ home = homedir(), installedRoot, canonicalRoot = null, version, verifiedAt = new Date().toISOString(), pathRemap = [] }) {
  const { store, error } = readVerificationStore({ home });
  if (!store) return { written: false, reason: error };
  // The manifest is the canonical file list with canonical hashes — at the
  // verification moment installed bytes were proven equal per file, so these
  // are the installed bytes too. Building from canonical (never by walking the
  // installed tree) keeps foreign files a harness adds to its own plugin
  // directory out of the record — they must never become expected bytes.
  const manifest = payloadManifest(canonicalRoot || installedRoot);
  if (!Object.keys(manifest).length) return { written: false, reason: `nothing to record — no files at ${canonicalRoot || installedRoot}` };
  store.records[installedRoot] = { files: manifest, verifiedAt, version, pathRemap };
  const path = byteVerificationPath(home);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(store, null, 2) + '\n');
  return { written: true, path, files: Object.keys(manifest).length };
}

/**
 * Verify an installed payload against its recorded verification moment.
 * active — every manifest file still hashes to the recorded bytes.
 * missing/drift — a payload file is absent or changed since the moment.
 * unverified — no record exists for this path, or the store cannot be read.
 */
export function verifyAgainstRecord(installedRoot, { home = homedir() } = {}) {
  if (!existsSync(installedRoot)) {
    return { state: 'missing', reason: `installed payload is absent at ${installedRoot}` };
  }
  const { store, error } = readVerificationStore({ home });
  if (!store) return { state: 'unverified', reason: `byte-currency proof impossible — ${error}` };
  const record = store.records[installedRoot];
  if (!record) {
    return { state: 'unverified', reason: 'no verification moment is recorded for this payload — run the installer refresh so byte currency is measured with canonical bytes in hand' };
  }
  const missing = [];
  const drifted = [];
  const remap = Array.isArray(record.pathRemap) ? record.pathRemap : [];
  for (const [rel, sha] of Object.entries(record.files)) {
    const file = join(installedRoot, ...applyPathRemap(rel, remap).split('/'));
    if (!existsSync(file)) { missing.push(rel); continue; }
    if (fileSha256(file) !== sha) drifted.push(rel);
  }
  const few = (items) => `${items.slice(0, 3).join(', ')}${items.length > 3 ? ', …' : ''}`;
  if (missing.length) return { state: 'missing', reason: `installed payload is incomplete — missing ${few(missing)} (record verified ${record.verifiedAt})` };
  if (drifted.length) return { state: 'drift', reason: `payload bytes changed since the verification moment (${record.verifiedAt}) — ${few(drifted)} — re-run the installer refresh to re-verify` };
  return { state: 'current', reason: `payload matches the bytes verified canonical at ${record.verifiedAt} by installer ${record.version}` };
}
