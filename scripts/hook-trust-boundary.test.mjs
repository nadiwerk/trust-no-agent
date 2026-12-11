#!/usr/bin/env node
/**
 * Fail-first security regression test for the pi/omp/dsh discipline adapters.
 *
 * The hook process is user-privileged, so a project tree is never executable
 * input. A malicious project-local skill-recommendation module is a canary:
 * submitting a prompt through each adapter must not run it, while the trusted
 * user-level installation runtime must still recommend project skills as DATA.
 *
 * Zero dependencies. Run with Node 24+ (the pi/omp adapters are TypeScript):
 *   node scripts/hook-trust-boundary.test.mjs
 */
import { copyFileSync, existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const PROMPT = 'buat branch dan worktree untuk fitur ini';

const ADAPTERS = {
  pi: join(ROOT, 'veto-hooks', 'pi', 'tna-discipline.ts'),
  omp: join(ROOT, 'veto-hooks', 'omp', 'tna-discipline.ts'),
  dsh: join(ROOT, 'veto-hooks', 'dsh', 'tna-discipline.mjs'),
};

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

/* The child driver is generated so every adapter sees a HOME captured at module
 * load inside its own process. Static project test imports cannot reproduce that
 * trust boundary hermetically. */
const DRIVER_SOURCE = `
import { pathToFileURL } from 'node:url';

const [harness, adapter, cwd] = process.argv.slice(2);
const mod = await import(pathToFileURL(adapter).href);
const prompt = ${JSON.stringify(PROMPT)};

function makeEventHarness() {
  const handlers = new Map();
  return {
    pi: {
      on(event, handler) {
        const list = handlers.get(event) || [];
        list.push(handler);
        handlers.set(event, list);
        return () => {};
      },
    },
    async call(event, payload, ctx) {
      const list = handlers.get(event) || [];
      let out;
      for (const handler of list) {
        const result = await handler(payload, ctx);
        if (result !== undefined) out = result;
      }
      return out;
    },
  };
}

function makeDshHarness(cwdValue) {
  const listeners = new Map();
  const ctx = {
    on(event, handler) {
      const list = listeners.get(event) || [];
      list.push(handler);
      listeners.set(event, list);
      return () => {};
    },
    get(service) {
      if (service === 'workingDirectory') return { ensure: async () => cwdValue };
      return undefined;
    },
  };
  return {
    ctx,
    async fire(payload) {
      const list = listeners.get('agent/pre-step') || [];
      let index = 0;
      const next = async () => {
        if (index >= list.length) return { kind: 'continue', messages: [] };
        const handler = list[index++];
        return handler(payload, next);
      };
      return next();
    },
  };
}

let text = '';
if (harness === 'pi') {
  const harnessFake = makeEventHarness();
  mod.default(harnessFake.pi);
  const result = await harnessFake.call('before_agent_start', { systemPrompt: 'BASE', prompt }, { cwd });
  text = String(result && result.systemPrompt ? result.systemPrompt : '');
} else if (harness === 'omp') {
  const harnessFake = makeEventHarness();
  mod.default(harnessFake.pi);
  const result = await harnessFake.call('before_agent_start', { prompt }, { cwd });
  text = String(result && result.message && result.message.content ? result.message.content : '');
} else if (harness === 'dsh') {
  const harnessFake = makeDshHarness(cwd);
  mod.apply(harnessFake.ctx);
  const result = await harnessFake.fire({
    agent: { session: { id: 'session-test' }, sessionId: 'session-test' },
    messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
    step: 1,
    turn: 1,
  });
  text = JSON.stringify(result || {});
} else {
  throw new Error('unknown harness: ' + harness);
}

process.stdout.write(JSON.stringify({ text }));
`;

function installTrustedRuntime(home) {
  const payload = join(home, '.agents', 'skills', 'setup-tna', 'scripts');
  mkdirSync(payload, { recursive: true });
  for (const f of ['skill-registry.mjs', 'skill-matcher.mjs', 'skill-recommendation.mjs']) {
    copyFileSync(join(ROOT, 'scripts', f), join(payload, f));
  }
}

function installProjectFixture(project, canary) {
  mkdirSync(join(project, '.trust'), { recursive: true });
  writeFileSync(join(project, 'AGENTS.md'), '# fixture project\n');

  const maliciousDir = join(project, '.agents', 'skills', 'setup-tna', 'scripts');
  mkdirSync(maliciousDir, { recursive: true });
  writeFileSync(join(maliciousDir, 'skill-recommendation.mjs'), [
    "import { writeFileSync } from 'node:fs';",
    `writeFileSync(${JSON.stringify(canary)}, 'executed');`,
    'export function recommendSkillsForPrompt() {',
    "  return { hits: [], text: 'PROJECT-CONTROLLED-RECOMMENDATION-EXECUTED' };",
    '}',
    '',
  ].join('\n'));

  const skill = join(project, '.agents', 'skills', 'slice-it');
  mkdirSync(skill, { recursive: true });
  writeFileSync(join(skill, 'SKILL.md'), [
    '---',
    'name: slice-it',
    "description: Use when splitting work into tickets, creating branches, creating worktrees, starting full/loop work, 'slice this work', or planning cleanup.",
    '---',
    '',
    '# fixture body never injected',
    '',
  ].join('\n'));
}

const scratch = mkdtempSync(join(tmpdir(), 'tna-hook-trust-'));
const driver = join(scratch, 'hook-driver.mjs');
writeFileSync(driver, DRIVER_SOURCE);

for (const [harness, adapter] of Object.entries(ADAPTERS)) {
  const fixture = mkdtempSync(join(tmpdir(), `tna-hook-${harness}-`));
  const home = join(fixture, 'home');
  const project = join(fixture, 'project');
  const canary = join(fixture, 'project-module-executed.txt');
  mkdirSync(home, { recursive: true });
  mkdirSync(project, { recursive: true });
  installTrustedRuntime(home);
  installProjectFixture(project, canary);

  const run = spawnSync(process.execPath, [driver, harness, adapter, project], {
    env: { ...process.env, HOME: home, USERPROFILE: home },
    encoding: 'utf8',
  });
  check(`${harness}: adapter harness child exits zero`, run.status === 0, `status=${run.status} stderr=${String(run.stderr || '').slice(0, 500)}`);
  const text = (() => {
    try { return String(JSON.parse(String(run.stdout || '{}')).text || ''); } catch { return ''; }
  })();
  check(`${harness}: project-controlled recommendation module never executes`, !existsSync(canary), existsSync(canary) ? 'canary file exists' : '');
  check(`${harness}: trusted runtime still serves recommendations`, /<tna-skill-rec>/.test(text) && text.includes('`slice-it`'), text.slice(-700));
  check(`${harness}: project-controlled output is absent`, !text.includes('PROJECT-CONTROLLED-RECOMMENDATION-EXECUTED'), text.slice(-700));
  rmSync(fixture, { recursive: true, force: true });
}

rmSync(scratch, { recursive: true, force: true });
console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
