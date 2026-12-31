/**
 * output-trim-hook — tool-output compression through OpenCode's `execute.after`.
 *
 * This module owns the OpenCode-specific seam: find the text in the observed
 * result shapes, refuse Read-class tools (their output feeds later Edit
 * matching), skip small outputs, and call the shared trim engine. Mode,
 * config/flag, state-dir, and OpenCode's narrower default allowlist live here;
 * env/state-dir options are threaded into the shared runtime explicitly so
 * callers do not need to mutate process.env. The engine itself is
 * output-trim-runtime.mjs, so there is no local compressor copy.
 *
 * OpenCode env: OUTPUT_TRIM_COMPRESS=0 (legacy kill switch),
 * OUTPUT_TRIM_COMPRESS_TOOLS=a,b (explicit allowlist override),
 * OUTPUT_TRIM_DEFAULT_MODE=on|off, OUTPUT_TRIM_FLAG_PATH, OUTPUT_TRIM_STATE_DIR.
 *
 * Tests attach at compressToolResult with a fake compressor (shape contract)
 * and at trimTextForOpencode (shared engine contract).
 */
import { constants, closeSync, lstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { limitsFor, trimText } from './output-trim-runtime.mjs';
import { safeSlice, SALVAGE_RE, MAX_SALVAGED } from './output-trim-core.mjs';

const UNSAFE_TOOLS = new Set([
  'read', 'edit', 'write', 'update', 'patch', 'apply_patch', 'multiedit',
  'notebookedit', 'notebookread', 'notebook_write', 'notebook_edit',
  'create', 'str_replace', 'insert', 'todowrite', 'todoread',
]);
// OpenCode runtime tool names are lowercase; MCP-style and mutating tools are
// never safe by default (explicit OUTPUT_TRIM_COMPRESS_TOOLS may add a tool,
// but NEVER_COMPRESS still hard-blocks source/edit outputs).
const OPENCODE_SAFE_TOOLS = ['bash', 'shell', 'grep', 'glob', 'webfetch', 'websearch', 'list'];
const MIN_CHARS = 1000;

function rebound(text, outputLimit) {
  if (text.length <= outputLimit) return text;
  if (outputLimit < 7) return safeSlice(text, 0, outputLimit);
  const recoverMatch = / Full output: .*?\(grep it, do not re-run\)/.exec(text);
  const recover = recoverMatch ? recoverMatch[0] : '';
  let marker = '... [output-trim: rebound compressed output to ' + outputLimit.toLocaleString('en-US') + ' chars.' + recover + '] ...';
  if (marker.length > outputLimit - 2) marker = safeSlice(marker, 0, outputLimit - 7) + '] ...';
  const middle = [marker];
  const contextReserve = Math.min(2050, Math.floor(outputLimit / 4));
  for (const line of text.split('\n')) {
    if (middle.length > MAX_SALVAGED) break;
    if (!SALVAGE_RE.test(line)) continue;
    if (middle.join('\n').length + line.length + 1 > outputLimit - contextReserve) break;
    if (!middle.includes(line)) middle.push(line);
  }
  const center = middle.join('\n');
  const remaining = Math.max(0, outputLimit - center.length - 2);
  return safeSlice(text, 0, Math.ceil(remaining / 2)) + '\n' + center + '\n' + safeSlice(text, text.length - Math.floor(remaining / 2), text.length);
}

function locate(result) {
  const out = result?.output;
  if (typeof out === 'string') return { holder: result, key: 'output', text: out };
  if (out && typeof out === 'object') {
    for (const key of ['text', 'stdout', 'content']) {
      if (typeof out[key] === 'string') return { holder: out, key, text: out[key] };
    }
  }
  const meta = result?.metadata;
  if (meta && typeof meta.stdout === 'string') return { holder: meta, key: 'stdout', text: meta.stdout };
  return null;
}

/**
 * Mutate the result in place (V2 hook contract) and return it.
 * @param {any} result event.result from execute.after
 * @param {string} tool tool name
 * @param {(text:string)=>string|null} compress injected compressor
 */
export function compressToolResult(result, tool, compress, _opts = {}) {
  try {
    if (UNSAFE_TOOLS.has(String(tool ?? '').toLowerCase())) return result;
    if (!result || typeof result !== 'object') return result;
    const found = locate(result);
    if (!found || found.text.length < MIN_CHARS) return result;
    const updated = compress(found.text);
    if (typeof updated === 'string' && updated.length > 0 && updated !== found.text) {
      found.holder[found.key] = updated;
    }
  } catch {
    /* compression never breaks the tool pipeline */
  }
  return result;
}

function opencodeDir(env, home) {
  if (env.OPENCODE_CONFIG_DIR) return env.OPENCODE_CONFIG_DIR;
  if (env.XDG_CONFIG_HOME) return join(env.XDG_CONFIG_HOME, 'opencode');
  return join(home, '.config', 'opencode');
}

function outputTrimConfigDir(env, home) {
  if (env.XDG_CONFIG_HOME) return join(env.XDG_CONFIG_HOME, 'output-trim');
  if (process.platform === 'win32') return join(env.APPDATA || join(home, 'AppData', 'Roaming'), 'output-trim');
  return join(home, '.config', 'output-trim');
}

function defaultMode(env, home) {
  const envMode = String(env.OUTPUT_TRIM_DEFAULT_MODE || '').toLowerCase();
  if (envMode === 'on' || envMode === 'off') return envMode;
  try {
    const cfg = JSON.parse(readFileSync(join(outputTrimConfigDir(env, home), 'config.json'), 'utf8'));
    const mode = String(cfg?.defaultMode || '').toLowerCase();
    if (mode === 'on' || mode === 'off') return mode;
  } catch { /* absent config = on */ }
  return 'on';
}

function readFlag(flagPath) {
  try {
    const st = lstatSync(flagPath);
    if (!st.isFile() || st.isSymbolicLink() || st.size > 64) return null;
    const fd = openSync(flagPath, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    try {
      const buf = Buffer.alloc(64);
      const n = readSync(fd, buf, 0, 64, 0);
      const value = buf.subarray(0, n).toString('utf8').trim().toLowerCase();
      return value === 'on' || value === 'off' ? value : null;
    } finally { closeSync(fd); }
  } catch { return null; }
}

export function opencodeTrimOptions(opts = {}) {
  const env = opts.env || process.env;
  const home = opts.home || homedir();
  const dir = opencodeDir(env, home);
  const flagPath = env.OUTPUT_TRIM_FLAG_PATH || join(dir, '.output-trim-active');
  return {
    mode: readFlag(flagPath) || defaultMode(env, home),
    stateDir: env.OUTPUT_TRIM_STATE_DIR || dir,
  };
}

/** Shared-engine entry for OpenCode; preserves its config/flag overrides. */
export function trimTextForOpencode(toolName, text, opts = {}) {
  try {
    const env = opts.env || process.env;
    const home = opts.home || homedir();
    if (env.OUTPUT_TRIM_COMPRESS === '0') return null;
    const { mode, stateDir } = opencodeTrimOptions({ env, home });
    if (mode === 'off') return null;
    const allowedTools = env.OUTPUT_TRIM_COMPRESS_TOOLS
      ? env.OUTPUT_TRIM_COMPRESS_TOOLS.split(',').map((s) => s.trim()).filter(Boolean)
      : OPENCODE_SAFE_TOOLS;
    const policyName = env.OUTPUT_TRIM_COMPRESS_TOOLS ? toolName : String(toolName ?? '').toLowerCase();
    const maxChars = limitsFor(env).maxChars;
    return trimText(policyName, text, {
      cwd: opts.cwd || process.cwd(),
      stateDir,
      env,
      sessionId: opts.sessionId,
      callId: opts.callId,
      allowedTools,
      finalize: (out) => rebound(out, maxChars),
    });
  } catch { return null; }
}
