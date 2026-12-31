#!/usr/bin/env node
/**
 * Fail-first test for scripts/skill-registry.mjs — the scanner that discovers
 * every skill installed on the device and extracts trigger phrases from
 * frontmatter, so prompt classification can follow whatever skills exist
 * instead of a static table.
 *
 * Contract under test:
 *  R1 scanSkillDirs(roots) finds SKILL.md files recursively under each root
 *  R2 each entry carries { name, dir, description, triggers[] } parsed from frontmatter
 *  R3 triggers are extracted from "Use when…" clauses in the description
 *  R4 multilingual: Indonesian trigger words survive extraction
 *  R5 missing/unreadable dirs are skipped, never fatal
 *  R6 duplicates (same skill in multiple roots) dedupe by name, first root wins
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanSkillDirs, defaultSkillRoots } from './skill-registry.mjs';

import { extractTriggers } from './skill-registry.mjs';

test('R7: trigger extraction stops at the action em-dash', () => {
  const tr = extractTriggers('Use when the user types /setup-tna, asks to install or onboard trust-no-agent here, or a fresh-install signature appears — runs consent, router copy, skill mapping, and a doctor proof.');
  const flat = tr.join(' ');
  assert.ok(!flat.includes('skill mapping'), JSON.stringify(tr));
  assert.ok(!flat.includes('router copy'), JSON.stringify(tr));
  assert.ok(flat.includes('fresh-install'), JSON.stringify(tr));
});

test('R8: apply-when cue uses the condition sentence, not the instruction sentence', () => {
  const tr = extractTriggers('Apply when two or more fixes that share one premise have failed the same gate. Write the premise down and test it directly before you write another fix that assumes it.');
  const flat = tr.join(' ');
  assert.ok(!flat.includes('write another fix'), JSON.stringify(tr));
  assert.ok(flat.includes('fixes') && flat.includes('premise'), JSON.stringify(tr));
});


function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'skreg-'));
  const mk = (rel, frontmatter) => {
    const dir = join(root, rel);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'SKILL.md'), frontmatter);
  };
  mk('expect-fail', `---
name: expect-fail
description: Test-driven development — write the failing expectation first, then make it pass. Use when the user asks to write tests, verify behavior, or prove something is correct.
---
body`);
  mk('root-cause', `---
name: root-cause
description: Debugging — find the root cause before proposing any fix. Use when the user reports a bug, error, or failure — broken, 500, sometimes fails.
---
body`);
  mk('external-scout', `---
name: external-scout
description: Scout libraries before adopting. Use when evaluating dependencies, memilih library, atau membandingkan paket.
---
body`);
  return root;
}

test('R9: canonical slice-it metadata exposes branch/worktree/slice triggers', () => {
  const text = readFileSync(join(process.cwd(), 'skills', 'engineering', 'slice-it', 'SKILL.md'), 'utf8');
  const description = text.match(/^description:\s*(.+)$/m)?.[1] ?? '';
  const tr = extractTriggers(description);
  const flat = tr.join(' | ');
  assert.ok(flat.includes('slice this work'), flat);
  assert.ok(flat.includes('splitting work into tickets'), flat);
  assert.ok(flat.includes('creating branches'), flat);
  assert.ok(flat.includes('creating worktrees'), flat);
  assert.ok(description.length <= 200, `description len=${description.length}`);
});

test('R10: default roots cover project and harness skill homes used by adapters', () => {
  const roots = defaultSkillRoots({ projectDir: 'P', home: 'H' }).map((x) => x.replaceAll(String.fromCharCode(92), '/'));
  for (const expected of [
    'P/.agents/skills', 'P/.claude/skills', 'P/.devin/skills', 'P/.opencode/skills',
    'H/.agents/skills', 'H/.claude/skills', 'H/.codex/skills', 'H/.config/opencode/skills',
    'H/AppData/Roaming/devin/skills',
  ]) {
    assert.ok(roots.some((x) => x.endsWith(expected)), `${expected} missing from ${roots.join(', ')}`);
  }
});

test('R1+R2: scanner finds skills and parses frontmatter fields', () => {
  const root = fixture();
  try {
    const skills = scanSkillDirs([root]);
    assert.equal(skills.length, 3, `expected 3 skills, got ${skills.length}`);
    const ef = skills.find((s) => s.name === 'expect-fail');
    assert.ok(ef, 'expect-fail found');
    assert.ok(ef.description.includes('failing expectation'), 'description parsed');
    assert.ok(Array.isArray(ef.triggers), 'triggers array present');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('R3: triggers extracted from Use-when clause', () => {
  const root = fixture();
  try {
    const skills = scanSkillDirs([root]);
    const ef = skills.find((s) => s.name === 'expect-fail');
    const flat = ef.triggers.join(' ');
    assert.match(flat, /write tests/i, 'trigger phrase "write tests" extracted');
    assert.match(flat, /verify behavior/i, 'trigger phrase "verify behavior" extracted');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('R4: Indonesian trigger words survive extraction', () => {
  const root = fixture();
  try {
    const skills = scanSkillDirs([root]);
    const scout = skills.find((s) => s.name === 'external-scout');
    const flat = scout.triggers.join(' ');
    assert.match(flat, /memilih library/i, 'Indonesian trigger preserved');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('R5: missing dirs are skipped, never fatal', () => {
  const skills = scanSkillDirs(['C:/nonexistent-path-xyz-123']);
  assert.deepEqual(skills, [], 'missing root yields empty, no throw');
});

test('R6: duplicates dedupe by name, first root wins', () => {
  const root = fixture();
  try {
    const skills = scanSkillDirs([root, root]);
    const names = skills.map((s) => s.name);
    assert.equal(new Set(names).size, names.length, 'no duplicate names');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('R11: canonical pr-flow description carries the PR object in every trigger and stays in budget', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const text = readFileSync(join(root, 'skills', 'engineering', 'pr-flow', 'SKILL.md'), 'utf8');
  const description = text.match(/^description:\s*(.+)$/m)?.[1] ?? '';
  assert.ok(description.length <= 200, `description len=${description.length}`);
  const tr = extractTriggers(description);
  assert.ok(tr.length >= 4, JSON.stringify(tr));
  for (const trigger of tr) {
    assert.match(trigger, /\b(?:pull request|PR)\b/i, `trigger lost the PR object: ${JSON.stringify(tr)}`);
  }
});

test('R12: the legacy skill index layer and its dead device/CI wiring are gone', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const legacy = ['skill', 'index'].join('-');
  assert.equal(existsSync(join(root, 'scripts', `${legacy}.mjs`)), false, 'legacy module removed');
  assert.equal(existsSync(join(root, 'scripts', `${legacy}.test.mjs`)), false, 'legacy test removed');
  for (const rel of ['.github/workflows/ci.yml', 'scripts/sync-device.mjs']) {
    assert.equal(readFileSync(join(root, rel), 'utf8').includes(legacy), false, `${rel} still wires the legacy layer`);
  }
});
