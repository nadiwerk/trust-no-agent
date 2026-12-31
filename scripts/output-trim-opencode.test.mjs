#!/usr/bin/env node
/**
 * output-trim-opencode.test.mjs — OpenCode shared-engine contract tests:
 * narrow allowlist parity, hard-blocked notebook_write, explicit env/stateDir
 * config semantics, same-callId dedup, and plugin callID wiring.
 * Run: node scripts/output-trim-opencode.test.mjs
 */
import { trimTextForOpencode } from './output-trim-hook.mjs';
import { mkdtempSync, writeFileSync, mkdirSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

// ---- K. OpenCode runs on the shared engine (no vendored compressor) ----
{
  const pluginDir = join(process.cwd(), '.opencode', 'plugins', 'tna-gate');
  check('K1 OpenCode plugin ships the shared engine and no vendored copy',
    existsSync(join(pluginDir, 'output-trim-hook.mjs')) &&
      existsSync(join(pluginDir, 'output-trim-runtime.mjs')) &&
      existsSync(join(pluginDir, 'output-trim-core.mjs')) &&
      !existsSync(join(pluginDir, 'output-trim')), pluginDir);
  const kdir = mkdtempSync(join(tmpdir(), 'output-trim-opencode-'));
  const kstate = join(kdir, 'state');
  mkdirSync(kstate, { recursive: true });
  const envKeys = [
    'OUTPUT_TRIM', 'OUTPUT_TRIM_STATE_DIR', 'OUTPUT_TRIM_FLAG_PATH', 'OUTPUT_TRIM_COMPRESS',
    'OUTPUT_TRIM_DEFAULT_MODE', 'OUTPUT_TRIM_MAX_CHARS', 'OUTPUT_TRIM_HEAD_LINES',
    'OUTPUT_TRIM_TAIL_LINES', 'OUTPUT_TRIM_TOOLS', 'OUTPUT_TRIM_DEDUP', 'OUTPUT_TRIM_SPILL',
    'OUTPUT_TRIM_SCRUB',
  ];
  const savedEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  for (const key of envKeys) delete process.env[key];
  try {
    const kenv = { ...process.env, OUTPUT_TRIM_STATE_DIR: kstate };
    const call = (tool, text, extra = {}) => trimTextForOpencode(tool, text, {
      cwd: kdir, sessionId: 'ks', home: kdir, env: kenv, ...extra,
    });
    const big = Array.from({ length: 220 }, (_, i) => `line ${i} ` + 'a'.repeat(80))
      .map((l, i) => (i === 123 ? 'ERROR: shared engine keeps failure line' : l)).join('\n');
    const out = call('bash', big);
    check('K2 shared OpenCode trim compresses and salvages failures',
      typeof out === 'string' && out.length < big.length && out.includes('ERROR: shared engine keeps failure line'),
      typeof out === 'string' ? `${big.length} -> ${out.length}` : String(out));
    check('K3 shared OpenCode trim never rewrites read output', call('read', big) === null);
    const longLines = Array.from({ length: 200 }, (_, i) => `long ${i} ` + 'y'.repeat(700)).join('\n');
    const bounded = call('bash', longLines, { sessionId: 'kl' });
    check('K4 OpenCode rebound output stays within maxChars',
      typeof bounded === 'string' && bounded.length <= 8000 && longLines.length > 8000,
      typeof bounded === 'string' ? `${longLines.length} -> ${bounded.length}` : String(bounded));
    check('K5 OpenCode defaultMode=off disables compression',
      call('bash', big, { sessionId: 'km', env: { ...kenv, OUTPUT_TRIM_DEFAULT_MODE: 'off' } }) === null);
    writeFileSync(join(kstate, 'output-trim.json'), JSON.stringify({ enabled: false }));
    check('K6 shared output-trim config kill switch disables OpenCode compression',
      call('bash', big, { sessionId: 'kc' }) === null);
    const koff = join(kdir, 'state-off');
    mkdirSync(koff, { recursive: true });
    check('K6b opts env OUTPUT_TRIM=0 disables OpenCode compression without process.env',
      call('bash', big, { sessionId: 'ke', env: { ...kenv, OUTPUT_TRIM_STATE_DIR: koff, OUTPUT_TRIM: '0' } }) === null);
    const klimits = join(kdir, 'state-limits');
    mkdirSync(klimits, { recursive: true });
    const tight = call('bash', longLines, {
      sessionId: 'klt', env: { ...kenv, OUTPUT_TRIM_STATE_DIR: klimits, OUTPUT_TRIM_MAX_CHARS: '1200' },
    });
    check('K6c opts env limits are honored without process.env',
      typeof tight === 'string' && tight.length <= 1200,
      typeof tight === 'string' ? `${longLines.length} -> ${tight.length}` : String(tight));
    const kallow = join(kdir, 'state-allow');
    mkdirSync(kallow, { recursive: true });
    const allowEnv = { ...kenv, OUTPUT_TRIM_STATE_DIR: kallow };
    const leaked = ['task', 'exec', 'execute', 'powershell', 'web_fetch', 'web_search', 'mcp__server_tool']
      .filter((tool) => call(tool, big, { sessionId: 'ka', env: allowEnv }) !== null);
    check('K7 OpenCode default allowlist refuses task/exec/MCP tools', leaked.length === 0, leaked.join(','));
    const overrideOut = call('task', big, {
      sessionId: 'ko', env: { ...allowEnv, OUTPUT_TRIM_COMPRESS_TOOLS: 'task' },
    });
    check('K8 OpenCode explicit tool override allows a listed tool',
      typeof overrideOut === 'string' && overrideOut.length < big.length,
      typeof overrideOut === 'string' ? `${big.length} -> ${overrideOut.length}` : String(overrideOut));
    check('K8b allowlist override cannot unlock notebook_write',
      call('notebook_write', big, {
        sessionId: 'kn', env: { ...allowEnv, OUTPUT_TRIM_COMPRESS_TOOLS: 'notebook_write' },
      }) === null);
    const kdedup = join(kdir, 'state-dedup');
    mkdirSync(kdedup, { recursive: true });
    const dedupEnv = { ...kenv, OUTPUT_TRIM_STATE_DIR: kdedup };
    const dedupBig = Array.from({ length: 220 }, (_, i) => `dedup ${i} ` + 'b'.repeat(80)).join('\n');
    const dCall = (callId) => call('bash', dedupBig, { sessionId: 'kd', callId, env: dedupEnv });
    const d1 = dCall('call-a');
    const d2 = dCall('call-a');
    const d3 = dCall('call-b');
    check('K9 OpenCode same callID is not treated as a duplicate',
      typeof d1 === 'string' && typeof d2 === 'string' && !d2.includes('byte-identical') && d2.length < dedupBig.length,
      `d1=${String(d1).slice(0, 60)} d2=${String(d2).slice(0, 80)}`);
    check('K9b OpenCode different callID still returns the duplicate marker',
      typeof d3 === 'string' && d3.includes('byte-identical'), String(d3).slice(0, 120));
    const pluginSource = readFileSync(join(pluginDir, 'index.js'), 'utf8');
    check('K10 OpenCode plugin forwards callID to the shared trim seam',
      /callId:\s*input\?\.callID/.test(pluginSource));
  } finally {
    for (const key of envKeys) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  }
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
