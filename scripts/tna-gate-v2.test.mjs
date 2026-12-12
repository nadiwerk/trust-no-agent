#!/usr/bin/env node
/**
 * Fail-first test for the opencode V2 veto adapter (ticket 08, AC-08a).
 *
 * Zero dependencies (node builtins only). Run: node scripts/tna-gate-v2.test.mjs
 * Exit 0 = all expectations hold. Exit 1 = adapter or contract drift.
 *
 * Seam: .opencode/plugins/tna-gate/index.js — a V2 plugin directory
 * (export default { id, setup }) registering ctx.tool.hook("execute.before").
 * The V2 hook receives ONE argument `input` with { tool, input } (per the
 * live workflow-delegation plugin on this machine + the official V2 migration
 * guide); deny is by throwing. Fixtures drive a FAKE ctx capturing the hook,
 * plus real temp dirs for state — never the repo's own .trust/. Expected
 * verdicts are hand-written literals from the ticket's intent, never from
 * running the code.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import plugin from '../.opencode/plugins/tna-gate/index.js';
import { observeAfter } from './tna-gate.mjs';

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};
const freshDir = () => mkdtempSync(join(tmpdir(), 'tna-gate-v2-'));

/**
 * Ticket 04: an allow-arm commit proof needs a real repository and a valid
 * one-shot sign-off — evidence alone no longer opens (spec §7).
 */
async function seedCommitApproval(dir, command) {
  const { spawnSync } = await import('node:child_process');
  const { writeFileSync } = await import('node:fs');
  const { gitSpawn } = await import('./test-fixtures/hermetic-git.mjs');
  for (const args of [['init', '-q'], ['config', 'user.email', 't@t'], ['config', 'user.name', 't']]) gitSpawn(args, { cwd: dir });
  writeFileSync(join(dir, 'seed.txt'), 'seed\n');
  gitSpawn(['add', 'seed.txt'], { cwd: dir });
  gitSpawn(['commit', '-q', '-m', 'seed'], { cwd: dir });
  const { prepareApproval, recordApproval } = await import('./action-approval.mjs');
  const prep = prepareApproval({ hit: 'git commit', command, target: dir });
  if (prep.ok) recordApproval(prep.fingerprint, { root: dir });
}

// Minimal fake ctx: captures the execute.before hook, exposes a directory
// and an in-memory storage (the V2 durable-write surface).
const fakeCtx = (directory) => {
  const hooks = {};
  const sessionHooks = {};
  const mem = new Map();
  return {
    directory,
    location: { directory },
    storage: {
      get: async (k) => mem.get(k),
      set: async (k, v) => { mem.set(k, v); },
    },
    tool: {
      hook: async (name, fn) => {
        hooks[name] = fn;
        return { dispose: async () => { delete hooks[name]; } };
      },
    },
    session: {
      hook: async (name, fn) => {
        sessionHooks[name] = fn;
        return { dispose: async () => { delete sessionHooks[name]; } };
      },
    },
    hooks,
    sessionHooks,
    _mem: mem,
  };
};

const throwsWith = async (fn) => {
  try { await fn(); } catch (e) { return String(e?.message ?? e); }
  return null;
};

// ---- A. V2 plugin shape (AC-08a: directory plugin, export default, id+setup) ----
{
  check('A1 plugin has a stable id', plugin?.id === 'tna-gate', String(plugin?.id));
  check('A2 plugin exposes an async setup', typeof plugin?.setup === 'function', typeof plugin?.setup);
}

// ---- B. Veto over the V2 single-argument hook ----
{
  const dir = freshDir();
  const ctx = fakeCtx(dir);
  await plugin.setup(ctx);
  check('B0 setup registers execute.before', typeof ctx.hooks['execute.before'] === 'function');
  const deny = await throwsWith(() => ctx.hooks['execute.before']({
    tool: 'bash', sessionID: 's', input: { command: 'git commit -m "feat: x"' },
  }));
  check('B1 commit with no state file THROWS', typeof deny === 'string' && deny.length > 0, String(deny));
  check('B2 the denial names the missing evidence (not a silent block)',
    typeof deny === 'string' && /evidence/i.test(deny) && /sign-off/i.test(deny), String(deny));
}

// ---- C. Fresh pass opens the gate (same boundary, same state — ticket 01/02 reused) ----
{
  const dir = freshDir();
  await observeAfter(dir, { tool: 'bash', sessionID: 's', args: { command: 'node scripts/x.test.mjs' } }, { title: '', output: 'ALL PASS', metadata: { error: false } });
  await seedCommitApproval(dir, 'git commit -m "feat: x"');
  const ctx = fakeCtx(dir);
  await plugin.setup(ctx);
  let threw = null;
  try {
    await ctx.hooks['execute.before']({ tool: 'bash', sessionID: 's', input: { command: 'git commit -m "feat: x"' } });
  } catch (e) { threw = e; }
  check('C1 commit after a passing test run and sign-off does NOT throw', threw === null, String(threw?.message ?? threw));
}

// ---- D. Fail-open preserved — non-irreversible tools never deny ----
{
  const dir = freshDir();
  const ctx = fakeCtx(dir);
  await plugin.setup(ctx);
  let threw = null;
  try {
    await ctx.hooks['execute.before']({ tool: 'read', sessionID: 's', input: { filePath: 'docs/x.md' } });
  } catch (e) { threw = e; }
  check('D1 read with empty state does NOT throw', threw === null, String(threw?.message ?? threw));
}

// ---- E. Denial persists to storage (the live FS-write finding, ticket 08) ----
{
  const dir = freshDir();
  const ctx = fakeCtx(dir);
  await plugin.setup(ctx);
  await throwsWith(() => ctx.hooks['execute.before']({
    tool: 'shell', sessionID: 's', input: { command: 'git commit -m "feat: x"' },
  }));
  const log = ctx._mem.get('tna-gate-log') || [];
  check('E1 the denial is logged to storage (not the hook FS)',
    log.length === 1 && /git commit/.test(log[0].command), JSON.stringify(log));
}

// ---- F. execute.after records test evidence (live shape, ticket 08) ----
// V2 after-event (proven live): { tool:'shell', input:{command}, status,
// result:{output:{exit}, metadata:{exit}} }. Pass (exit 0) opens the gate for
// later commits; fail (exit != 0) closes it; non-test commands touch nothing.
{
  const dir = freshDir();
  const ctx = fakeCtx(dir);
  await plugin.setup(ctx);
  check('F0 setup registers execute.after', typeof ctx.hooks['execute.after'] === 'function');
  const passEvent = { tool: 'shell', sessionID: 's', input: { command: 'node scripts/x.test.mjs' }, status: 'completed', result: { output: { exit: 0 }, metadata: { exit: 0 } } };
  await ctx.hooks['execute.after'](passEvent);
  await seedCommitApproval(dir, 'git commit -m "feat: x"');
  let threw = null;
  try {
    await ctx.hooks['execute.before']({ tool: 'shell', sessionID: 's', input: { command: 'git commit -m "feat: x"' } });
  } catch (e) { threw = e; }
  check('F1 commit after a recorded passing test run and sign-off does NOT throw', threw === null, String(threw?.message ?? threw));
}
{
  const dir = freshDir();
  const ctx = fakeCtx(dir);
  await plugin.setup(ctx);
  await ctx.hooks['execute.after']({ tool: 'shell', sessionID: 's', input: { command: 'node scripts/x.test.mjs' }, status: 'completed', result: { output: { exit: 1 }, metadata: { exit: 1 } } });
  const deny = await throwsWith(() => ctx.hooks['execute.before']({ tool: 'shell', sessionID: 's', input: { command: 'git commit -m "feat: x"' } }));
  check('F2 commit after a recorded FAILING test run THROWS', typeof deny === 'string', String(deny));
}
{
  const dir = freshDir();
  const ctx = fakeCtx(dir);
  await plugin.setup(ctx);
  await ctx.hooks['execute.after']({ tool: 'shell', sessionID: 's', input: { command: 'git status --short' }, status: 'completed', result: { output: { exit: 0 }, metadata: { exit: 0 } } });
  const deny = await throwsWith(() => ctx.hooks['execute.before']({ tool: 'shell', sessionID: 's', input: { command: 'git commit -m "feat: x"' } }));
  check('F3 non-test commands record nothing (gate stays closed)', typeof deny === 'string', String(deny));
}


// ---- V. approval composition through the store path (commit-signoff ticket 04) ----
// OpenCode V2 must enforce the same sign-off dimension as the canonical hook:
// evidence-only denies, approval+evidence allows once, the second attempt is
// consumed, and an approval that only survived in ctx.storage (the FS write
// vanished live) still validates.
{
  const { decideBeforeWith } = await import('./tna-gate.mjs');
  const { spawnSync } = await import('node:child_process');
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { prepareApproval, recordApproval } = await import('./action-approval.mjs');
  const gitRepo = () => {
    const d = mkdtempSync(join(tmpdir(), 'tna-v2-approval-'));
    for (const a of [['init', '-q'], ['config', 'user.email', 't@t'], ['config', 'user.name', 't']]) spawnSync('git', a, { cwd: d, env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))) });
    writeFileSync(join(d, 'seed.txt'), 'seed\n');
    spawnSync('git', ['add', 'seed.txt'], { cwd: d, env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))) });
    spawnSync('git', ['commit', '-q', '-m', 'seed'], { cwd: d, env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))) });
    return d;
  };
  const storeFor = (dir, approvals) => {
    const mem = { state: { testPassFresh: true }, approvals, writes: 0 };
    return {
      mem,
      readState: async () => mem.state,
      readApprovals: async () => mem.approvals,
      writeApprovals: async (d) => { mem.approvals = d; mem.writes++; return true; },
    };
  };
  {
    const repo = gitRepo();
    const store = storeFor(repo, { schema: 1, requests: {} });
    const v = await decideBeforeWith(store, { tool: 'bash', args: { command: 'git commit -m "wip"' }, cwd: repo });
    check('V1 store path: evidence-only commit is DENIED (sign-off required)', v.allow === false && /sign-off/i.test(v.reason), JSON.stringify(v));
    const prep = prepareApproval({ hit: 'git commit', command: 'git commit -m "wip"', target: repo });
    recordApproval(prep.fingerprint, { root: repo });
    const { readApprovals } = await import('./action-approval.mjs');
    const store2 = storeFor(repo, readApprovals(repo));
    const v2 = await decideBeforeWith(store2, { tool: 'bash', args: { command: 'git commit -m "wip"' }, cwd: repo });
    check('V2 store path: approval + evidence ALLOWS once', v2.allow === true, JSON.stringify(v2));
    check('V3 the consumption write went back through the store', store2.mem.writes >= 1 && store2.mem.approvals.requests[prep.fingerprint]?.status === 'consumed', JSON.stringify({ writes: store2.mem.writes }));
    const v3 = await decideBeforeWith(store2, { tool: 'bash', args: { command: 'git commit -m "wip"' }, cwd: repo });
    check('V4 the second attempt is DENIED (one-shot consumed)', v3.allow === false, JSON.stringify(v3));
    rmSync(repo, { recursive: true, force: true });
  }
  {
    // Storage-only approval: the FS artifact is absent (V2 hook writes vanish
    // live) — the store copy must still validate and consume.
    const repo = gitRepo();
    const prep = prepareApproval({ hit: 'git commit', command: 'git commit -m "wip"', target: repo });
    recordApproval(prep.fingerprint, { root: repo });
    const { readApprovals } = await import('./action-approval.mjs');
    const data = readApprovals(repo);
    rmSync(join(repo, '.trust', 'action-approvals.json'), { force: true });
    const store = storeFor(repo, data);
    const v = await decideBeforeWith(store, { tool: 'bash', args: { command: 'git commit -m "wip"' }, cwd: repo });
    check('V5 storage-only approval still validates when the FS copy is gone', v.allow === true, JSON.stringify(v));
    rmSync(repo, { recursive: true, force: true });
  }
}


// ---- W. OpenCode prompt-seam approval capture (commit-signoff ticket 04) ----
// The V2 prompt hook approves only on the exact token, records the FS
// artifact, and mirrors it into ctx.storage — the durable copy the
// execute.before composition reads when hook FS writes vanish.
{
  const { prepareApproval, readApprovals } = await import('./action-approval.mjs');
  const { spawnSync } = await import('node:child_process');
  const { mkdirSync, writeFileSync, rmSync } = await import('node:fs');
  const { gitSpawn } = await import('./test-fixtures/hermetic-git.mjs');
  const repo = freshDir();
  mkdirSync(join(repo, '.trust'), { recursive: true });
  writeFileSync(join(repo, '.trust', 'tna-gate-state.json'), JSON.stringify({ testPassFresh: true, updatedAt: new Date().toISOString() }));
  for (const args of [['init', '-q'], ['config', 'user.email', 't@t'], ['config', 'user.name', 't']]) gitSpawn(args, { cwd: repo });
  writeFileSync(join(repo, 'seed.txt'), 'seed\n');
  gitSpawn(['add', 'seed.txt'], { cwd: repo });
  gitSpawn(['commit', '-q', '-m', 'seed'], { cwd: repo });
  const prep = prepareApproval({ hit: 'git commit', command: 'git commit -m "wip"', target: repo });
  const ctx = fakeCtx(repo);
  await plugin.setup(ctx);
  const promptEvent = { prompt: { text: `TNA-APPROVE ${prep.fingerprint}` } };
  await ctx.sessionHooks.prompt(promptEvent);
  await new Promise((resolve) => setTimeout(resolve, 25)); // the storage mirror is fire-and-forget
  const art = readApprovals(repo);
  check('W1 the V2 prompt seam records the approval', art.requests[prep.fingerprint]?.status === 'approved' && art.requests[prep.fingerprint]?.approvedVia === 'prompt', JSON.stringify(art.requests[prep.fingerprint] ?? null));
  const mirror = ctx._mem.get('tna-action-approvals');
  check('W2 the artifact is mirrored into ctx.storage', mirror?.requests?.[prep.fingerprint]?.status === 'approved', JSON.stringify(mirror?.requests?.[prep.fingerprint] ?? null));
  check('W3 the capture appends a short note to the prompt', /approval recorded/i.test(String(promptEvent.prompt.text ?? '')), String(promptEvent.prompt.text ?? '').slice(0, 200));
  const proseRepo = freshDir();
  mkdirSync(join(proseRepo, '.trust'), { recursive: true });
  for (const args of [['init', '-q'], ['config', 'user.email', 't@t'], ['config', 'user.name', 't']]) gitSpawn(args, { cwd: proseRepo });
  writeFileSync(join(proseRepo, 'seed.txt'), 'seed\n');
  gitSpawn(['add', 'seed.txt'], { cwd: proseRepo });
  gitSpawn(['commit', '-q', '-m', 'seed'], { cwd: proseRepo });
  const prep2 = prepareApproval({ hit: 'git commit', command: 'git commit -m "wip"', target: proseRepo });
  const ctx2 = fakeCtx(proseRepo);
  await plugin.setup(ctx2);
  await ctx2.sessionHooks.prompt({ prompt: { text: `ok TNA-APPROVE ${prep2.fingerprint}` } });
  const art2 = readApprovals(proseRepo);
  check('W4 prose around the token does not approve in V2', art2.requests[prep2.fingerprint]?.status === 'pending', JSON.stringify(art2.requests[prep2.fingerprint] ?? null));
  rmSync(repo, { recursive: true, force: true });
  rmSync(proseRepo, { recursive: true, force: true });
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
