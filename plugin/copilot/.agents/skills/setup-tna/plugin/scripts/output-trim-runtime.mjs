/**
 * output-trim-runtime — stateful trim seam shared by the CLI hook and the
 * in-process harness adapters. CLI parsing, the PreToolUse wrapper and the
 * process entry live in output-trim.mjs, so generated adapters embed only this
 * seam and the pure core (scrub/elide/dedup/spill/stats).
 *
 * Mode/state, all under the project's .trust/ (never hard-fails):
 *   .trust/output-trim.json {"enabled": false}   — opt-out flag
 *   .trust/output-trim-stats.json                — savings ledger
 *   .trust/output-trim-spill/                    — elided originals (newest 40)
 *   .trust/output-trim-dedup/                    — per-session dedup state
 *
 * Environment kill switches: OUTPUT_TRIM=0/1, OUTPUT_TRIM_SCRUB=0,
 * OUTPUT_TRIM_DEDUP=0, OUTPUT_TRIM_SPILL=0, OUTPUT_TRIM_STATE_DIR.
 * The OUTPUT_TRIM_COMPRESS_{SCRUB,DEDUP,SPILL} and
 * OUTPUT_TRIM_COMPRESS_{MAX_CHARS,HEAD_LINES,TAIL_LINES} spellings are legacy
 * OpenCode-plugin aliases kept so existing OpenCode env configs keep working;
 * new callers use the OUTPUT_TRIM_* names.
 *
 * trimText opts: cwd, stateDir, env, sessionId, callId, allowedTools,
 * finalize. An explicit env/stateDir is used for config/limits/kill switches
 * (OpenCode passes its resolved state dir rather than mutating process.env).
 */
import { createHash } from 'node:crypto';
import {
  existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync,
  unlinkSync, writeFileSync, openSync, closeSync, fchmodSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  SCRUB_MIN, MIN_WIN, limitsFor, toolAllowed, extractText, rebuildResponse,
  scrub, duplicateMarker, compress,
} from './output-trim-core.mjs';

export {
  THRESHOLDS, SCRUB_MIN, MIN_WIN, toolAllowed, limitsFor, extractText,
  rebuildResponse, scrub, duplicateMarker, compress,
} from './output-trim-core.mjs';

const DEDUP_MIN = 2048;
const SPILL_KEEP = 40;
const DEDUP_SESSION_KEEP = 20;

// ---- state root: <cwd>/.trust, overridable for tests ----
function stateRoot(cwd, env = process.env) {
  return env.OUTPUT_TRIM_STATE_DIR || join(cwd || process.cwd(), '.trust');
}
function configEnabled(cwd, { env = process.env, stateDir } = {}) {
  try {
    const root = stateDir || stateRoot(cwd, env);
    const c = JSON.parse(readFileSync(join(root, 'output-trim.json'), 'utf8'));
    return c.enabled !== false;
  } catch { return true; } // absent config = on
}

function trimEnabled(cwd, { env = process.env, stateDir } = {}) {
  if (env.OUTPUT_TRIM === '0') return false;
  if (env.OUTPUT_TRIM === '1') return true;
  return configEnabled(cwd, { env, stateDir });
}

function safeAtomicWrite(p, content) {
  const tmp = `${p}.${process.pid}.tmp`;
  try {
    const fd = openSync(tmp, 'w', 0o600);
    try { writeFileSync(fd, content); } finally { closeSync(fd); }
    try { fchmodSync(tmp, 0o600); } catch { /* windows */ }
    renameSync(tmp, p);
    return true;
  } catch {
    try { unlinkSync(tmp); } catch {}
    return false;
  }
}

function dedupCheck(toolName, text, sessionId, stateDir, opts = {}) {
  const env = opts.env || process.env;
  if (env.OUTPUT_TRIM_DEDUP === '0' || env.OUTPUT_TRIM_COMPRESS_DEDUP === '0') return null;
  if (!sessionId || typeof sessionId !== 'string') return null;
  if (text.length < DEDUP_MIN) return null;
  try {
    const sid = createHash('sha256').update(sessionId).digest('hex');
    const dir = join(stateDir, 'output-trim-dedup');
    const p = join(dir, `${sid}.json`);
    let state = { tools: {} };
    try { state = JSON.parse(readFileSync(p, 'utf8')) || state; } catch {}
    const hash = createHash('sha256').update(text).digest('hex');
    // A second hook pass for the same tool call is not the model seeing the
    // output twice; legacy string entries read through rec so old state needs
    // no migration, and an absent callId keeps the hash-only behavior.
    const prev = state.tools[toolName];
    const rec = prev && typeof prev === 'object' ? prev : { hash: prev, id: null };
    const sameCall = !!(opts.callId && rec.id && rec.id === opts.callId);
    const dup = rec.hash === hash && !sameCall;
    state.tools[toolName] = { hash, id: opts.callId || rec.id || null };
    mkdirSync(dir, { recursive: true });
    safeAtomicWrite(p, JSON.stringify(state));
    // Keep the dir bounded — one file per session id, newest kept.
    try {
      const files = readdirSync(dir).filter((f) => f.endsWith('.json'))
        .map((f) => ({ p: join(dir, f), t: lstatSync(join(dir, f)).mtimeMs }))
        .sort((a, b) => b.t - a.t);
      for (const f of files.slice(DEDUP_SESSION_KEEP)) { try { unlinkSync(f.p); } catch {} }
    } catch {}
    return dup ? duplicateMarker(toolName, text) : null;
  } catch { return null; }
}

// ---- Elision with spill recovery ----
// Elision destroys the middle; if the agent then needs a line from it, its
// only recourse without a spill is re-running the command — more expensive
// than the elision saved and wrong on non-idempotent commands. The full text
// spills to disk first and the marker carries the path.
function spillDir(stateDir) { return join(stateDir, 'output-trim-spill'); }

function pruneSpill(dir) {
  try {
    const files = readdirSync(dir)
      .filter((f) => f.endsWith('.txt'))
      .map((f) => ({ p: join(dir, f), t: lstatSync(join(dir, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t);
    for (const f of files.slice(SPILL_KEEP)) { try { unlinkSync(f.p); } catch {} }
  } catch {}
}

function spill(text, toolName, stateDir, env = process.env) {
  if (env.OUTPUT_TRIM_SPILL === '0' || env.OUTPUT_TRIM_COMPRESS_SPILL === '0') return null;
  try {
    const dir = spillDir(stateDir);
    const hash = createHash('sha256').update(text).digest('hex').slice(0, 12);
    const safeTool = String(toolName || 'tool').replace(/[^A-Za-z0-9_-]/g, '') || 'tool';
    const file = join(dir, `${safeTool}-${hash}.txt`);
    if (!existsSync(file)) {
      mkdirSync(dir, { recursive: true });
      if (!safeAtomicWrite(file, text)) return null;
    }
    pruneSpill(dir);
    return file;
  } catch { return null; }
}

// Best-effort savings ledger — stats only, never worth a lock file.
export function recordSavings(saved, stateDir) {
  try {
    const p = join(stateDir, 'output-trim-stats.json');
    let stats = { savedChars: 0, events: 0 };
    try {
      const parsed = JSON.parse(readFileSync(p, 'utf8'));
      if (parsed && Number.isFinite(parsed.savedChars) && Number.isFinite(parsed.events)) stats = parsed;
    } catch {}
    stats.savedChars += saved;
    stats.events += 1;
    safeAtomicWrite(p, JSON.stringify(stats));
  } catch {}
}

/**
 * Scrub + elide on plain text → transformed text, or null if no meaningful
 * win. Stateless aside from the spill side-effect.
 */
export function transform(text, limits, toolName, stateDir, env = process.env) {
  if (!text || text.length <= SCRUB_MIN) return null;
  let t = env.OUTPUT_TRIM_SCRUB === '0' || env.OUTPUT_TRIM_COMPRESS_SCRUB === '0' ? text : scrub(text);
  if (t.length > limits.maxChars) {
    const elided = compress(t, limits, toolName ? spill(t, toolName, stateDir, env) : null);
    if (elided != null) t = elided;
  }
  return text.length - t.length >= MIN_WIN ? t : null;
}

/**
 * In-process seam for harness adapters that receive tool results as structured
 * text blocks (pi/omp tool_result, dsh tools/post-execute). Returns the trimmed
 * text, dedup marker, or null when the original must be kept. Records savings
 * only when a shorter output is returned.
 */
export function trimText(toolName, text, opts = {}) {
  try {
    const env = opts.env || process.env;
    if (!toolAllowed(toolName, opts.allowedTools, env)) return null;
    if (typeof text !== 'string' || !text) return null;
    const cwd = opts.cwd || process.cwd();
    const stateDir = opts.stateDir || stateRoot(cwd, env);
    if (!trimEnabled(cwd, { env, stateDir })) return null;
    const dup = dedupCheck(toolName, text, opts.sessionId, stateDir, { env, callId: opts.callId });
    let out = dup != null && dup.length < text.length ? dup : transform(text, limitsFor(env), toolName, stateDir, env);
    if (typeof out === 'string' && typeof opts.finalize === 'function') out = opts.finalize(out);
    if (out != null && out.length < text.length) {
      recordSavings(text.length - out.length, stateDir);
      return out;
    }
    return null;
  } catch { return null; }
}

export {
  stateRoot, configEnabled, trimEnabled, safeAtomicWrite, dedupCheck,
  spillDir, pruneSpill, spill,
};
