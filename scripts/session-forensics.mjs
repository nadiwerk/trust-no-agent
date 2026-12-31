#!/usr/bin/env node
/**
 * session-forensics.mjs — opt-in, read-only, project-scoped summary of local
 * Claude Code and Codex session logs. No network, no credential or billing
 * access, never auto-called by hooks or skills.
 *
 * Default: stdout summary only, project-scoped. `--all` widens the scan and
 * prints a warning. `--out <file>` is the only write path. `.jsonl.zst` is
 * read only when the zstd binary exists; otherwise it is reported unread.
 * Redaction is best-effort, never a guarantee.
 *
 * CLI:
 *   node scripts/session-forensics.mjs [--home <dir>] [--cwd <dir>] [--all] [--out <file>]
 */
import { existsSync, lstatSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const REDACTIONS = [
  [/gh[pousr]_[A-Za-z0-9]{20,}/g, '[REDACTED]'],
  [/github_pat_[A-Za-z0-9_]{20,}/g, '[REDACTED]'],
  [/sk-ant-[A-Za-z0-9-]{20,}/g, '[REDACTED]'],
  [/sk-[A-Za-z0-9]{20,}/g, '[REDACTED]'],
  [/AKIA[0-9A-Z]{16}/g, '[REDACTED]'],
  [/xox[baprs]-[A-Za-z0-9-]{10,}/g, '[REDACTED]'],
  [/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, '[REDACTED]'],
  [/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED]'],
  [/(https?:\/\/)[^/\s:@]+:[^/\s@]+@/g, '$1[REDACTED]@'],
  [/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[EMAIL]'],
  [/\b[a-f0-9]{32,}\b/gi, '[HASH]'],
  [/((?:password|passwd|secret|api[_-]?key|apikey|access[_-]?token|auth[_-]?token|private[_-]?key)\s*[:=]\s*)(['"]?)[^'"\s,;]+\2/gi, '$1[REDACTED]'],
];

const LIMITS = [
  ['OOM', /out of memory|\boom\b|killed/i],
  ['timeout', /timeout|timed out|ETIMEDOUT/i],
  ['rate-limit', /rate limit|\b429\b/i],
  ['disk', /ENOSPC|disk full/i],
  ['port', /EADDRINUSE|port .* in use/i],
];

const CORRECTION = /\b(?:actually|instead|wrong|no,|not that|bukan|salah|jangan|seharusnya)\b/i;

export function redact(text) {
  let out = String(text ?? '');
  for (const [pattern, replacement] of REDACTIONS) out = out.replace(pattern, replacement);
  return out;
}

export function claudeProjectSlug(project) {
  return String(project).replace(/[^A-Za-z0-9-]+/g, '-');
}

function inside(abs, root) {
  const base = resolve(String(root));
  return abs === base || abs.startsWith(`${base}${sep}`);
}

function collectFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    let stat;
    try { stat = lstatSync(full); } catch { continue; }
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) collectFiles(full, out);
    else if (name.endsWith('.jsonl') || name.endsWith('.jsonl.zst')) out.push(full);
  }
  return out;
}

function parseJsonl(text) {
  const records = [];
  let malformed = 0;
  for (const raw of String(text).split(/\r?\n/)) {
    if (!raw.trim()) continue;
    try { records.push(JSON.parse(raw)); } catch { malformed += 1; }
  }
  return { records, malformed };
}

function extractCommands(value, commands) {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) extractCommands(item, commands);
    return;
  }
  if (typeof value.arguments === 'string') {
    try {
      const parsed = JSON.parse(value.arguments);
      if (parsed && typeof parsed === 'object') extractCommands(parsed, commands);
    } catch { /* malformed tool arguments stay unmeasured */ }
  }
  if (typeof value.command === 'string') {
    const raw = typeof value.duration_ms === 'number'
      ? value.duration_ms
      : (typeof value.duration === 'number' ? value.duration : null);
    commands.push({ command: value.command, duration_ms: Number.isFinite(raw) ? raw : null });
  }
  for (const [key, child] of Object.entries(value)) {
    if (key === 'command' || key === 'arguments') continue;
    if (child && typeof child === 'object') extractCommands(child, commands);
  }
}

function extractText(value, parts = []) {
  if (typeof value === 'string') {
    parts.push(value);
    return parts;
  }
  if (!value || typeof value !== 'object') return parts;
  if (Array.isArray(value)) {
    for (const item of value) extractText(item, parts);
    return parts;
  }
  for (const key of ['text', 'content', 'message', 'error', 'output']) {
    if (key in value) extractText(value[key], parts);
  }
  return parts;
}

function recordText(record) {
  const fields = [
    record.error,
    record.message,
    record.content,
    record.payload?.error,
    record.payload?.message,
    record.payload?.content,
  ];
  return fields
    .flatMap((field) => (field == null ? [] : extractText(field, [])))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cwdCandidates(records, record) {
  const out = [];
  const values = [
    record.cwd,
    record.payload?.cwd,
    ...(Array.isArray(record.payload?.runtime_workspace_roots) ? record.payload.runtime_workspace_roots : []),
  ];
  for (const value of values) if (typeof value === 'string' && value.trim()) out.push(value);
  if (out.length === 0 && records.length > 0) {
    for (const candidate of records) {
      if (typeof candidate.cwd === 'string') out.push(candidate.cwd);
      if (typeof candidate.payload?.cwd === 'string') out.push(candidate.payload.cwd);
    }
  }
  return out;
}

function matchesProject(records, project) {
  const root = resolve(project);
  for (const record of records) {
    for (const candidate of cwdCandidates(records, record)) {
      const abs = resolve(candidate);
      if (inside(abs, root)) return true;
    }
  }
  return false;
}

function isClaudeFileForProject(file, claudeRoot, project) {
  const rel = relative(claudeRoot, file);
  if (!rel || rel.startsWith('..') || rel.startsWith(sep)) return false;
  const dir = rel.split(sep)[0];
  return dir === claudeProjectSlug(resolve(project));
}

function zstdAvailable() {
  const probe = spawnSync('zstd', ['--version'], { encoding: 'utf8', timeout: 5000 });
  return !probe.error && probe.status === 0;
}

function readSessionText(file, zstdReady) {
  if (!file.endsWith('.jsonl.zst')) { try { return { ok: true, text: readFileSync(file, 'utf8') }; } catch { return { ok: false, reason: 'read failed' }; } }
  if (!zstdReady) return { ok: false, reason: 'zstd unavailable' };
  const run = spawnSync('zstd', ['-dcq', file], { encoding: 'utf8', timeout: 30000, maxBuffer: 64 * 1024 * 1024 });
  if (run.error || run.status !== 0) return { ok: false, reason: 'decode failed' };
  return { ok: true, text: String(run.stdout ?? '') };
}

function summarize({ home, cwd, all }) {
  const project = resolve(cwd);
  const claudeRoot = join(home, '.claude', 'projects');
  const codexRoots = [join(home, '.codex', 'sessions'), join(home, '.codex', 'archived_sessions')];
  const files = [...collectFiles(claudeRoot), ...codexRoots.flatMap((root) => collectFiles(root))];
  const zstdReady = files.some((file) => file.endsWith('.jsonl.zst')) ? zstdAvailable() : false;
  const commandCounts = new Map();
  const slowCommands = [];
  const errorsBySession = new Map();
  const limitLabels = new Set();
  let sessions = 0;
  let readable = 0;
  let unread = 0;
  let zstdUnavailable = 0; let zstdDecodeFailed = 0; let readFailed = 0;
  let malformed = 0;
  let corrections = 0;

  for (const file of files) {
    const read = readSessionText(file, zstdReady);
    if (!read.ok) {
      unread += 1;
      if (read.reason === 'zstd unavailable') zstdUnavailable += 1;
      else { if (read.reason === 'read failed') readFailed += 1; else zstdDecodeFailed += 1; }
      continue;
    }
    const { records, malformed: bad } = parseJsonl(read.text);
    if (!all) {
      const inClaude = file.startsWith(`${resolve(claudeRoot)}${sep}`);
      const scoped = (inClaude && isClaudeFileForProject(file, claudeRoot, project)) || matchesProject(records, project);
      if (!scoped) continue;
    }
    sessions += 1;
    readable += 1;
    malformed += bad;
    const commands = [];
    const sessionErrors = new Set();
    for (const record of records) {
      extractCommands(record, commands);
      const text = recordText(record);
      const role = record.role ?? record.message?.role ?? record.payload?.role ?? (record.type === 'user' ? 'user' : null);
      if (role === 'user' && CORRECTION.test(text)) corrections += 1;
      const isError = record.isError === true
        || record.type === 'error'
        || record.payload?.type === 'error'
        || (typeof record.error === 'string' && record.error.trim() !== '')
        || (typeof record.payload?.error === 'string' && record.payload.error.trim() !== '');
      if (isError) {
        const message = redact(text || 'error').slice(0, 240);
        sessionErrors.add(message);
      }
      for (const [label, pattern] of LIMITS) {
        if (pattern.test(text)) limitLabels.add(label);
      }
    }
    for (const entry of commands) {
      const command = redact(entry.command).replace(/\s+/g, ' ').trim();
      if (!command) continue;
      commandCounts.set(command, (commandCounts.get(command) ?? 0) + 1);
      if (entry.duration_ms != null) slowCommands.push({ command, duration_ms: entry.duration_ms });
    }
    for (const message of sessionErrors) {
      if (!errorsBySession.has(message)) errorsBySession.set(message, new Set());
      errorsBySession.get(message).add(file);
    }
  }

  const repeated = [...commandCounts.entries()]
    .filter(([, count]) => count > 1)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 5);
  const slowest = slowCommands
    .sort((a, b) => b.duration_ms - a.duration_ms || a.command.localeCompare(b.command))
    .slice(0, 5);
  const sharedErrors = [...errorsBySession.entries()]
    .filter(([, set]) => set.size > 1)
    .sort((a, b) => b[1].size - a[1].size || a[0].localeCompare(b[0]))
    .slice(0, 5);

  const lines = [];
  if (all) lines.push('WARNING: --all scans every project session log read-only; output stays local');
  lines.push('session-forensics — read-only summary');
  lines.push(`scope: ${all ? 'all' : `project (${project})`}`);
  lines.push(`sessions: ${sessions}`);
  lines.push(`files: ${readable} readable, ${unread} unread`);
  if (zstdUnavailable) lines.push(`unread zstd: ${zstdUnavailable} (zstd unavailable)`);
  if (zstdDecodeFailed) lines.push(`unread zstd: ${zstdDecodeFailed} (decode failed)`);
  if (readFailed) lines.push(`unread files: ${readFailed} (read failed)`);
  lines.push(`malformed lines: ${malformed}`);
  lines.push('repeated commands:');
  if (repeated.length === 0) lines.push('  - none');
  for (const [command, count] of repeated) lines.push(`  - ${count}x ${command.slice(0, 160)}`);
  lines.push('slow commands:');
  if (slowest.length === 0) lines.push('  - none');
  for (const entry of slowest) lines.push(`  - ${entry.duration_ms}ms ${entry.command.slice(0, 160)}`);
  lines.push('errors in >1 session:');
  if (sharedErrors.length === 0) lines.push('  - none');
  for (const [message, set] of sharedErrors) lines.push(`  - ${set.size} sessions: ${message}`);
  lines.push(`user corrections: ${corrections}`);
  lines.push(`machine limit signs: ${limitLabels.size}`);
  return lines.join('\n') + '\n';
}

function parseArgs(argv) {
  const options = { home: homedir(), cwd: process.cwd(), all: false, out: null, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--home') options.home = resolve(argv[++i] ?? '');
    else if (arg === '--cwd') options.cwd = resolve(argv[++i] ?? '');
    else if (arg === '--out') options.out = resolve(argv[++i] ?? '');
    else if (arg === '--all') options.all = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  return options;
}

function main(argv) {
  const options = parseArgs(argv);
  if (options.help) {
    console.log('node scripts/session-forensics.mjs [--home <dir>] [--cwd <dir>] [--all] [--out <file>]');
    return 0;
  }
  const report = summarize(options);
  if (options.out) {
    writeFileSync(options.out, report);
    console.log(`written: ${options.out}`);
  } else {
    process.stdout.write(report);
  }
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`ERROR: ${error.message}`);
    process.exitCode = 1;
  }
}
