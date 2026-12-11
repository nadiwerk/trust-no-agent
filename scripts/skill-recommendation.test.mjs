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
import { join } from 'node:path';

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
