#!/usr/bin/env node
/**
 * tna-store — the evidence store behind the opencode V2 veto (ticket 08,
 * storage redesign).
 *
 * Why this exists: a V2 `execute.before` hook can throw (deny works live)
 * but its filesystem writes vanish — proven 2026-10-12 (probe-4/5/6 denied,
 * `.trust/` never appeared in the live dir, not even from a probe writing
 * directly). The only durable write the V2 docs offer a plugin is
 * `ctx.storage` (durable JSON scoped to the plugin). So:
 *
 *   - READS prefer the project's `.trust/` FS copy (doctor + audit read the
 *     FS; an out-of-hook sync may place it there), falling back to storage.
 *   - WRITES go to storage ALWAYS. Nothing in a hook path touches the FS.
 *
 * Absent/corrupt everywhere reads as testPassFresh:false — no evidence means
 * deny for irreversible actions, never silent allow. Every failure degrades
 * to deny-safe defaults and never throws (a store that breaks the veto it
 * feeds is worse than no store).
 *
 * Zero dependencies (node builtins only). Tested fail-first by
 * tna-store.test.mjs.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { bindingFields, evidenceStatus } from './evidence-binding.mjs';

const STATE_FILE = 'tna-gate-state.json';
const STATE_KEY = 'tna-gate-state';
const LOG_KEY = 'tna-gate-log';

const noEvidence = () => ({ testPassFresh: false });

function validState(s, fsDir) {
  if (!s || typeof s !== 'object' || typeof s.testPassFresh !== 'boolean') return null;
  if (s.testPassFresh === true) {
    // Same content-bound rule as the canonical hook: no treeHash, no evidence.
    const st = evidenceStatus(s, fsDir || '');
    if (!st.fresh) return { ...s, testPassFresh: false, stale: true };
  }
  return s;
}

/**
 * @param {{fsDir?: string, storage?: {get(k:string):Promise<any>, set(k:string,v:any):Promise<void>}}} backends
 */
export function makeStore({ fsDir = '', storage = null } = {}) {
  async function readState() {
    if (fsDir) {
      try {
        const s = validState(JSON.parse(readFileSync(join(String(fsDir), '.trust', STATE_FILE), 'utf8')), fsDir);
        if (s) return s;
      } catch {
        /* FS copy absent/corrupt — fall through to storage */
      }
    }
    if (storage) {
      try {
        const s = validState(await storage.get(STATE_KEY), fsDir);
        if (s) return s;
      } catch {
        /* unreadable storage is not evidence */
      }
    }
    return noEvidence();
  }

  async function writeState(state) {
    // Stable-line reality (F9 port, 2026-12-15): plugins run IN-PROCESS with
    // full node access — FS writes persist (the vanish finding belonged to
    // the beta build's sandboxed hooks, and ctx.storage does not exist on
    // the stable line at all). FS is the canonical copy every other harness
    // and doctor read; storage remains preferred when present (beta-shaped
    // hosts), FS is the fallback — never silently nowhere.
    let stamped = { ...state, updatedAt: new Date().toISOString() };
    if (state?.testPassFresh === true && !state.treeHash) {
      const fields = fsDir ? bindingFields(fsDir) : {};
      stamped = /^[a-f0-9]{64}$/.test(String(fields.treeHash ?? ''))
        ? { ...stamped, ...fields }
        : { ...stamped, testPassFresh: false, stale: true };
    }
    if (storage) {
      try {
        await storage.set(STATE_KEY, stamped);
        return true;
      } catch {
        /* storage write failed — try the FS copy below */
      }
    }
    if (fsDir) {
      try {
        const dir = join(String(fsDir), '.trust');
        mkdirSync(dir, { recursive: true });
        const final = join(dir, STATE_FILE);
        const tmp = `${final}.tmp-${process.pid}`;
        writeFileSync(tmp, JSON.stringify(stamped, null, 2) + '\n');
        renameSync(tmp, final);
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }

  async function logVeto({ tool = '', command = '', harness = 'opencode-v2', reason = '', category = '' } = {}) {
    const entry = { ts: new Date().toISOString(), harness, tool, command, reason, category };
    if (storage) {
      try {
        const log = (await storage.get(LOG_KEY)) || [];
        await storage.set(LOG_KEY, [...log, entry]);
        return true;
      } catch {
        /* fall through to the FS mirror */
      }
    }
    if (fsDir) {
      try {
        const dir = join(String(fsDir), '.trust');
        mkdirSync(dir, { recursive: true });
        const final = join(dir, 'tna-gate-log.jsonl');
        writeFileSync(final, JSON.stringify(entry) + '\n', { flag: 'a' });
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }

  return { readState, writeState, logVeto };
}
