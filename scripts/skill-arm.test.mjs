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

test('legacy runs count only toward combined, not unmeasured dimensions', () => {
  const row = { id: 'a', pass: false };
  const report = compareArms([row], [{ ...row, outcomePass: true, processPass: false }]);
  assert.deepEqual(report.control.overall.metrics, { outcome: [0, 0], process: [0, 0], combined: [0, 1] });
  assert.deepEqual(report.treatment.overall.metrics.outcome, [1, 1]);
  assert.equal(report.delta, 0);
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

test('compareArms totals token cost per arm and per verified pass', () => {
  const control = [
    { id: 'a', pass: true, usage: { input: 100, output: 20 } },
    { id: 'b', pass: false, usage: { input: 100, output: 20 } },
  ];
  const treatment = [
    { id: 'a', pass: true, usage: { input: 300, output: 60 } },
    { id: 'b', pass: true, usage: { input: 300, output: 60 } },
  ];
  const result = compareArms(control, treatment);
  assert.equal(result.cost.control.tokens, 240);
  assert.equal(result.cost.control.known, 2);
  assert.equal(result.cost.treatment.tokens, 720);
  assert.equal(result.cost.treatment.known, 2);
  assert.equal(result.cost.control.perPass, 240);
  assert.equal(result.cost.treatment.perPass, 360);
});

test('compareArms names the served models behind the tokens', () => {
  const control = [{ id: 'a', pass: true, usage: { input: 10, output: 1, model: 'model-a' } }];
  const treatment = [{ id: 'a', pass: true, usage: { input: 20, output: 2, model: 'model-a' } }];
  const result = compareArms(control, treatment);
  assert.deepEqual(result.models, ['model-a']);
});

test('compareArms prices the arm in dollars as well as tokens', () => {
  const control = [
    { id: 'a', pass: true, usage: { input: 100, output: 20, costUsd: 0.01 } },
    { id: 'b', pass: false, usage: { input: 100, output: 20, costUsd: 0.01 } },
  ];
  const treatment = [
    { id: 'a', pass: true, usage: { input: 300, output: 60, costUsd: 0.03 } },
    { id: 'b', pass: true, usage: { input: 300, output: 60, costUsd: 0.03 } },
  ];
  const result = compareArms(control, treatment);
  assert.equal(result.cost.control.usd, 0.02);
  assert.equal(result.cost.treatment.usd, 0.06);
  assert.equal(result.cost.treatment.usdPerPass, 0.03);
});

test('missing usage counts as unknown, never as zero', () => {
  const control = [
    { id: 'a', pass: true, usage: { input: 50, output: 10 } },
    { id: 'b', pass: true },
  ];
  const treatment = [
    { id: 'a', pass: true },
    { id: 'b', pass: true },
  ];
  const result = compareArms(control, treatment);
  assert.equal(result.cost.control.known, 1);
  assert.equal(result.cost.control.tokens, 60);
  assert.equal(result.cost.treatment.known, 0);
  assert.equal(result.cost.treatment.tokens, 0);
  assert.equal(result.cost.treatment.perPass, null);
});
