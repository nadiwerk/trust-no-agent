#!/usr/bin/env node
/**
 * Fail-first tests for registry-driven prompt-time skill recommendations
 * (v1.1.0 ticket 3). Seam: recommendSkillsForPrompt(prompt, options) scans or
 * accepts registry entries and returns bounded recommendation text; formatting
 * is separately testable through formatSkillRecommendations(hits, options).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

let mod = null;
try { mod = await import('./skill-recommendation.mjs'); } catch { /* red state pins the missing seam */ }

test('T1 seam exists with pure formatter and prompt entry point', () => {
  assert.ok(mod, 'skill-recommendation.mjs exists');
  assert.equal(typeof mod.formatSkillRecommendations, 'function');
  assert.equal(typeof mod.recommendSkillsForPrompt, 'function');
  assert.ok(Number.isFinite(mod.RECOMMENDATION_BUDGET), 'budget constant exported');
});

test('T2 formatter recommends names only, never evidence, skill bodies, or paths', () => {
  if (!mod?.formatSkillRecommendations) return;
  const text = mod.formatSkillRecommendations([
    { name: 'slice-it', matched: ['creating branches'] },
    { name: 'pr-flow', matched: ['creating a pull request'] },
  ]);
  assert.match(text, /skill recommendations/i);
  assert.match(text, /slice-it/);
  assert.match(text, /<tna-skill-rec>/, 'retry-safe marker wrapper present');
  assert.doesNotMatch(text, /creating branches|creating a pull request/);
  assert.doesNotMatch(text, /SKILL\.md|C:|\.agents[\/]skills|Classify says/i);
  assert.ok(text.length <= mod.RECOMMENDATION_BUDGET, `len=${text.length}`);
});

test('T3 formatter enforces cap and byte/character budget', () => {
  if (!mod?.formatSkillRecommendations) return;
  const hits = ['one', 'two', 'three', 'four', 'five'].map((name) => ({ name, matched: ['x'.repeat(120)] }));
  const capped = mod.formatSkillRecommendations(hits, { cap: 3, budget: 500 });
  assert.equal((capped.match(/^- `/gm) ?? []).length, 3, capped);
  assert.ok(!capped.includes('`four`'), capped);
  const tight = mod.formatSkillRecommendations(hits, { cap: 5, budget: 180 });
  assert.ok(tight.length <= 180, `len=${tight.length}: ${tight}`);
  assert.ok(!tight.includes('`five`'), tight);
});

function skillRoot() {
  const root = mkdtempSync(join(tmpdir(), 'skrec-'));
  const dir = join(root, 'slice-it');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'SKILL.md'), `---
name: slice-it
description: Use for 'slice this work' or when splitting work into tickets, creating branches, creating worktrees, or starting full/loop work — propose the split table before file changes.
---
Classify says what kind of work this is; this body must never be injected wholesale.
`);
  return root;
}

test('T4 registry scan + matcher recommends slice-it for direct EN/ID branch/worktree/slice prompts', () => {
  if (!mod?.recommendSkillsForPrompt) return;
  const root = skillRoot();
  try {
    for (const prompt of [
      'buat branch dan worktree untuk fitur ini',
      'create a branch and worktree for this feature',
      'split this into tickets and branches',
      'pecah pekerjaan ini jadi tiket dan PR',
      'buat worktree',
      'slice this work',
    ]) {
      const out = mod.recommendSkillsForPrompt(prompt, { roots: [root] });
      assert.ok(out.hits.some((h) => h.name === 'slice-it'), `${prompt} -> ${JSON.stringify(out)}`);
      assert.match(out.text, /slice-it/, prompt);
      assert.ok(out.text.length <= mod.RECOMMENDATION_BUDGET, `${prompt} len=${out.text.length}`);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('T5 neutral and negated lifecycle mentions stay silent', () => {
  if (!mod?.recommendSkillsForPrompt) return;
  const root = skillRoot();
  try {
    for (const prompt of [
      'what time is it in Jakarta?',
      'jangan buat branch atau worktree dulu',
      'do not create a branch for this',
    ]) {
      const out = mod.recommendSkillsForPrompt(prompt, { roots: [root] });
      assert.deepEqual(out.hits, [], `${prompt} -> ${JSON.stringify(out)}`);
      assert.equal(out.text, '', prompt);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('T6 exclusions dedupe skills already named by another gate; scanner failure fails open', () => {
  if (!mod?.recommendSkillsForPrompt) return;
  const root = skillRoot();
  try {
    const excluded = mod.recommendSkillsForPrompt('buat branch untuk fitur ini', { roots: [root], exclude: ['slice-it'] });
    assert.deepEqual(excluded.hits, []);
    assert.equal(excluded.text, '');
    const broken = mod.recommendSkillsForPrompt('buat branch untuk fitur ini', { roots: [join(root, 'missing')] });
    assert.deepEqual(broken.hits, []);
    assert.equal(broken.text, '');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('T7 the shipped root-cause description recommends root-cause for an Indonesian failure prompt', () => {
  if (!mod?.recommendSkillsForPrompt) return;
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'skills', 'engineering');
  const out = mod.recommendSkillsForPrompt('Login kadang gagal 500 setelah deploy; kenapa?', { roots: [root] });
  assert.ok(out.hits.some((h) => h.name === 'root-cause'), JSON.stringify(out));
  assert.match(out.text, /root-cause/, out.text);
});

test('T8 the real pr-flow skill routes common EN/ID PR lifecycle prompts', () => {
  if (!mod?.recommendSkillsForPrompt) return;
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'skills', 'engineering');
  for (const prompt of [
    'siapkan pull request lalu commit',
    'pull request',
    'merge pull request',
    'review PR',
    'buka PR',
  ]) {
    const out = mod.recommendSkillsForPrompt(prompt, { roots: [root] });
    const prHits = out.hits.filter((h) => h.name === 'pr-flow');
    assert.equal(prHits.length, 1, `${prompt} -> ${JSON.stringify(out)}`);
    assert.equal((out.text.match(/`pr-flow`/g) ?? []).length, 1, `${prompt} text=${out.text}`);
    assert.ok(out.hits[0].name === 'pr-flow', `${prompt} ranked ${JSON.stringify(out.hits)}`);
  }
});

test('T9 pr-flow stays silent on neutral prompts and bare-PR/branch noise', () => {
  if (!mod?.recommendSkillsForPrompt) return;
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'skills', 'engineering');
  for (const prompt of [
    'what time is it in Jakarta?',
    'pr numbers in the report',
    'pr kg',
    'merge the branch',
    'review the branch',
    'buka halaman pengaturan',
  ]) {
    const out = mod.recommendSkillsForPrompt(prompt, { roots: [root] });
    assert.ok(!out.hits.some((h) => h.name === 'pr-flow'), `${prompt} -> ${JSON.stringify(out)}`);
  }
});

test('T10 pr-flow skill, mandatory-gate, and registry rules share one source and parity', async () => {
  if (!mod?.recommendSkillsForPrompt) return;
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'skills', 'engineering');
  const { PR_FLOW_RULES, KEYWORD_TABLES, classifyPrompt } = await import('./mandatory-gate.mjs');
  const { buildPromptContext } = await import('./gate-prompt.mjs');
  assert.ok(PR_FLOW_RULES && Array.isArray(PR_FLOW_RULES.vocabulary) && Array.isArray(PR_FLOW_RULES.keywords), 'PR_FLOW_RULES exported');
  assert.deepEqual(PR_FLOW_RULES.keywords, KEYWORD_TABLES['pr-flow']);
  const { readFileSync } = await import('node:fs');
  const desc = readFileSync(join(root, 'pr-flow', 'SKILL.md'), 'utf8');
  const description = desc.match(/^description:\s*(.+)$/m)?.[1] ?? '';
  const flat = description.toLowerCase();
  for (const term of PR_FLOW_RULES.vocabulary) {
    assert.ok(flat.includes(term), `description missing vocabulary "${term}": ${description}`);
  }
  for (const prompt of ['siapkan pull request lalu commit', 'pull request', 'merge pull request', 'review PR', 'buka PR']) {
    assert.equal(classifyPrompt(prompt)['pr-flow'], true, `classifyPrompt(${prompt})`);
    const out = mod.recommendSkillsForPrompt(prompt, { roots: [root] });
    assert.ok(out.hits.some((h) => h.name === 'pr-flow'), `registry ${prompt} -> ${JSON.stringify(out)}`);
    const projectRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
    const ctx = String(buildPromptContext(prompt, projectRoot) ?? '');
    const named = ctx.match(/\*\*pr-flow\*\*|`pr-flow`/g) ?? [];
    assert.equal(named.length, 1, `${prompt} context names pr-flow once:\n${ctx}`);
  }
});

test('T11 the real roast-my-code description routes improvement prompts', async () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'skills', 'engineering');
  const { classifyPrompt } = await import('./mandatory-gate.mjs');
  const { readFileSync } = await import('node:fs');
  const desc = readFileSync(join(root, 'roast-my-code', 'SKILL.md'), 'utf8');
  assert.match(desc, /improvement/i);
  assert.match(desc, /faster/i);
  for (const prompt of [
    'make this app faster and cut cost',
    'do a broad improvement pass on tests',
    'remove slop from the parser',
    'audit the quality of this module',
    'fix flaky tests',
  ]) {
    assert.equal(classifyPrompt(prompt)['roast-my-code'], true, `classifyPrompt(${prompt})`);
    const out = mod.recommendSkillsForPrompt(prompt, { roots: [root] });
    assert.ok(out.hits.some((h) => h.name === 'roast-my-code'), `registry ${prompt} -> ${JSON.stringify(out)}`);
  }
  for (const prompt of ['rename the variable', 'write tests for login and fix the bug']) {
    const neutral = mod.recommendSkillsForPrompt(prompt, { roots: [root] });
    assert.ok(!neutral.hits.some((h) => h.name === 'roast-my-code'), `registry ${prompt} -> ${JSON.stringify(neutral)}`);
  }
});
