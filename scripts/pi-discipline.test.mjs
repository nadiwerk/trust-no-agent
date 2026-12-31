#!/usr/bin/env node
/**
 * Fail-first test for the pi discipline extension (veto-hooks/pi/tna-discipline.ts).
 *
 * WHY THIS EXISTS
 * ---------------
 * pi shipped ONLY the veto. Measured 2026-10-25: `~/.pi/agent/extensions/` held
 * tna-veto.ts and nothing else — no floor injection, no per-prompt MANDATORY
 * classification, no completion-claim gate. So on pi the framework's four Iron
 * Laws were never in context, the trigger matrix never fired, and a "done" claim
 * with no verification in the turn passed silently. The veto blocked the last
 * action while the reasoning that produces that action was unguarded — the exact
 * split TNA exists to remove.
 *
 * omp already carries the same three layers (tna-discipline.ts +
 * tna-receipts-gate.ts). This is the port, not a new design.
 *
 * Seam: the extension's own contract — `default(pi)` registers handlers, and
 * the test drives a fake harness. Assertions are on OBSERVABLE effects
 * (injected prompt text, returned block decisions), never internals.
 *
 * Zero dependencies. Run: node scripts/pi-discipline.test.mjs
 */
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { installTrustedHome } from './test-support/trusted-home.mjs';
import { probeTypeScriptSupport, exitSuiteInconclusive } from './test-fixtures/ts-capability.mjs';
import { commandRunsFromMessages } from './settlement.mjs';

// Whole-suite TypeScript-adapter dependency (v1.1.3 T05): every check here
// keys off the pi/omp .ts adapters, so an incapable runtime is inconclusive
// for the suite as a whole — never a raw ERR_UNKNOWN_FILE_EXTENSION crash,
// never vacuous green. Measured pre-fix on node20.20.2: exit 1 at load.
if (!probeTypeScriptSupport()) exitSuiteInconclusive('pi-discipline');

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');

installTrustedHome();

const ADAPTER = join(ROOT, 'veto-hooks', 'pi', 'tna-discipline.ts');

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

function makeHarness() {
  const handlers = new Map();
  return {
    pi: {
      on(event, handler) {
        const list = handlers.get(event) ?? [];
        list.push(handler);
        handlers.set(event, list);
        return () => {};
      },
    },
    async fire(event, payload = {}, ctx = {}) {
      const list = handlers.get(event) ?? [];
      const results = [];
      for (const handler of list) results.push(await handler(payload, ctx));
      return results;
    },
    count(event) { return (handlers.get(event) ?? []).length; },
  };
}

/** A repo with a router, so the floor has something real to quote. */
function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'tna-pi-disc-'));
  // All four laws are required: extractFloor refuses a half floor by design, so
  // a fixture missing one would (correctly) fall through to the installed
  // router and this test would grade the wrong file.
  writeFileSync(join(dir, 'AGENTS.md'), [
    '# Test router',
    '',
    '## 2. Trigger matrix',
    '',
    '| Situation | Load |',
    '|---|---|',
    '| Writing tests | `expect-fail` **MANDATORY** |',
    '',
    '### The four Iron Laws',
    '',
    '1. No acting until the user confirms shared understanding.',
    '2. No production code without a failing test first.',
    '3. No completion claims without fresh verification evidence.',
    '4. No expensive, irreversible, or shared-system action without explicit sign-off.',
    '',
    '### MANDATORY discipline skills — no self-trigger, no exception',
    '',
    '- `expect-fail` — before writing any test.',
    '- `root-cause` — before proposing any fix.',
    '- `receipts` — before any done claim.',
    '',
  ].join('\n'));
  mkdirSync(join(dir, '.trust'), { recursive: true });
  return dir;
}

/** Install one controlled project skill; the executable runtime is user-level. */
function installRecommendationFixture(dir) {
  const skill = join(dir, '.agents', 'skills', 'slice-it');
  mkdirSync(skill, { recursive: true });
  writeFileSync(join(skill, 'SKILL.md'), [
    '---',
    'name: slice-it',
    "description: Use when splitting work into tickets, creating branches, creating worktrees, starting full/loop work, 'slice this work', or planning cleanup.",
    '---',
    '',
    '# fixture body never injected',
    '',
  ].join(String.fromCharCode(10)));
}

const mod = await import(pathToFileURL(ADAPTER).href);
check('U1 the extension exports a default factory', typeof mod.default === 'function');

// ---- U. The floor: the router reaches the session ----
{
  const dir = makeRepo();
  const h = makeHarness();
  mod.default(h.pi);
  check('U2 registers a before_agent_start handler', h.count('before_agent_start') > 0);

  const [result] = await h.fire('before_agent_start', {
    systemPrompt: 'BASE SYSTEM PROMPT',
    prompt: 'hello',
  }, { cwd: dir });

  const injected = String(result?.message?.content ?? '');
  check('U3 the floor is delivered as a hidden custom message, independent of systemPrompt',
    result?.message?.customType === 'tna-floor' && result?.message?.display === false && result?.systemPrompt === undefined,
    JSON.stringify(result ?? {}).slice(0, 200));
  check('U4 the floor carries the Iron Laws', /Iron Law/i.test(injected), injected.slice(0, 200));
  check('U5 the floor names the MANDATORY skills', /expect-fail/i.test(injected));
  check('U6 the floor is quoted from the project router (source = the fixture, laws verbatim)',
    injected.includes(dir) && /No production code without a failing test first/.test(injected),
    injected.slice(0, 300));
  rmSync(dir, { recursive: true, force: true });
}

// ---- V. MANDATORY classification per prompt ----
// A prompt that touches a MANDATORY domain must get a LOAD directive; a neutral
// prompt must not. The classifier is a keyword signal, so this asserts the
// directive appears — never that a rule was "violated".
{
  const dir = makeRepo();
  const h = makeHarness();
  mod.default(h.pi);

  const [testPrompt] = await h.fire('before_agent_start', {
    systemPrompt: 'BASE',
    prompt: 'fix this failing test, it is broken',
  }, { cwd: dir });
  const testText = String(testPrompt?.message?.content ?? '');
  check('V1 a bug/test prompt gets a LOAD directive', /expect-fail|root-cause/i.test(testText), testText.slice(-400));

  const [donePrompt] = await h.fire('before_agent_start', {
    systemPrompt: 'BASE',
    prompt: 'ship it, mark it done',
  }, { cwd: dir });
  const doneText = String(donePrompt?.message?.content ?? '');
  check('V2 a completion prompt gets the receipts directive', /receipts/i.test(doneText), doneText.slice(-400));

  const h2 = makeHarness();
  mod.default(h2.pi);
  const [neutral] = await h2.fire('before_agent_start', {
    systemPrompt: 'BASE',
    prompt: 'what is the weather like today',
  }, { cwd: dir });
  const neutralText = String(neutral?.message?.content ?? '');
  check('V3 a neutral prompt gets no domain directive',
    !/MANDATORY DOMAIN DETECTED/i.test(neutralText), neutralText.slice(-300));
  rmSync(dir, { recursive: true, force: true });
}

// ---- W. The completion-claim gate ----
// A closing claim with no verifying tool call in the turn must be flagged.
// The gate is advisory-or-block by env, exactly like the omp port.
{
  const dir = makeRepo();
  const h = makeHarness();
  mod.default(h.pi);
  check('W1 registers a settle-boundary handler', h.count('agent_before_settle') > 0);

  const claimMessages = [
    { role: 'user', content: [{ type: 'text', text: 'do the thing' }] },
    { role: 'assistant', content: [{ type: 'text', text: 'Done. All tests pass and it is fixed.' }] },
  ];

  const [blocked] = await h.fire('agent_before_settle', {
    entries: [], continue: false, outcome: 'completed', messages: claimMessages,
  }, { cwd: dir });
  check('W2 a bare completion claim is flagged', blocked?.continue === true || /receipts|verification/i.test(JSON.stringify(blocked ?? {})), JSON.stringify(blocked ?? {}).slice(0, 300));

  // A turn that actually ran a checkable tool is left alone.
  const evidenced = [
    { role: 'user', content: [{ type: 'text', text: 'run the tests' }] },
    { role: 'assistant', content: [{ type: 'text', text: 'Done. All tests pass.' }, { type: 'tool_use', name: 'bash' }] },
  ];
  const h2 = makeHarness();
  mod.default(h2.pi);
  const [clean] = await h2.fire('agent_before_settle', {
    entries: [], continue: false, outcome: 'completed', messages: evidenced,
  }, { cwd: dir });
  check('W3 an evidenced turn is not flagged', clean?.continue !== true, JSON.stringify(clean ?? {}).slice(0, 200));

  const normalized = mod.settlementMessages([
    { role: 'assistant', content: [{ type: 'toolCall', id: 'a', name: 'bash', input: { command: 'node scripts/validate.mjs' } }] },
    { role: 'toolResult', toolCallId: 'a', output: 'ALL PASS', isError: false },
  ]);
  const runs = commandRunsFromMessages(normalized);
  check('W4 a role:"toolResult" entry pairs with its call as a green run',
    runs.length === 1 && runs[0].ok === true && runs[0].command === 'node scripts/validate.mjs', JSON.stringify(runs));
  const red = commandRunsFromMessages(mod.settlementMessages([
    { role: 'assistant', content: [{ type: 'toolCall', id: 'b', name: 'bash', input: { command: 'node scripts/validate.mjs' } }] },
    { role: 'toolResult', toolCallId: 'b', output: 'FAIL', isError: true },
  ]));
  check('W5 a role:"toolResult" error does not settle the claim', red.length === 1 && red[0].ok === false, JSON.stringify(red));

  rmSync(dir, { recursive: true, force: true });
}

// ---- V4. Registry recommendations reach the pi prompt seam ----
{
  const dir = makeRepo();
  installRecommendationFixture(dir);
  const h = makeHarness();
  mod.default(h.pi);
  const [result] = await h.fire('before_agent_start', {
    systemPrompt: 'BASE',
    prompt: 'buat branch dan worktree untuk fitur ini',
  }, { cwd: dir });
  const text = String(result?.message?.content ?? '');
  check('V4 pi surfaces the registry recommendation for a branch/worktree prompt',
    /<tna-skill-rec>/.test(text) && /`slice-it`/.test(text), text.slice(-700));
  check('V5 pi recommendation is names-only and budgeted',
    !/fixture body never injected|SKILL\.md/.test(text) &&
    (text.match(/trust-no-agent skill recommendations[\s\S]*$/)?.[0] ?? '').length <= 500,
    text.slice(-700));

  const h2 = makeHarness();
  mod.default(h2.pi);
  const [neutral] = await h2.fire('before_agent_start', {
    systemPrompt: 'BASE',
    prompt: 'what is the weather like today',
  }, { cwd: dir });
  const neutralText = String(neutral?.message?.content ?? '');
  check('V6 pi neutral prompt carries no registry recommendation',
    !/<tna-skill-rec>/.test(neutralText), neutralText.slice(-300));
  rmSync(dir, { recursive: true, force: true });
}

// ---- X. Enforcement-liveness beacon at session_start ----
// Origin 2026-12-22: the pi adapter never wrote .trust/tna-enforcement-alive.json
// — only gate-hook writes it on SessionStart, and pi resolves its floor inside
// tna-discipline instead of spawning gate-hook. The C4b beacon therefore stayed
// stale on every real pi session while test-spawned gate-hook runs kept
// refreshing the repo copy. Write the same artifact here on session_start
// (fail-open: observability never breaks the session).
{
  const dir = makeRepo();
  const h = makeHarness();
  mod.default(h.pi);
  check('X1 registers a session_start handler', h.count('session_start') > 0);
  await h.fire('session_start', { type: 'session_start', reason: 'startup' }, { cwd: dir });
  const beaconPath = join(dir, '.trust', 'tna-enforcement-alive.json');
  let beacon = null;
  try { beacon = JSON.parse(readFileSync(beaconPath, 'utf8')); } catch { /* reported below */ }
  check('X2 session_start writes the enforcement-liveness beacon',
    beacon !== null && beacon.event === 'SessionStart' && typeof beacon.ts === 'string' &&
    Number.isFinite(Date.parse(beacon.ts)) && Math.abs(Date.now() - Date.parse(beacon.ts)) < 60000,
    JSON.stringify(beacon));
  check('X3 the beacon records the session_start reason as its source',
    beacon?.source === 'startup', JSON.stringify(beacon));
  // Fail-open: an unwritable beacon path must never throw out of the handler.
  const blocked = mkdtempSync(join(tmpdir(), 'tna-pi-disc-blocked-'));
  writeFileSync(join(blocked, '.trust'), 'not a directory');
  let threw = false;
  try { await h.fire('session_start', { type: 'session_start', reason: 'resume' }, { cwd: blocked }); } catch { threw = true; }
  check('X4 an unwritable beacon path never throws (fail-open)', threw === false);
  rmSync(dir, { recursive: true, force: true });
  rmSync(blocked, { recursive: true, force: true });
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
