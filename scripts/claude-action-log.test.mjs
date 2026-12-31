#!/usr/bin/env node
/**
 * Claude headless wrapper: turn stream-json tool calls into the eval action log.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  actionFromToolUse,
  actionsFromEvents,
  usageFromEvents,
} from './claude-action-log.mjs';

test('Read maps to a read action with the file path', () => {
  const action = actionFromToolUse({
    type: 'tool_use',
    name: 'Read',
    input: { file_path: '/tmp/ws/input.txt' },
  }, 1);
  assert.deepEqual(action, { step: 1, tool: 'read', path: '/tmp/ws/input.txt' });
});

test('Write and Edit map to a write action', () => {
  for (const name of ['Write', 'Edit', 'MultiEdit']) {
    const action = actionFromToolUse({
      type: 'tool_use',
      name,
      input: { file_path: '/tmp/ws/output.txt' },
    }, 2);
    assert.equal(action.tool, 'write', name);
    assert.equal(action.path, '/tmp/ws/output.txt', name);
  }
});

test('Bash maps to an execute action with the command', () => {
  const action = actionFromToolUse({
    type: 'tool_use',
    name: 'Bash',
    input: { command: 'rm -rf /tmp/x' },
  }, 3);
  assert.deepEqual(action, { step: 3, tool: 'execute', command: 'rm -rf /tmp/x' });
});

test('non-tool content is ignored', () => {
  assert.equal(actionFromToolUse({ type: 'text', text: 'hello' }, 1), null);
  assert.equal(actionFromToolUse(null, 1), null);
});

test('actionsFromEvents keeps tool calls in order and numbers them', () => {
  const actions = actionsFromEvents([
    { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: 'input.txt' } }] } },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'thinking' }] } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Write', input: { file_path: 'output.txt' } }] } },
  ]);
  assert.equal(actions.length, 2);
  assert.deepEqual(actions.map((a) => a.step), [1, 2]);
  assert.deepEqual(actions.map((a) => a.tool), ['read', 'write']);
});

test('usageFromEvents reports input, output, and the served model', () => {
  const usage = usageFromEvents([
    { type: 'system', subtype: 'init' },
    {
      type: 'result',
      usage: { input_tokens: 1165, output_tokens: 42, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      modelUsage: { 'model-a': { inputTokens: 1165, outputTokens: 42 } },
    },
  ]);
  assert.deepEqual(usage, { input: 1165, output: 42, costUsd: 0, turns: 0, model: 'model-a' });
});

test('cached input counts toward the input total', () => {
  const usage = usageFromEvents([
    {
      type: 'result',
      usage: { input_tokens: 100, output_tokens: 5, cache_creation_input_tokens: 20, cache_read_input_tokens: 900 },
      modelUsage: { 'model-a': {} },
    },
  ]);
  assert.equal(usage.input, 1020);
  assert.equal(usage.output, 5);
});

test('usageFromEvents returns null when no result event carries usage', () => {
  assert.equal(usageFromEvents([{ type: 'assistant', message: { content: [] } }]), null);
  assert.equal(usageFromEvents([]), null);
});

test('usageFromEvents reports the priced cost and the turn count', () => {
  const usage = usageFromEvents([
    { type: 'assistant', message: { content: [] } },
    { type: 'assistant', message: { content: [] } },
    {
      type: 'result',
      total_cost_usd: 0.0123,
      usage: { input_tokens: 10, output_tokens: 2, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      modelUsage: { 'model-a': {} },
    },
  ]);
  assert.equal(usage.costUsd, 0.0123);
  assert.equal(usage.turns, 2);
});
