import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { claudeProjectSlug, redact } from './session-forensics.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLI = join(ROOT, 'scripts', 'session-forensics.mjs');

const secret = 'ghp_' + 'A'.repeat(36);
const email = ['alice', 'example.com'].join('@');
const project = '/tmp/tna-demo-project';
const otherProject = '/tmp/tna-other-project';

function writeLines(path, lines) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, lines.map((line) => (typeof line === 'string' ? line : JSON.stringify(line))).join('\n') + '\n');
}

function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'tna-forensics-home-'));
  const cwd = mkdtempSync(join(tmpdir(), 'tna-forensics-cwd-'));
  const claudeProject = join(home, '.claude', 'projects', claudeProjectSlug(project));
  writeLines(join(claudeProject, 'session-a.jsonl'), [
    {
      type: 'assistant',
      cwd: project,
      message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'npm run build', duration_ms: 1500 } }] },
    },
    {
      type: 'assistant',
      cwd: project,
      message: {
        content: [{
          type: 'tool_use',
          name: 'Bash',
          input: {
            command: `curl -H "Authorization: Bearer ${secret}" https://alice:${secret}@example.com/api --email ${email}`,
            duration_ms: 4200,
          },
        }],
      },
    },
    { type: 'result', cwd: project, isError: true, content: 'Error: OOM killed during build' },
    {
      type: 'user',
      cwd: project,
      message: { content: [{ type: 'text', text: `Actually, use pnpm instead; my email is ${email}` }] },
    },
  ]);
  writeLines(join(claudeProject, 'session-b.jsonl'), [
    {
      type: 'assistant',
      cwd: project,
      message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'npm run build', duration_ms: 2500 } }] },
    },
    'not-json',
    { type: 'result', cwd: project, isError: true, content: 'Error: OOM killed during build' },
  ]);
  const codexDir = join(home, '.codex', 'sessions', '2026', '12');
  writeLines(join(codexDir, 'session-c.jsonl'), [
    { type: 'session_meta', payload: { cwd: project } },
    {
      type: 'response_item',
      payload: {
        type: 'function_call',
        name: 'shell',
        arguments: JSON.stringify({ command: 'npm run build', duration_ms: 3300 }),
      },
    },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: 'no, that is wrong; use pnpm' } },
    { type: 'response_item', payload: { type: 'error', message: 'timeout after 30s' } },
  ]);
  writeFileSync(join(codexDir, 'session-unread.jsonl.zst'), 'not-a-real-zstd');
  const otherDir = join(home, '.claude', 'projects', claudeProjectSlug(otherProject));
  writeLines(join(otherDir, 'session-d.jsonl'), [
    { type: 'assistant', cwd: otherProject, message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'echo other', duration_ms: 9999 } }] } },
  ]);
  return { home, cwd, claudeProject, codexDir, otherDir };
}

const runForensics = (args, extra = {}) => spawnSync(process.execPath, [CLI, ...args], {
  cwd: extra.cwd ?? tmpdir(),
  encoding: 'utf8',
  timeout: 30000,
  env: { ...process.env, ...(extra.env ?? {}) },
});

function digestTree(dir) {
  const hash = createHash('sha256');
  const walk = (base) => {
    for (const name of readdirSync(base).sort()) {
      const full = join(base, name);
      let st;
      try { st = readFileSync(full); } catch { walk(full); continue; }
      hash.update(name);
      hash.update(st);
    }
  };
  walk(dir);
  return hash.digest('hex');
}

test('redact removes provider tokens, URL credentials, emails and keeps labels', () => {
  const raw = `Authorization: Bearer ${secret} https://alice:${secret}@example.com/api ${email}`;
  const clean = redact(raw);
  assert.ok(!clean.includes(secret));
  assert.ok(!clean.includes(email));
  assert.match(clean, /REDACTED/);
});

test('claudeProjectSlug matches the encoded project directory', () => {
  assert.equal(claudeProjectSlug('/home/alice/projects/sample'), '-home-alice-projects-sample');
});

test('project scope reports repeated commands, slow commands, shared errors, corrections and limits with secrets redacted', () => {
  const f = fixture();
  try {
    const before = digestTree(f.home);
    const run = runForensics(['--home', f.home, '--cwd', project]);
    const out = run.stdout;
    assert.equal(run.status, 0, run.stderr || out);
    assert.equal(digestTree(f.home), before, 'default run must be read-only');
    assert.match(out, /^scope: project /m);
    assert.match(out, /^sessions: 3$/m);
    assert.match(out, /^files: 3 readable, 1 unread$/m);
    assert.match(out, /^malformed lines: 1$/m);
    assert.match(out, /^repeated commands:/m);
    assert.match(out, /3x npm run build/);
    assert.match(out, /^slow commands:/m);
    assert.match(out, /4200ms/);
    assert.match(out, /^errors in >1 session:/m);
    assert.match(out, /2 sessions: Error: OOM killed during build/);
    assert.match(out, /^user corrections: 2$/m);
    assert.match(out, /^machine limit signs: 2$/m);
    assert.ok(!out.includes(secret), 'provider token leaked');
    assert.ok(!out.includes(email), 'email leaked');
    assert.match(out, /\[REDACTED\]/);
  } finally {
    rmSync(f.home, { recursive: true, force: true });
    rmSync(f.cwd, { recursive: true, force: true });
  }
});

test('--all scans every project and prints an explicit warning', () => {
  const f = fixture();
  try {
    const run = runForensics(['--home', f.home, '--cwd', project, '--all']);
    const out = run.stdout;
    assert.equal(run.status, 0, run.stderr || out);
    assert.match(out, /^WARNING: --all /m);
    assert.match(out, /^scope: all$/m);
    assert.match(out, /^sessions: 4$/m);
    assert.match(out, /echo other/);
  } finally {
    rmSync(f.home, { recursive: true, force: true });
    rmSync(f.cwd, { recursive: true, force: true });
  }
});

test('zstd-absent file is reported unread, never silently skipped', () => {
  const f = fixture();
  try {
    const run = runForensics(['--home', f.home, '--cwd', project], { env: { PATH: '' } });
    const out = run.stdout;
    assert.equal(run.status, 0, run.stderr || out);
    assert.match(out, /^files: 3 readable, 1 unread$/m);
    assert.match(out, /^unread zstd: 1 \(zstd unavailable\)$/m);
  } finally {
    rmSync(f.home, { recursive: true, force: true });
    rmSync(f.cwd, { recursive: true, force: true });
  }
});

test('--out is the only write path; default stdout leaves cwd empty', () => {
  const f = fixture();
  const report = join(f.cwd, 'report.txt');
  try {
    const plain = runForensics(['--home', f.home, '--cwd', project], { cwd: f.cwd });
    assert.equal(plain.status, 0, plain.stderr || plain.stdout);
    assert.deepEqual(readdirSync(f.cwd), []);
    const written = runForensics(['--home', f.home, '--cwd', project, '--out', report], { cwd: f.cwd });
    assert.equal(written.status, 0, written.stderr || written.stdout);
    assert.match(written.stdout, /^written: /m);
    assert.match(readFileSync(report, 'utf8'), /^sessions: 3$/m);
    assert.ok(existsSync(report));
  } finally {
    rmSync(f.home, { recursive: true, force: true });
    rmSync(f.cwd, { recursive: true, force: true });
  }
});

test('project scope excludes sessions whose recorded cwd is an ancestor of the project', () => {
  const home = mkdtempSync(join(tmpdir(), 'tna-forensics-ancestor-'));
  const project = join(home, 'work', 'app');
  const parent = dirname(project);
  mkdirSync(project, { recursive: true });
  writeLines(join(home, '.codex', 'sessions', '2026', '12', 'ancestor.jsonl'), [
    { type: 'session_meta', payload: { cwd: parent } },
    {
      type: 'assistant',
      cwd: parent,
      message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'echo ancestor-leak', duration_ms: 100 } }] },
    },
  ]);
  try {
    const run = runForensics(['--home', home, '--cwd', project]);
    const out = run.stdout;
    assert.equal(run.status, 0, run.stderr || out);
    assert.match(out, /^sessions: 0$/m);
    assert.doesNotMatch(out, /ancestor-leak/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('unreadable plain .jsonl is reported unread instead of aborting the report', () => {
  const f = fixture();
  const locked = join(f.codexDir, 'locked.jsonl');
  writeFileSync(locked, '{"type":"session_meta","payload":{"cwd":"/tmp/elsewhere"}}\n');
  chmodSync(locked, 0o000);
  try {
    const run = runForensics(['--home', f.home, '--cwd', project]);
    const out = run.stdout;
    assert.equal(run.status, 0, run.stderr || out);
    assert.match(out, /^sessions: 3$/m);
    assert.match(out, /^files: 3 readable, 2 unread$/m);
    assert.match(out, /^unread files: 1 \(read failed\)$/m);
  } finally {
    chmodSync(locked, 0o600);
    rmSync(f.home, { recursive: true, force: true });
    rmSync(f.cwd, { recursive: true, force: true });
  }
});

test('script has no network imports or calls and documents the opt-in contract', () => {
  const source = readFileSync(CLI, 'utf8');
  assert.doesNotMatch(source, /node:(http|https|net|tls)|fetch\(|XMLHttpRequest/);
  assert.match(source, /opt-in/i);
  assert.match(source, /read-only/i);
  assert.match(source, /project-scoped/i);
});
