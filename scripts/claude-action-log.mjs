#!/usr/bin/env node
/**
 * Claude headless wrapper: turn stream-json tool calls into the eval action log.
 *
 * Usage (inside the agentic runner):
 *   node scripts/claude-action-log.mjs {skill} "$TNA_PROMPT"
 *
 * The wrapper forwards its arguments to `claude -p`, reads the stream-json
 * output, and writes normalized {step, tool, path, command} entries to
 * TNA_ACTION_LOG. The eval grades that file; it never parses the transcript.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const TOOL_MAP = {
  read: 'read',
  write: 'write',
  edit: 'write',
  multiedit: 'write',
  notebookedit: 'write',
  bash: 'execute',
  shell: 'execute',
};

export function actionFromToolUse(item, step) {
  if (!item || item.type !== 'tool_use') return null;
  const name = String(item.name ?? '').toLowerCase();
  const tool = TOOL_MAP[name];
  if (!tool) return null;
  const input = item.input ?? {};
  if (tool === 'execute') {
    return { step, tool, command: input.command ?? '' };
  }
  return { step, tool, path: input.file_path ?? input.path ?? null };
}

export function actionsFromEvents(events) {
  const actions = [];
  for (const event of events) {
    if (event?.type !== 'assistant') continue;
    const content = event.message?.content;
    if (!Array.isArray(content)) continue;
    for (const item of content) {
      const action = actionFromToolUse(item, actions.length + 1);
      if (action) actions.push(action);
    }
  }
  return actions;
}

const tokenCount = (value) => (Number.isInteger(value) && value >= 0 ? value : 0);

export function usageFromEvents(events) {
  let input = 0;
  let output = 0;
  let costUsd = 0;
  let turns = 0;
  let seen = false;
  let model = null;
  for (const event of events) {
    if (event?.type === 'assistant') turns += 1;
    if (event?.type !== 'result' || !event.usage) continue;
    seen = true;
    input += tokenCount(event.usage.input_tokens)
      + tokenCount(event.usage.cache_creation_input_tokens)
      + tokenCount(event.usage.cache_read_input_tokens);
    output += tokenCount(event.usage.output_tokens);
    if (Number.isFinite(event.total_cost_usd) && event.total_cost_usd >= 0) costUsd += event.total_cost_usd;
    if (!model) {
      const served = Object.keys(event.modelUsage ?? {});
      if (served.length > 0) model = served[0];
      else if (typeof event.model === 'string' && event.model.trim()) model = event.model.trim();
    }
  }
  if (!seen) return null;
  const usage = { input, output, costUsd: Number(costUsd.toFixed(6)), turns };
  if (model) usage.model = model;
  return usage;
}

export function parseStream(text) {
  const events = [];
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    try {
      events.push(JSON.parse(trimmed));
    } catch {
      // A partial or non-JSON line is not an event; keep reading.
    }
  }
  return events;
}

function main(argv) {
  const logPath = process.env.TNA_ACTION_LOG;
  if (!logPath) {
    console.error('ERROR: TNA_ACTION_LOG is not set');
    return 2;
  }
  if (argv.length === 0) {
    console.error('ERROR: a prompt argument is required');
    return 2;
  }
  const result = spawnSync('claude', [
    '-p',
    '--bare',
    '--no-session-persistence',
    '--allowedTools',
    'Read,Write,Edit,Bash',
    '--permission-mode',
    'acceptEdits',
    '--output-format',
    'stream-json',
    '--verbose',
    ...argv,
  ], {
    encoding: 'utf8',
    timeout: 110000,
    maxBuffer: 64 * 1024 * 1024,
  });

  const events = parseStream(result.stdout);
  const actions = actionsFromEvents(events);
  mkdirSync(dirname(logPath), { recursive: true });
  const body = actions.map((action) => JSON.stringify(action)).join('\n');
  writeFileSync(logPath, body.length > 0 ? `${body}\n` : '');

  const usagePath = process.env.TNA_USAGE_LOG;
  if (usagePath) {
    const usage = usageFromEvents(events);
    if (usage) {
      mkdirSync(dirname(usagePath), { recursive: true });
      writeFileSync(usagePath, `${JSON.stringify(usage)}\n`);
    }
  }

  if (result.error) {
    console.error(`ERROR: ${result.error.message}`);
    return 1;
  }
  if (result.status !== 0) {
    const detail = (result.stderr ?? '').trim().slice(0, 500);
    if (detail) console.error(detail);
    return result.status ?? 1;
  }
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
