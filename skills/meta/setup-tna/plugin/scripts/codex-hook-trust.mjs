#!/usr/bin/env node
/**
 * Codex hook-trust writing (F6): the bundle content fingerprint and the
 * idempotent config.toml trust writer. Split from codex-readiness.mjs — the
 * read side grades, this side writes; one coherent owner per side, and the
 * writer must ship in payloads without the TOML evidence parser. Zero
 * dependencies beyond node builtins and the readiness read side.
 */
import { lstatSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { codexCommandHookHash } from './codex-readiness.mjs';

const CODEX_PLUGIN_ID = 'trust-no-agent@trust-no-agent';
const CODEX_HOOK_SOURCE = 'hooks/codex.hooks.json';
const CODEX_EVENT_LABELS = {
  SessionStart: 'session_start',
  UserPromptSubmit: 'user_prompt_submit',
  PreToolUse: 'pre_tool_use',
  PostToolUse: 'post_tool_use',
};

// ---- Hook-trust writing (F6) ----
// Codex's hook trust is a user-approval control: hooks are skipped until the
// operator approves them in the TUI, which persists trusted hashes into the
// user config layer. Headless and freshly-installed harnesses never see that
// approval surface, so enforcement silently never runs (measured 2026-12-16:
// no floor injection, no veto, no recorder without --dangerously-bypass-hook-trust).
// The writer below persists the same trust entries the TUI would, computed
// byte-exactly against codex's own algorithms (rust-v0.178.0):
//   - trusted_hash: sha256 of the canonical-JSON normalized hook identity
//     (version_for_toml — verified against upstream's own fingerprint test vector)
//   - trusted_content_hash: sha256 over the plugin bundle walk
//     ("codex-plugin-bundle-v1" + per-entry length-prefixed relative paths and
//     file bytes, excluding __pycache__/.venv/*.pyc/*.egg-info)
// This is a documented self-authorization: the operator installing TNA
// enforcement expects it to be active; the write is disclosed in the installer
// output and in docs/compatibility.md, and doctor verifies freshness.

/** Byte-exact reimplementation of codex's plugin_content_hash (rust-v0.178.0). */
export function codexPluginContentHash(root) {
  const hash = createHash('sha256');
  hash.update('codex-plugin-bundle-v1');
  const u64le = (n) => {
    const b = Buffer.alloc(8);
    b.writeBigUInt64LE(BigInt(n));
    return b;
  };
  const pending = [root];
  while (pending.length) {
    const p = pending.pop();
    const rel = relative(root, p);
    const name = rel ? rel.split(sep).pop() : '';
    if (name === '__pycache__' || name === '.venv' || name.endsWith('.pyc') || name.endsWith('.egg-info')) continue;
    const relBytes = Buffer.from(rel, 'utf8');
    hash.update(u64le(relBytes.length));
    hash.update(relBytes);
    const st = lstatSync(p);
    if (st.isDirectory()) {
      hash.update('directory');
      // Byte-wise ascending traversal: the stack pops the last push, so push in
      // reverse sorted order — mirrors entries.sort_by_key(...).rev() in codex.
      const entries = readdirSync(p).sort((a, b) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8')));
      for (let i = entries.length - 1; i >= 0; i--) pending.push(join(p, entries[i]));
    } else if (st.isFile()) {
      hash.update('file');
      const length = st.size;
      hash.update(u64le(length));
      const data = readFileSync(p);
      if (data.length !== length) throw new Error(`plugin file changed while fingerprinting: ${p}`);
      hash.update(data);
    } else {
      throw new Error(`unsupported plugin entry type (symlink or special): ${p}`);
    }
  }
  return `sha256:${hash.digest('hex')}`;
}

/** Trust entries (key + both hashes) for every command hook a plugin payload declares. */
export function codexTrustEntries(installPath, pluginId = CODEX_PLUGIN_ID) {
  let parsed = null;
  try { parsed = JSON.parse(readFileSync(join(installPath, 'hooks', 'codex.hooks.json'), 'utf8')); } catch { return []; }
  const contentHash = codexPluginContentHash(installPath);
  const out = [];
  for (const [eventName, eventLabel] of Object.entries(CODEX_EVENT_LABELS)) {
    const groups = Array.isArray(parsed?.hooks?.[eventName]) ? parsed.hooks[eventName] : [];
    groups.forEach((group, groupIndex) => {
      const handlers = Array.isArray(group?.hooks) ? group.hooks : [];
      handlers.forEach((handler, handlerIndex) => {
        const trustedHash = codexCommandHookHash(eventLabel, group, handler);
        if (!trustedHash) return;
        out.push({
          key: `${pluginId}:${CODEX_HOOK_SOURCE}:${eventLabel}:${groupIndex}:${handlerIndex}`,
          trustedHash,
          trustedContentHash: contentHash,
        });
      });
    });
  }
  return out;
}

/** Derive the `<name>@<marketplace>` plugin id from the versioned cache layout
 *  `plugins/cache/<marketplace>/<name>/<version>`. Garbage degrades to null. */
export function codexPluginIdFromCachePath(p) {
  const parts = String(p ?? '').split(/[\\/]/).filter(Boolean);
  if (parts.length < 3) return null;
  const version = parts[parts.length - 1];
  const name = parts[parts.length - 2];
  const marketplace = parts[parts.length - 3];
  if (!version || !name || !marketplace) return null;
  return `${name}@${marketplace}`;
}

/**
 * Persist hook-trust entries into the codex user config, mirroring what the
 * codex TUI writes on operator approval. Idempotent: existing sections are
 * updated in place (operator overrides such as `enabled` survive), missing
 * sections are appended, and foreign config content is never touched.
 */
export function writeCodexHookTrust({ installPath, pluginId = CODEX_PLUGIN_ID, configFile } = {}) {
  const file = configFile ?? join(homedir(), '.codex', 'config.toml');
  const entries = codexTrustEntries(installPath, pluginId);
  if (!entries.length) return { written: 0, updated: 0, entries: [], file, reason: 'no command hooks declared in the install payload' };
  let text = '';
  try { text = readFileSync(file, 'utf8'); } catch { text = ''; }
  let written = 0;
  let updated = 0;
  for (const entry of entries) {
    const header = `[hooks.state."${entry.key}"]`;
    const trustLines = [
      `trusted_hash = "${entry.trustedHash}"`,
      `trusted_content_hash = "${entry.trustedContentHash}"`,
    ];
    const lines = text.split('\n');
    const idx = lines.findIndex((line) => line.trim() === header);
    if (idx === -1) {
      if (text && !text.endsWith('\n')) text += '\n';
      text += `${text ? '\n' : ''}${header}\n${trustLines.join('\n')}\n`;
      written++;
      continue;
    }
    let end = lines.length;
    for (let i = idx + 1; i < lines.length; i++) {
      if (/^\s*\[/.test(lines[i])) { end = i; break; }
    }
    const body = lines.slice(idx + 1, end);
    // Replace each trust line in place when present — operator lines (enabled,
    // comments) never move, which is what makes re-writes byte-identical.
    // Missing lines (operator-deleted) are re-inserted in canonical order
    // directly under the header.
    const missing = [];
    for (const trustLine of trustLines) {
      const key = trustLine.split(' ')[0];
      const re = new RegExp(`^\\s*${key}\\s*=`);
      const bodyIdx = body.findIndex((line) => re.test(line));
      if (bodyIdx !== -1) body[bodyIdx] = trustLine;
      else missing.push(trustLine);
    }
    const next = [...lines.slice(0, idx + 1), ...missing, ...body, ...lines.slice(end)];
    const nextText = next.join('\n');
    if (nextText !== text) updated++;
    text = nextText;
  }
  writeFileSync(file, text);
  return { written, updated, entries, file };
}
