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
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scanSkillDirs } from './skill-registry.mjs';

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
