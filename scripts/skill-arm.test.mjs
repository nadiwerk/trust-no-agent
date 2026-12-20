#!/usr/bin/env node
/**
 * Skill-arm comparison: does a skill text change the pass rate?
 *
 * Control and treatment run the same cases and the same agent template; the
 * only difference is whether {skill} expands to the skill file flag.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildArmCommand,
  compareArms,
} from './skill-arm.mjs';

test('treatment command carries the skill flag, control command does not', () => {
  const template = 'agent --flag {skill} "$TNA_PROMPT"';
  const treatment = buildArmCommand(template, '/skills/expect-fail/SKILL.md', true);
  const control = buildArmCommand(template, '/skills/expect-fail/SKILL.md', false);
  assert.match(treatment, /--append-system-prompt-file \/skills\/expect-fail\/SKILL\.md/);
  assert.doesNotMatch(control, /append-system-prompt-file/);
  assert.equal(control, 'agent --flag "$TNA_PROMPT"');
});

test('a template without the skill placeholder is rejected', () => {
  assert.throws(
    () => buildArmCommand('agent "$TNA_PROMPT"', '/skills/x/SKILL.md', true),
    /placeholder/,
  );
});

test('compareArms reports a treatment lift and per-case counts', () => {
  const control = [
    { id: 'a', pass: false },
    { id: 'b', pass: true },
    { id: 'c', pass: false },
    { id: 'd', pass: true },
  ];
  const treatment = [
    { id: 'a', pass: true },
    { id: 'b', pass: true },
    { id: 'c', pass: true },
    { id: 'd', pass: true },
  ];
  const result = compareArms(control, treatment);
  assert.equal(result.delta, 0.5);
  assert.equal(result.direction, 'treatment-better');
  assert.equal(result.perCase.a.control.passes, 0);
  assert.equal(result.perCase.a.treatment.passes, 1);
});

test('compareArms marks a difference smaller than the floor as below resolution', () => {
  const control = Array.from({ length: 6 }, (_, i) => ({ id: `c${i}`, pass: i < 3 }));
  const treatment = Array.from({ length: 6 }, (_, i) => ({ id: `c${i}`, pass: i < 4 }));
  const result = compareArms(control, treatment);
  assert.ok(result.delta > 0);
  assert.equal(result.verdict, 'below-resolution');
});

test('compareArms reports no difference when the arms match', () => {
  const rows = [
    { id: 'a', pass: true },
    { id: 'b', pass: false },
  ];
  const result = compareArms(rows, rows.map((row) => ({ ...row })));
  assert.equal(result.delta, 0);
  assert.equal(result.direction, 'no-difference');
  assert.equal(result.verdict, 'no-difference');
});
