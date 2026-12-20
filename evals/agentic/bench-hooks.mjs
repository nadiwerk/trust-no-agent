// Serial fresh-process measurement, not a prediction of host scheduling.
import { spawnSync } from 'node:child_process';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';

const plugin = fileURLToPath(new URL('../../plugin/', import.meta.url));
const manifest = JSON.parse(readFileSync(join(plugin, 'hooks/droid.hooks.json'), 'utf8'));
const cwd = mkdtempSync(join(tmpdir(), 'tna-bench-'));
try {
  const events = ['PreToolUse', 'PostToolUse'].flatMap(event => manifest[event]
    .filter(group => new RegExp(group.matcher ?? '').test('Read'))
    .flatMap(group => group.hooks.map(({ command }) => {
      const match = /^node "\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/([\w-]+\.mjs)"( --[\w-]+)?$/.exec(command);
      if (!match) throw Error(`Unsupported hook: ${command}`);
      const args = [join(plugin, 'scripts', match[1])];
      if (match[2]) args.push(match[2].trim());
      const input = JSON.stringify({ hook_event_name: event, cwd, tool_name: 'Read',
        tool_input: { file_path: join(cwd, 'README.md') },
        ...(event === 'PostToolUse' && { tool_response: { content: 'fixture' } }) });
      return { args, input };
    })));
  if (!events.length) throw Error('No hooks measured');
  const samples = Array.from({ length: 21 }, () => {
    const start = performance.now();
    for (const { args, input } of events) {
      const r = spawnSync(process.execPath, args, { input, cwd, encoding: 'utf8', timeout: 15000,
        env: { ...process.env, HOME: cwd, DEVIN_PROJECT_DIR: cwd, CLAUDE_PLUGIN_ROOT: plugin } });
      if (r.status !== 0 || r.stdout.trim() || r.stderr.trim()) throw Error(String(r.error || r.stderr || r.stdout || r.status));
    }
    return Math.round(performance.now() - start);
  });
  const first = samples[0];
  samples.sort((a, b) => a - b);
  console.log({ node: process.version, processes: events.length, unit: 'ms/Read', first,
    median: samples[10], p95: samples[19], max: samples[20] });
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
