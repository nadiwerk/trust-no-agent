#!/usr/bin/env node
/**
 * Claude headless wrapper: turn stream-json tool calls into the eval action log.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  actionFromToolUse,
  actionsFromEvents,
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
