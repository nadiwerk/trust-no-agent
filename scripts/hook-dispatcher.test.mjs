#!/usr/bin/env node
/**
 * hook-dispatcher.test.mjs — pins the PreToolUse/PostToolUse dispatcher
 * contract (audit-gabungan item 11):
 *   - one hook entry per event in the shipped manifests;
 *   - ordinary commands and reads never load the verdict modules;
 *   - roast-first fires inside gate-hook only for commit commands;
 *   - delegation briefs are decided inside gate-hook only for delegation
 *     payloads, without loading the full veto machinery.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildBrief } from './orchestrator-brief.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN = join(HERE, '..', 'plugin');
const HOOK = join(HERE, 'gate-hook.mjs');

function runHook(payload, env = {}) {
  return spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    env: { ...process.env, TNA_DEBUG_HOOK: '1', ...env },
    timeout: 30000,
  });
}

function matches(matcher, tool) {
  if (matcher === undefined || matcher === null || matcher === '' || matcher === '*') return true;
  try { return new RegExp(`^(?:${matcher})$`).test(tool); } catch { return false; }
}

const hookCommands = (groups, tool) => JSON.parse(JSON.stringify(groups))
  .filter((g) => matches(g.matcher, tool))
  .flatMap((g) => (g.hooks ?? []).map((h) => String(h.command ?? '')));

test('Claude manifest routes PreToolUse/PostToolUse through one gate-hook dispatcher', () => {
  const doc = JSON.parse(readFileSync(join(PLUGIN, 'hooks', 'hooks.json'), 'utf8'));
  const preGroups = doc.hooks.PreToolUse ?? [];
  assert.equal(preGroups.length, 1, 'PreToolUse must have one dispatcher group');
  for (const tool of ['Bash', 'PowerShell', 'Write', 'Edit', 'Agent', 'Task']) {
    const cmds = hookCommands(preGroups, tool);
    assert.equal(cmds.length, 1, `expected one PreToolUse hook for ${tool}: ${JSON.stringify(cmds)}`);
    assert.match(cmds[0], /gate-hook\.mjs"$/);
  }
  assert.deepEqual(hookCommands(preGroups, 'Read'), [], 'Read must not spawn a hook');
  assert.ok(!JSON.stringify(doc).includes('roast-first.mjs'), 'roast-first must not be a separate hook command');
  assert.ok(!JSON.stringify(doc).includes('orchestrator-brief.mjs'), 'brief must not be a separate hook command');
  const postGroups = doc.hooks.PostToolUse ?? [];
  assert.equal(postGroups.length, 2, 'PostToolUse must have the gate dispatcher plus one output-trim group');
  assert.deepEqual(hookCommands(postGroups, 'Read'), [], 'Read must not spawn a PostToolUse hook');
  const bashPost = hookCommands(postGroups, 'Bash');
  assert.equal(bashPost.filter((c) => /gate-hook\.mjs"$/.test(c)).length, 1, 'Bash must spawn the gate dispatcher once');
  assert.equal(bashPost.filter((c) => /output-trim\.mjs"$/.test(c)).length, 1, 'Bash must spawn output-trim once');
});

test('Codex manifest routes PreToolUse through gate-hook plus the output-trim wrapper group', () => {
  const doc = JSON.parse(readFileSync(join(PLUGIN, 'hooks', 'codex.hooks.json'), 'utf8'));
  const preGroups = doc.hooks.PreToolUse ?? [];
  assert.equal(preGroups.length, 2, 'PreToolUse must have the dispatcher group plus the output-trim group');
  const preCmds = preGroups.flatMap((g) => (g.hooks ?? []).map((h) => String(h.command ?? '')));
  assert.equal(preCmds.length, 2, `PreToolUse must have two commands: ${JSON.stringify(preCmds)}`);
  assert.equal(preCmds.filter((c) => /gate-hook\.mjs"$/.test(c)).length, 1);
  assert.equal(preCmds.filter((c) => /output-trim\.mjs"$/.test(c)).length, 1);
  const postGroups = doc.hooks.PostToolUse ?? [];
  assert.equal(postGroups.length, 1, 'PostToolUse must have one group');
  const postCmds = postGroups.flatMap((g) => (g.hooks ?? []).map((h) => String(h.command ?? '')));
  assert.equal(postCmds.length, 1, `PostToolUse must have one hook command: ${JSON.stringify(postCmds)}`);
  assert.match(postCmds[0], /gate-hook\.mjs"$/);
  assert.ok(!JSON.stringify(doc).includes('orchestrator-brief.mjs'));
});

test('Droid manifest routes PreToolUse through gate-hook plus the Execute-only output-trim wrapper', () => {
  const doc = JSON.parse(readFileSync(join(PLUGIN, 'hooks', 'droid.hooks.json'), 'utf8'));
  const pre = doc.PreToolUse ?? [];
  assert.equal(pre.length, 2, 'PreToolUse must have the dispatcher group plus the Execute output-trim group');
  assert.equal(hookCommands(pre, 'Read').length, 1, 'Read must spawn only the gate dispatcher');
  assert.match(hookCommands(pre, 'Read')[0], /gate-hook\.mjs"$/);
  const cmds = hookCommands(pre, 'Execute');
  assert.equal(cmds.length, 2, `Execute must spawn two commands: ${JSON.stringify(cmds)}`);
  assert.equal(cmds.filter((c) => /gate-hook\.mjs"$/.test(c)).length, 1);
  assert.equal(cmds.filter((c) => /output-trim\.mjs"$/.test(c)).length, 1);
  assert.ok(!JSON.stringify(doc).includes('orchestrator-brief.mjs'));
  assert.ok(!JSON.stringify(doc).includes('--roast-first'));
});

test('ordinary PostToolUse commands do not load verdict modules', () => {
  for (const command of ['ls -la', 'git status --short', 'echo hello']) {
    const r = runHook({
      hook_event_name: 'PostToolUse', tool_name: 'Bash',
      tool_input: { command }, tool_response: { stdout: 'ok', exitCode: 0 }, cwd: HERE,
    });
    assert.equal(r.status, 0);
    assert.equal(r.stdout.trim(), '');
    assert.ok(!String(r.stderr).includes('tna-gate.mjs'),
      `verdict modules loaded for PostToolUse "${command}": ${r.stderr}`);
  }
});

test('bare delegation is denied inside gate-hook without loading the full gate', () => {
  const r = runHook({
    hook_event_name: 'PreToolUse', tool_name: 'Agent',
    tool_input: { prompt: 'just do it' }, cwd: HERE,
  });
  assert.equal(r.status, 0);
  const out = JSON.parse(r.stdout || '{}').hookSpecificOutput;
  assert.equal(out?.permissionDecision, 'deny');
  assert.match(out?.permissionDecisionReason ?? '', /^\[orchestrator-brief\]/);
  assert.ok(!String(r.stderr).includes('tna-gate.mjs'), `full gate loaded for delegation: ${r.stderr}`);
});

test('compliant delegation passes inside gate-hook without loading the full gate', () => {
  const brief = buildBrief({
    scope: ['scripts/'], task: 'write the failing test',
    outcome: 'the behavior is locked by a regression test',
    verify: 'node scripts/hook-dispatcher.test.mjs', timebox: 10,
  });
  const r = runHook({
    hook_event_name: 'PreToolUse', tool_name: 'Agent',
    tool_input: { prompt: brief.prompt }, cwd: HERE,
  });
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim(), '');
  assert.ok(!String(r.stderr).includes('tna-gate.mjs'), `full gate loaded for valid delegation: ${r.stderr}`);
});

test('commit command still hits roast-first inside gate-hook without a flag', () => {
  const outer = mkdtempSync(join(tmpdir(), 'tna-dispatch-outer-'));
  const dir = mkdtempSync(join(tmpdir(), 'tna-dispatch-'));
  try {
    const cleanEnv = { ...process.env };
    for (const key of Object.keys(cleanEnv)) if (/^GIT_(?:DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|NAMESPACE|PREFIX|CONFIG_COUNT|CONFIG_KEY_\d+|CONFIG_VALUE_\d+|CONFIG_PARAMETERS)$/i.test(key)) delete cleanEnv[key];
    spawnSync('git', ['init'], { cwd: outer, env: cleanEnv });
    spawnSync('git', ['init'], { cwd: dir, env: cleanEnv });
    mkdirSync(join(dir, 'src', 'sync'), { recursive: true });
    writeFileSync(join(dir, 'src', 'sync', 'e.ts'), 'e');
    mkdirSync(join(dir, '.trust'), { recursive: true });
    writeFileSync(join(dir, '.trust', 'roast-first.json'), JSON.stringify({ churnSources: ['src/sync/**'] }));
    spawnSync('git', ['add', '.'], { cwd: dir, env: cleanEnv });
    const hookEnv = { ...process.env, GIT_INDEX_FILE: join(outer, '.git', 'index') };
    const r = runHook({
      hook_event_name: 'PreToolUse', tool_name: 'Bash',
      tool_input: { command: 'git commit -m x' }, cwd: dir,
    }, hookEnv);
    const out = JSON.parse(r.stdout || '{}').hookSpecificOutput;
    assert.equal(out?.permissionDecision, 'deny');
    assert.match(out?.permissionDecisionReason ?? '', /roast-first: this commit touches measured churn sources/);
  } finally {
    rmSync(outer, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});
