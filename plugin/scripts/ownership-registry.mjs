#!/usr/bin/env node
/**
 * Shared ownership-registry read/parse/serialize plus the audit/prune
 * lifecycle. Extracted from onboarding.mjs (2026-12-12) because the install
 * file was at its budget ceiling and the registry now has a second public
 * surface: read-only audit and explicit dead-owner pruning.
 *
 * The registry is private state (~/.tna/ownership.json). A claim is an owner
 * path plus the resource hash it installed. Pruning removes CLAIMS only; it
 * never deletes the shared file or another project's live claim.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { terminalSafeText } from './live-host-proof.mjs';

export function dirResourceKey(path) {
  return `dir:${normalizePathKey(path)}`;
}

export function fileResourceKey(path) {
  return `file:${normalizePathKey(path)}`;
}

export function normalizePathKey(path) {
  return resolve(String(path)).replace(/\\/g, '/');
}

function fileHash(path) {
  try { return createHash('sha256').update(readFileSync(path)).digest('hex'); } catch { return ''; }
}

/** Canonical tree hash for directory resources — the installer, the wiring
 * planners, and the audit all reason about the same bytes through this one
 * implementation, so the algorithms can never drift apart. */
export function dirHash(root) {
  const h = createHash('sha256');
  const walk = (dir, prefix) => {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const p = join(dir, entry.name);
      if (entry.isDirectory()) walk(p, `${prefix}${entry.name}/`);
      else if (entry.isFile()) { h.update(prefix + entry.name); h.update(readFileSync(p)); }
    }
  };
  try { walk(root, ''); return h.digest('hex'); } catch { return ''; }
}

export function ownershipRegistryPath(home = homedir()) {
  return join(home, '.tna', 'ownership.json');
}

export function emptyOwnershipRegistry() {
  return { schema: 1, resources: {} };
}

export function parseOwnershipRegistry(text) {
  let obj;
  try { obj = JSON.parse(String(text || '')); } catch { return null; }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj) || obj.schema !== 1) return null;
  if (!obj.resources || typeof obj.resources !== 'object' || Array.isArray(obj.resources)) return null;
  const resources = {};
  for (const [key, value] of Object.entries(obj.resources)) {
    if (!key || typeof key !== 'string' || !value || typeof value !== 'object' || Array.isArray(value)) return null;
    const owners = value.owners;
    if (!Array.isArray(owners) || owners.length === 0 || owners.some((owner) => typeof owner !== 'string' || !owner)) return null;
    if (new Set(owners).size !== owners.length) return null;
    if (key.startsWith('file:')) {
      if (value.kind !== 'file' || typeof value.hash !== 'string' || !/^[0-9a-f]{64}$/.test(value.hash)) return null;
      resources[key] = { kind: 'file', owners: [...owners], hash: value.hash };
      continue;
    }
    if (key.startsWith('dir:')) {
      if (value.kind !== 'dir' || typeof value.hash !== 'string' || !/^[0-9a-f]{64}$/.test(value.hash)) return null;
      resources[key] = { kind: 'dir', owners: [...owners], hash: value.hash };
      continue;
    }
    if (key.startsWith('config:')) {
      if (value.kind !== 'config' || typeof value.harness !== 'string' || !value.harness || typeof value.file !== 'string' || !value.file) return null;
      const entries = {};
      if (value.entries !== undefined) {
        if (!value.entries || typeof value.entries !== 'object' || Array.isArray(value.entries)) return null;
        for (const [eid, eowners] of Object.entries(value.entries)) {
          if (!eid || !Array.isArray(eowners) || eowners.length === 0
            || eowners.some((o) => typeof o !== 'string' || !o) || new Set(eowners).size !== eowners.length) return null;
          entries[eid] = [...eowners];
        }
      }
      resources[key] = { kind: 'config', owners: [...owners], harness: value.harness, file: value.file, entries };
      continue;
    }
    return null;
  }
  return { schema: 1, resources };
}

export function readOwnershipRegistry({ home = homedir() } = {}) {
  const path = ownershipRegistryPath(home);
  if (!existsSync(path)) return { path, existed: false, registry: emptyOwnershipRegistry(), error: null };
  let parsed = null;
  try { parsed = parseOwnershipRegistry(readFileSync(path, 'utf8')); } catch { parsed = null; }
  if (!parsed) return { path, existed: true, registry: null, error: `malformed shared ownership record: ${path}` };
  return { path, existed: true, registry: parsed, error: null };
}

export function serializeOwnershipRegistry(registry) {
  const resources = {};
  for (const key of Object.keys(registry.resources).sort()) {
    const resource = registry.resources[key];
    const owners = [...resource.owners].sort();
    if (resource.kind === 'config') {
      const entryClaims = {};
      for (const eid of Object.keys(resource.entries || {}).sort()) {
        entryClaims[eid] = [...resource.entries[eid]].sort();
      }
      resources[key] = { kind: 'config', owners, harness: resource.harness, file: resource.file };
      if (Object.keys(entryClaims).length) resources[key].entries = entryClaims;
    } else {
      resources[key] = { kind: resource.kind, owners, hash: resource.hash };
    }
  }
  return JSON.stringify({ schema: 1, resources }, null, 2) + '\n';
}

/** Read-only inventory. Dead = the owner path no longer exists on disk. */
export function auditOwnershipRegistry({ home = homedir() } = {}) {
  const state = readOwnershipRegistry({ home });
  if (state.error) return { path: state.path, existed: state.existed, error: state.error };
  const owners = new Map();
  const touch = (owner) => {
    if (!owners.has(owner)) owners.set(owner, { path: owner, live: existsSync(owner), resources: new Set() });
    return owners.get(owner);
  };
  let ownerRefs = 0;
  const resources = [];
  for (const [key, resource] of Object.entries(state.registry.resources)) {
    const entryOwners = [];
    for (const owner of resource.owners) {
      ownerRefs++;
      touch(owner).resources.add(key);
    }
    if (resource.kind === 'config') {
      for (const [eid, claims] of Object.entries(resource.entries || {})) {
        for (const owner of claims) {
          ownerRefs++;
          touch(owner).resources.add(`${key}#${eid}`);
          entryOwners.push({ entry: eid, owner });
        }
      }
    }
    const row = { key, kind: resource.kind, owners: resource.owners, entryOwners };
    // Drift visibility (v1.1.2 T03): a recorded installer-owned hash that no
    // longer matches the live bytes is the trapped state refresh repairs —
    // the audit names it with its repair path instead of leaving it silent.
    if (resource.kind === 'file' || resource.kind === 'dir') {
      const livePath = key.slice(key.indexOf(':') + 1);
      const liveHash = resource.kind === 'file' ? fileHash(livePath) : dirHash(livePath);
      row.liveHash = liveHash;
      row.recordedHash = resource.hash;
      row.missing = !liveHash;
      row.drifted = Boolean(liveHash) && liveHash !== resource.hash;
    }
    resources.push(row);
  }
  const all = [...owners.values()].sort((a, b) => a.path.localeCompare(b.path));
  const dead = all.filter((o) => !o.live);
  const live = all.filter((o) => o.live);
  return {
    path: state.path,
    existed: state.existed,
    totals: { resources: resources.length, ownerRefs, liveOwners: live.length, deadOwners: dead.length },
    liveOwners: live.map((o) => o.path),
    deadOwners: dead.map((o) => o.path),
    resources,
  };
}

/**
 * Remove one exact owner's claims. Refuses a live path. `apply:false` is a
 * dry-run. Deleting the last claim removes the registry entry, never the
 * shared file on disk.
 */
export function pruneOwnershipOwner({ owner, home = homedir(), apply = false } = {}) {
  if (typeof owner !== 'string' || !owner.trim()) throw new Error('prune-owner requires a non-empty owner path');
  const normalized = normalizePathKey(owner);
  if (existsSync(normalized)) throw new Error(`owner path still exists (live project): ${normalized}`);
  const state = readOwnershipRegistry({ home });
  if (state.error) throw new Error(state.error);
  const registry = state.registry;
  const changedResources = [];
  for (const [key, resource] of Object.entries(registry.resources)) {
    const hadOwner = resource.owners.includes(normalized);
    const entryHits = resource.kind === 'config'
      ? Object.keys(resource.entries || {}).filter((eid) => resource.entries[eid].includes(normalized))
      : [];
    if (!hadOwner && entryHits.length === 0) continue;
    const record = { key, removedOwner: hadOwner, removedEntries: entryHits, deleted: false, remainingOwners: resource.owners.length };
    if (apply) {
      resource.owners = resource.owners.filter((o) => o !== normalized);
      for (const eid of entryHits) {
        const left = resource.entries[eid].filter((o) => o !== normalized);
        if (left.length) resource.entries[eid] = left;
        else delete resource.entries[eid];
      }
      if (resource.owners.length === 0) {
        delete registry.resources[key];
        record.deleted = true;
      }
      record.remainingOwners = resource.owners.length;
    }
    changedResources.push(record);
  }
  const changed = changedResources.length > 0;
  if (apply && changed) writeFileSync(state.path, serializeOwnershipRegistry(registry));
  return { path: state.path, owner: normalized, changed, applied: apply, resources: changedResources };
}

/** CLI surface for --ownership-audit / --prune-owner. Returns an exit code. */
export function runOwnershipCli(args, { home = homedir() } = {}) {
  const json = args.includes('--json');
  if (args.includes('--ownership-audit')) {
    const audit = auditOwnershipRegistry({ home });
    if (audit.error) {
      console.error(terminalSafeText(audit.error));
      return 1;
    }
    if (json) {
      console.log(JSON.stringify(audit, null, 2));
      return 0;
    }
    console.log(`Ownership audit: ${terminalSafeText(audit.path)}`);
    console.log(`  resources: ${audit.totals.resources}`);
    console.log(`  owner refs: ${audit.totals.ownerRefs} (live ${audit.totals.liveOwners}, dead ${audit.totals.deadOwners})`);
    const drifted = audit.resources.filter((r) => r.drifted);
    const missing = audit.resources.filter((r) => r.missing);
    if (drifted.length) {
      console.log(`  drifted recorded hashes: ${drifted.length} (live bytes differ from the installer-owned record)`);
      for (const r of drifted.slice(0, 10)) console.log(`    - ${terminalSafeText(r.key)}`);
      if (drifted.length > 10) console.log(`    ... ${drifted.length - 10} more`);
      console.log('  Drift is either a deliberate customization or a stale record from manual repair —');
      console.log('  re-run node scripts/onboarding.mjs --refresh in an owning project: canonical bytes are');
      console.log('  re-registered (the record heals), unmodified recorded bytes are refreshed, genuine');
      console.log('  customization is preserved untouched.');
    }
    if (missing.length) {
      console.log(`  missing on disk: ${missing.length} (the recorded resource no longer exists)`);
      for (const r of missing.slice(0, 10)) console.log(`    - ${terminalSafeText(r.key)}`);
    }
    if (!audit.deadOwners.length) {
      console.log('  dead owners: none');
      console.log(drifted.length || missing.length
        ? '  Next: re-run --refresh in the owning project to repair drifted records (see above).'
        : '  Next: none.');
      return 0;
    }
    console.log('  dead owners:');
    for (const owner of audit.deadOwners.slice(0, 20)) console.log(`    - ${terminalSafeText(owner)}`);
    if (audit.deadOwners.length > 20) console.log(`    ... ${audit.deadOwners.length - 20} more`);
    console.log('  Next: node scripts/onboarding.mjs --prune-owner <dead-path> (dry-run; add --apply to write).');
    return 0;
  }

  const idx = args.indexOf('--prune-owner');
  const owner = idx + 1 < args.length ? args[idx + 1] : '';
  const apply = args.includes('--apply');
  try {
    const result = pruneOwnershipOwner({ owner, home, apply });
    if (json) {
      console.log(JSON.stringify(result, null, 2));
      return 0;
    }
    console.log(`Ownership prune${apply ? '' : ' (dry-run)'}: ${terminalSafeText(result.owner)}`);
    console.log(`  claims ${apply ? 'changed' : 'that would change'}: ${result.resources.length}`);
    for (const r of result.resources.slice(0, 20)) {
      const bits = [];
      if (r.removedOwner) bits.push('resource owner');
      if (r.removedEntries.length) bits.push(`entries: ${r.removedEntries.join(', ')}`);
      console.log(`    - ${terminalSafeText(r.key)} (${bits.join('; ')})${r.deleted ? ' — claim removed' : ''}`);
    }
    if (result.resources.length > 20) console.log(`    ... ${result.resources.length - 20} more`);
    if (!apply && result.changed) console.log('  Next: re-run with --apply to write the registry.');
    else if (apply) console.log('  Next: none.');
    else console.log('  Next: no matching claims.');
    return 0;
  } catch (e) {
    console.error(terminalSafeText(`Ownership prune refused: ${e && e.message ? e.message : e}`));
    return 1;
  }
}
