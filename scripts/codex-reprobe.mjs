#!/usr/bin/env node
/**
 * codex-reprobe.mjs — the mechanical re-probe for Codex's PostToolUse recorder.
 *
 * WHY THIS FILE EXISTS. docs/compatibility.md carries an open verdict: the
 * recorder was measured dead on codex-cli 0.163.0 (PostToolUse announced, never
 * spawned), and the re-probe on 0.166.0 was blocked because this machine has no
 * Codex credentials. An open verdict that depends on someone remembering the
 * exact probe shape is a verdict that never closes, so the shape lives here:
 * run this on any machine with a logged-in Codex and it returns an ANSWER, not
 * a retelling.
 *
 * WHAT IT MEASURES, and why each part is load-bearing:
 *   - a MARKER hook (`hook.mjs`) appends its own JSONL *before* answering, so
 *     "did the hook command execute" is provable independently of any output
 *     contract. A hook that is announced but never spawned writes no marker —
 *     that is exactly the 0.163.0 failure.
 *   - an ISOLATED `CODEX_HOME` inside a temp dir, so the probe cannot touch the
 *     operator's real hooks, trust store, or config.
 *   - a `probe.hooks.json` carrying BOTH PreToolUse and PostToolUse. PreToolUse
 *     is the CONTROL: if PreToolUse does not fire either, nothing was delivered
 *     and the PostToolUse result must not be read as "recorder broken".
 *
 * EXIT CODES (the verdict, machine-readable so CI or a human can trust it):
 *   0  PostToolUse SPAWNED the hook command  -> recorder works on this build
 *   1  PreToolUse fired but PostToolUse did not -> recorder broken (the wall)
 *   2  neither fired -> hooks never delivered; NOT a recorder verdict
 *   3  codex could not run (not logged in, missing binary) -> still unproven
 *   4  the harness could not be built (temp dir, write failure)
 *
 * Usage:
 *   node scripts/codex-reprobe.mjs                 # probe, then clean up
 *   node scripts/codex-reprobe.mjs --keep          # leave the scratch dir for inspection
 *   node scripts/codex-reprobe.mjs --json          # machine-readable result on stdout
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

const args = process.argv.slice(2);
const KEEP = args.includes('--keep');
const JSON_OUT = args.includes('--json');

/** The marker hook: prove execution by side effect, never by output shape. */
const HOOK_JS = `import { appendFileSync } from 'node:fs';
let raw = '';
try { for await (const c of process.stdin) raw += c; } catch {}
let p = {};
try { p = JSON.parse(raw); } catch {}
appendFileSync(process.env.PROBE_LOG, JSON.stringify({
  ev: p.hook_event_name || p.event || '?',
  tool: p.tool_name || null,
  cmd: (p.tool_input && p.tool_input.command) || null,
}) + '\\n');
process.stdout.write('{}\\n');
process.exit(0);
`;

const sourceCodexHome = () => process.env.CODEX_HOME || join(homedir(), '.codex');

const readSourceConfig = () => {
  try { return readFileSync(join(sourceCodexHome(), 'config.toml'), 'utf8'); } catch { return ''; }
};

/** Keep only model selection + provider tables so an isolated CODEX_HOME can
 *  still reach a configured OpenAI-compatible provider without inheriting the
 *  operator's projects, hooks trust state, or marketplaces. */
const probeProviderConfig = (config) => {
  const keep = [];
  let inProviders = false;
  for (const line of String(config ?? '').split(/\r?\n/)) {
    const section = /^\s*\[([^\]]+)\]\s*(?:#.*)?$/.exec(line);
    if (section) {
      inProviders = /^model_providers(?:\.|$)/.test(section[1].trim());
      if (inProviders) keep.push(line);
      continue;
    }
    if (inProviders) keep.push(line);
    else if (/^\s*(?:model|model_provider|model_reasoning_effort|model_verbosity)\s*=/.test(line)) keep.push(line);
  }
  return keep.join('\n').trim() ? `${keep.join('\n').trim()}\n` : '';
};

const providerCredentials = (config) => {
  const text = String(config ?? '');
  const envKeys = [...text.matchAll(/^\s*env_key\s*=\s*"([^"]+)"/gm)].map((m) => m[1]);
  const fallback = () => /^\s*(?:experimental_)?(?:bearer_token|api_key)\s*=/m.test(text)
    || Boolean(process.env.CODEX_API_KEY || process.env.OPENAI_API_KEY);
  if (!envKeys.length) {
    // Zero matches is not vacuous: fallback file tokens and process env still decide.
    return fallback();
  }
  return envKeys.some((key) => process.env[key]) || fallback();
};

const buildHarness = (providerConfig = '') => {
  const root = mkdtempSync(join(tmpdir(), 'tna-codex-reprobe-'));
  const home = join(root, 'home');
  const work = join(root, 'work');
  const mkt = join(root, 'marketplace');
  const payload = join(mkt, 'payload');
  const pluginDir = join(home, 'plugins', 'cache', 'tna-reprobe', 'tna-reprobe', '0.0.0');
  mkdirSync(join(payload, '.codex-plugin'), { recursive: true });
  mkdirSync(join(mkt, '.claude-plugin'), { recursive: true });
  mkdirSync(join(pluginDir, '.codex-plugin'), { recursive: true });
  mkdirSync(work, { recursive: true });
  const log = join(root, 'probe.log');
  const hookPath = join(root, 'hook.mjs').replace(/\\/g, '/');
  writeFileSync(join(root, 'hook.mjs'), HOOK_JS);
  // Forward slashes are mandatory: a backslashed path inside JSON is eaten by
  // the parser (measured 2026-11-03 on Claude — the command became a mangled
  // single segment), which looks exactly like a hook that never ran.
  const hooks = {
    hooks: {
      PreToolUse: [{ hooks: [{ type: 'command', command: `node ${hookPath}`, timeout: 20 }] }],
      PostToolUse: [{ hooks: [{ type: 'command', command: `node ${hookPath}`, timeout: 20 }] }],
    },
  };
  const hooksJson = `${JSON.stringify(hooks, null, 2)}\n`;
  const manifest = `${JSON.stringify({
    name: 'tna-reprobe',
    version: '0.0.0',
    description: 'post-tool-use recorder probe (temp, deleted after the run)',
    hooks: ['./probe.hooks.json'],
    $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
  }, null, 2)}\n`;
  const portableManifest = `${JSON.stringify({
    name: 'tna-reprobe',
    version: '0.0.0',
    description: 'post-tool-use recorder probe (temp, deleted after the run)',
  }, null, 2)}\n`;
  for (const dir of [payload, pluginDir]) {
    writeFileSync(join(dir, 'probe.hooks.json'), hooksJson);
    writeFileSync(join(dir, '.codex-plugin', 'plugin.json'), manifest);
    writeFileSync(join(dir, 'plugin.json'), portableManifest);
  }
  writeFileSync(join(mkt, '.claude-plugin', 'marketplace.json'), `${JSON.stringify({
    name: 'tna-reprobe',
    owner: { name: 'tna-probe' },
    plugins: [{ name: 'tna-reprobe', source: './payload', description: 'post-tool-use recorder probe' }],
  }, null, 2)}\n`);
  const pluginConfig = [
    providerConfig.trim(),
    '',
    '[marketplaces.tna-reprobe]',
    'source_type = "local"',
    `source = "${mkt.replace(/\\/g, '/')}"`,
    '',
    '[plugins."tna-reprobe@tna-reprobe"]',
    'enabled = true',
    '',
  ].filter((line, i) => i > 0 || line !== '').join('\n');
  writeFileSync(join(home, 'config.toml'), pluginConfig, { mode: 0o600 });
  try { chmodSync(join(home, 'config.toml'), 0o600); } catch { /* best effort */ }
  return { root, home, work, log, pluginDir };
};

const readMarkers = (log) => {
  if (!existsSync(log)) return [];
  return readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => {
    try { return JSON.parse(l); } catch { return { ev: 'unparsable', raw: l }; }
  });
};

const finish = (code, verdict, detail, extra = {}) => {
  const payload = { verdict, detail, ...extra };
  if (JSON_OUT) process.stdout.write(`${JSON.stringify(payload)}\n`);
  else {
    process.stdout.write(`codex-reprobe: ${verdict}\n`);
    for (const line of detail.split('\n')) process.stdout.write(`  ${line}\n`);
  }
  process.exit(code);
};

const main = () => {
  const shell = process.platform === 'win32';
  const which = spawnSync('codex', ['--version'], { encoding: 'utf8', shell });
  if (which.status !== 0) {
    finish(3, 'UNPROVEN — codex binary not runnable',
      `codex could not be executed: ${String(which.stderr || which.error || '').slice(0, 300)}\n`
      + 'This is an environment block, NOT a recorder verdict: nothing here says the\n'
      + 'recorder works or fails. Install Codex (or fix PATH) and re-run this script.',
      { version: 'unavailable' });
  }
  const version = String(which.stdout || '').trim();

  // Credentials are checked BEFORE the probe, because an unauthenticated run
  // dies at the API call and produces zero hook activity — which would be
  // indistinguishable from "hooks never delivered" if we did not separate them.
  // `login status` only knows ChatGPT/OpenAI login; an OpenAI-compatible
  // provider configured with env_key is authenticated too.
  const status = spawnSync('codex', ['login', 'status'], { encoding: 'utf8', shell });
  const statusText = `${status.stdout || ''}${status.stderr || ''}`;
  const sourceConfig = readSourceConfig();
  const providerConfig = probeProviderConfig(sourceConfig);
  if (/not logged in/i.test(statusText) && !providerCredentials(sourceConfig)) {
    finish(3, 'UNPROVEN — codex has no credentials on this machine',
      `codex ${version}; \`codex login status\` reports "Not logged in" and no configured provider env_key is set.\n`
      + 'This is an environment block, NOT a recorder verdict: nothing here says the\n'
      + 'recorder works or fails. Log in (or configure a provider env_key) and re-run this script.', { version });
  }

  let h;
  try { h = buildHarness(providerConfig); }
  catch (err) { finish(4, 'HARNESS BUILD FAILED', String(err && err.message)); }

  const run = spawnSync('codex', [
    'exec', '--skip-git-repo-check', '--dangerously-bypass-hook-trust',
    'Run exactly this one shell command: echo tna-reprobe-marker',
  ], {
    cwd: h.work,
    encoding: 'utf8',
    shell,
    env: { ...process.env, CODEX_HOME: h.home, PROBE_LOG: h.log },
    timeout: 180000,
  });
  const output = `${run.stdout || ''}${run.stderr || ''}`;
  const markers = readMarkers(h.log);
  const pre = markers.filter((m) => /^pre/i.test(String(m.ev)));
  const post = markers.filter((m) => /^post/i.test(String(m.ev)));
  const extra = {
    version,
    markers: markers.length,
    preToolUse: pre.length,
    postToolUse: post.length,
    kept: KEEP ? h.root : null,
  };
  if (!KEEP) rmSync(h.root, { recursive: true, force: true });

  if (post.length > 0) {
    finish(0, 'RECORDER WORKS — PostToolUse spawned the hook command on this build',
      `codex ${version}: PreToolUse fired ${pre.length}x, PostToolUse fired ${post.length}x.\n`
      + 'docs/compatibility.md known limit 3 can be re-measured; the explicit\n'
      + 'record-test-evidence.mjs door is no longer the ONLY way to open the gate.', extra);
  }
  if (pre.length > 0) {
    finish(1, 'RECORDER STILL BROKEN — PreToolUse fired, PostToolUse never spawned',
      `codex ${version}: PreToolUse fired ${pre.length}x, PostToolUse fired 0x.\n`
      + 'The 0.163.0 wall reproduces on this build: the gate can DENY but only the\n'
      + 'explicit `record-test-evidence.mjs` path can open it.', extra);
  }
  finish(2, 'UNPROVEN — neither hook fired; hooks were not delivered at all',
    `codex ${version}: 0 markers written.\n`
    + 'This is NOT a recorder verdict. The plugin was not registered or not trusted,\n'
    + 'so the probe never reached the code under test. Check the run output below.\n'
    + output.split('\n').slice(-12).join('\n'), extra);
};

main();
