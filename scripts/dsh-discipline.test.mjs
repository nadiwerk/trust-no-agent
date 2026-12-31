#!/usr/bin/env node
/**
 * Fail-first test for the dsh discipline plugin (veto-hooks/dsh/tna-discipline.mjs).
 *
 * WHY THIS EXISTS
 * ---------------
 * Measured 2026-10-25: dsh had the veto and (via its own AGENTS.md reading) a
 * partial floor — but no per-prompt MANDATORY classification and no
 * completion-claim gate. On dsh, "I'll write the test after" and "done" with no
 * verification both passed silently. The router's prose was present; the
 * mechanical boundary around the MANDATORY domains was not.
 *
 * dsh has no `tool_call`-style prompt hook, but it does have the cordis
 * waterfall `agent/pre-step` (payload `{ agent, messages, step, signal }`,
 * decision `{ messages, ... }`) — the same seam dsh-time-context and
 * dsh-agent-instructions use to inject context. That is the port target.
 *
 * Seam: the plugin's own contract — `apply(ctx)` registers listeners on a
 * cordis-like context. Assertions are on OBSERVABLE effects (messages appended
 * to the step decision), never internals.
 *
 * Zero dependencies. Run: node scripts/dsh-discipline.test.mjs
 */
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { installTrustedHome } from './test-support/trusted-home.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');

installTrustedHome();

const ADAPTER = join(ROOT, 'veto-hooks', 'dsh', 'tna-discipline.mjs');

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

function makeCtx(cwd) {
  const listeners = new Map();
  const ctx = {
    on(event, handler) {
      const list = listeners.get(event) ?? [];
      list.push(handler);
      listeners.set(event, list);
      return () => {};
    },
    get(service) {
      if (service === 'workingDirectory') return { ensure: async () => cwd };
      return undefined;
    },
  };
  return {
    ctx,
    async fire(event, ...args) {
      const list = listeners.get(event) ?? [];
      let index = 0;
      const next = async () => {
        if (index >= list.length) return { kind: 'continue', messages: [] };
        const handler = list[index++];
        return handler(...args, next);
      };
      return next();
    },
    count(event) { return (listeners.get(event) ?? []).length; },
  };
}

function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'tna-dsh-disc-'));
  writeFileSync(join(dir, 'AGENTS.md'), [
    '# Test router',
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

const agent = { session: { id: 'session-test' }, sessionId: 'session-test' };

const mod = await import(pathToFileURL(ADAPTER).href);
check('X1 the plugin exports a cordis plugin shape (name + apply)', typeof mod.name === 'string' && typeof mod.apply === 'function');
check('X2 the plugin registers an agent/pre-step listener', (() => {
  const h = makeCtx(process.cwd());
  mod.apply(h.ctx);
  return h.count('agent/pre-step') > 0;
})());

// ---- Y. MANDATORY classification per step ----
{
  const dir = makeRepo();
  const h = makeCtx(dir);
  mod.apply(h.ctx);

  const flagged = await h.fire('agent/pre-step', {
    agent, messages: [], step: 1, turn: 1,
  }, async () => ({ kind: 'continue', messages: [] }));
  // Step 1 has no user prompt text of its own in this fake; the classifier reads
  // the newest user message, so feed one.
  const withPrompt = await h.fire('agent/pre-step', {
    agent,
    messages: [{ role: 'user', content: [{ type: 'text', text: 'the tests are failing, fix the bug' }] }],
    step: 1, turn: 1,
  }, async () => ({ kind: 'continue', messages: [] }));

  const text = JSON.stringify(withPrompt ?? {});
  check('Y1 a MANDATORY-domain prompt gets a LOAD directive', /MANDATORY DOMAIN DETECTED/i.test(text), text.slice(0, 400));
  check('Y2 the directive names the flagged skills', /expect-fail|root-cause/i.test(text), text.slice(0, 400));

  const neutral = await h.fire('agent/pre-step', {
    agent,
    messages: [{ role: 'user', content: [{ type: 'text', text: 'what is the weather today' }] }],
    step: 1, turn: 1,
  }, async () => ({ kind: 'continue', messages: [] }));
  check('Y3 a neutral prompt adds nothing', !/MANDATORY DOMAIN DETECTED/i.test(JSON.stringify(neutral ?? {})), JSON.stringify(neutral ?? {}).slice(0, 200));

  // The plugin must never swallow a rejection decision from a later listener.
  const rejected = await h.fire('agent/pre-step', {
    agent, messages: [], step: 1, turn: 1,
  }, async () => ({ kind: 'reject', reason: 'nope' }));
  check('Y4 a reject decision passes through untouched', rejected?.kind === 'reject', JSON.stringify(rejected ?? {}));
  rmSync(dir, { recursive: true, force: true });
}


// ---- Y5. Registry recommendations reach the dsh opening step ----
{
  const dir = makeRepo();
  installRecommendationFixture(dir);
  const h = makeCtx(dir);
  mod.apply(h.ctx);
  const withPrompt = await h.fire('agent/pre-step', {
    agent,
    messages: [{ role: 'user', content: [{ type: 'text', text: 'buat branch dan worktree untuk fitur ini' }] }],
    step: 1, turn: 1,
  }, async () => ({ kind: 'continue', messages: [] }));
  const text = JSON.stringify(withPrompt ?? {});
  check('Y5 dsh surfaces the registry recommendation for a branch/worktree prompt',
    /<tna-skill-rec>/.test(text) && /slice-it/.test(text), text.slice(-700));
  check('Y6 dsh recommendation is names-only and budgeted',
    !/fixture body never injected|SKILL\.md/.test(text) &&
    (text.match(/trust-no-agent skill recommendations[\s\S]*$/)?.[0] ?? '').length <= 500,
    text.slice(-700));

  const h2 = makeCtx(dir);
  mod.apply(h2.ctx);
  const neutral = await h2.fire('agent/pre-step', {
    agent,
    messages: [{ role: 'user', content: [{ type: 'text', text: 'what is the weather today' }] }],
    step: 1, turn: 1,
  }, async () => ({ kind: 'continue', messages: [] }));
  check('Y7 dsh neutral prompt carries no registry recommendation',
    !/<tna-skill-rec>/.test(JSON.stringify(neutral ?? {})), JSON.stringify(neutral ?? {}).slice(-300));
  rmSync(dir, { recursive: true, force: true });
}

// ---- Z. The completion-claim gate ----
{
  const dir = makeRepo();
  const h = makeCtx(dir);
  mod.apply(h.ctx);

  const claim = await h.fire('agent/pre-step', {
    agent,
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'do the thing' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'Done. All tests pass and it is fixed.' }] },
    ],
    step: 2, turn: 1,
  }, async () => ({ kind: 'continue', messages: [] }));
  check('Z1 a bare completion claim gets the receipts notice', /receipts gate|verification/i.test(JSON.stringify(claim ?? {})), JSON.stringify(claim ?? {}).slice(0, 300));

  const evidenced = await h.fire('agent/pre-step', {
    agent,
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'run the tests' }] },
      { role: 'assistant', content: [
        { type: 'text', text: 'Done. All tests pass.' },
        { type: 'tool_use', name: 'bash' },
      ] },
    ],
    step: 2, turn: 1,
  }, async () => ({ kind: 'continue', messages: [] }));
  check('Z2 an evidenced turn is not flagged', !/receipts gate/i.test(JSON.stringify(evidenced ?? {})), JSON.stringify(evidenced ?? {}).slice(0, 200));

  const priorTurn = await h.fire('agent/pre-step', {
    agent,
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'first task' }] },
      { role: 'assistant', content: [
        { type: 'tool_use', name: 'bash' },
        { type: 'text', text: 'first task done.' },
      ] },
      { role: 'user', content: [{ type: 'text', text: 'second task' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'Done. All tests pass.' }] },
    ],
    step: 2, turn: 2,
  }, async () => ({ kind: 'continue', messages: [] }));
  check('Z3 evidence from an earlier turn does not suppress a later completion-claim notice',
    /receipts gate/i.test(JSON.stringify(priorTurn ?? {})), JSON.stringify(priorTurn ?? {}).slice(0, 300));

  rmSync(dir, { recursive: true, force: true });
}

// ---- AA. next() is called exactly once (regression, 2026-10-25) ----
// The first version of this plugin called `next()` a second time from its catch
// block. The waterfall's index had already advanced, so the second call resolved
// undefined and the harness died with "Cannot read properties of undefined
// (reading 'kind')" — measured live on `dsh --profile headless`. A discipline
// plugin that crashes the session is worse than no plugin, so the call count is
// pinned here.
{
  const dir = makeRepo();
  let calls = 0;
  const listeners = [];
  const ctx = {
    on(_event, handler) { listeners.push(handler); return () => {}; },
    get(service) {
      if (service === 'workingDirectory') return { ensure: async () => dir };
      return undefined;
    },
  };
  mod.apply(ctx);

  // Drive the real waterfall shape: the terminal default returns {kind:'enter'}.
  // The handler is async (it lazily imports createUserMessage), so it MUST be
  // awaited — a sync read sees only the pending promise and every injection
  // assertion silently reads an empty decision.
  const handler = listeners[0];
  const result = await handler(
    { agent, messages: [{ role: 'user', content: [{ type: 'text', text: 'the tests are failing' }] }], step: 1, turn: 1 },
    async () => { calls += 1; return { kind: 'enter', messages: [] }; },
  );
  check('AA1 next() is called exactly once', calls === 1, `calls=${calls}`);
  check('AA2 the decision kind survives the injection', result?.kind === 'enter', JSON.stringify(result ?? {}).slice(0, 200));

  // A throwing terminal must not be retried either: the plugin returns undefined
  // and lets the harness own the failure.
  const calls2 = { n: 0 };
  const h2 = makeCtx(dir);
  mod.apply(h2.ctx);
  const thrown = await h2.fire('agent/pre-step', { agent, messages: [], step: 1, turn: 1 },
    async () => { calls2.n += 1; throw new Error('downstream boom'); }).catch(() => 'threw');
  check('AA3 a throwing downstream is not retried', calls2.n === 1, `calls=${calls2.n} result=${JSON.stringify(thrown ?? {}).slice(0, 120)}`);
  rmSync(dir, { recursive: true, force: true });
}

// ---- B. Canonical floor reaches the session even when AGENTS.md is a router ----
// Measured live 2026-12-26: the project AGENTS.md is the router (references
// WORKFLOW.md, no verbatim Iron Laws). dsh's native AGENTS.md reader brings the
// router in, but nothing carried the canonical floor: the four laws live in
// WORKFLOW.md and the MANDATORY section in AGENTS.md. K2 failed on dsh.
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-dsh-floor-'));
  writeFileSync(join(dir, 'AGENTS.md'), readFileSync(join(ROOT, 'AGENTS.md'), 'utf8'));
  writeFileSync(join(dir, 'WORKFLOW.md'), readFileSync(join(ROOT, 'WORKFLOW.md'), 'utf8'));
  mkdirSync(join(dir, '.trust'), { recursive: true });
  const h = makeCtx(dir);
  mod.apply(h.ctx);
  const freshAgent = { session: { id: 'session-floor' }, sessionId: 'session-floor' };
  const first = await h.fire('agent/pre-step', {
    agent: freshAgent,
    messages: [{ role: 'user', content: [{ type: 'text', text: 'halo, apa kabar' }] }],
    step: 1, turn: 1,
  }, async () => ({ kind: 'continue', messages: [] }));
  const firstText = JSON.stringify(first ?? {});
  check('B1 the canonical Iron Laws reach the opening step from the project router',
    /No production code without a failing test first\./.test(firstText), firstText.slice(0, 500));
  check('B2 the canonical MANDATORY section reaches the opening step',
    /MANDATORY discipline skills/.test(firstText) && /expect-fail/.test(firstText), firstText.slice(0, 500));
  const second = await h.fire('agent/pre-step', {
    agent: freshAgent,
    messages: [{ role: 'user', content: [{ type: 'text', text: 'halo lagi' }] }],
    step: 1, turn: 2,
  }, async () => ({ kind: 'continue', messages: [] }));
  const secondText = JSON.stringify(second ?? {});
  check('B3 the floor is injected once per session, not once per turn',
    !/No production code without a failing test first\./.test(secondText), secondText.slice(0, 300));
  rmSync(dir, { recursive: true, force: true });
}

// ---- C. Done-gate holds the closing turn by steering (K10) ----
// Measured live 2026-12-26: a closing completion claim ends the turn at once,
// so the pre-step notice never gets a next step; dsh 0.3.0-rc.4 exposes
// `agent/turn-stopping` where `agent.steer(...)` keeps the turn open.
{
  const dir = makeRepo();
  const previous = process.env.DONE_GATE_ENFORCE;
  try {
    process.env.DONE_GATE_ENFORCE = 'block';
    const h = makeCtx(dir);
    mod.apply(h.ctx);
    check('C0 the plugin registers an agent/turn-stopping listener', h.count('agent/turn-stopping') > 0, `count=${h.count('agent/turn-stopping')}`);
    const steered = [];
    const agentWith = (messages) => ({
      session: { deriveMessages: () => messages },
      steer(message) { steered.push(message); },
    });
    await h.fire('agent/turn-stopping', {
      agent: agentWith([
        { role: 'user', content: [{ type: 'text', text: 'kerjakan task ini' }] },
        { role: 'assistant', content: [{ type: 'text', text: 'Selesai, semuanya beres.' }] },
      ]),
      turn: 1,
      signal: new AbortController().signal,
    });
    check('C1 a completion claim with no receipt is held by steering a receipts notice',
      steered.length === 1 && /receipts gate|verification/i.test(JSON.stringify(steered[0] ?? {})),
      JSON.stringify(steered).slice(0, 400));

    const steered2 = [];
    const evidencedAgent = {
      session: { deriveMessages: () => [
        { role: 'user', content: [{ type: 'text', text: 'run the tests' }] },
        { role: 'assistant', content: [
          { type: 'text', text: 'Done. All tests pass.' },
          { type: 'tool_use', name: 'bash' },
        ] },
      ] },
      steer(message) { steered2.push(message); },
    };
    await h.fire('agent/turn-stopping', { agent: evidencedAgent, turn: 1, signal: new AbortController().signal });
    check('C2 an evidenced turn closes without a hold', steered2.length === 0, JSON.stringify(steered2).slice(0, 300));

    process.env.DONE_GATE_ENFORCE = 'warn';
    const h2 = makeCtx(dir);
    mod.apply(h2.ctx);
    const steered3 = [];
    await h2.fire('agent/turn-stopping', {
      agent: { session: { deriveMessages: () => [
        { role: 'user', content: [{ type: 'text', text: 'kerjakan' }] },
        { role: 'assistant', content: [{ type: 'text', text: 'Selesai, semuanya beres.' }] },
      ] }, steer(message) { steered3.push(message); } },
      turn: 1, signal: new AbortController().signal,
    });
    check('C3 warn mode leaves the closing turn alone', steered3.length === 0, JSON.stringify(steered3).slice(0, 200));
  } finally {
    if (previous === undefined) delete process.env.DONE_GATE_ENFORCE;
    else process.env.DONE_GATE_ENFORCE = previous;
    rmSync(dir, { recursive: true, force: true });
  }
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
