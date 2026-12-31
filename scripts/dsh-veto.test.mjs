#!/usr/bin/env node
/**
 * Fail-first test for the DeepSeek Harness veto plugin (veto-hooks/dsh/tna-veto.mjs).
 *
 * Why a separate adapter: dsh has no hook JSON file and no `tool_call` event.
 * Its extension point is a cordis service waterfall — `tools/pre-execute`
 * (documented in @deepseek-ai/dsh-tools: "Allow, deny, cancel, or ask before
 * dispatch"), returning `{ kind: 'deny', reason }`. Before this adapter, dsh
 * shipped the router and the skills but NO veto: the framework's central
 * promise ("irreversible actions need sign-off plus fresh evidence") was prose
 * there, and prose is exactly what the framework exists to stop relying on.
 *
 * The seam is the plugin's own public contract: `apply(ctx)` registers
 * listeners on a cordis-like context. The test drives a fake ctx and asserts
 * the DENIAL and the RECORDED STATE — never internal structure.
 *
 * Zero dependencies. Run: node scripts/dsh-veto.test.mjs
 * Exit 0 = every expectation holds. Exit 1 = the adapter drifted or a hole reopened.
 */
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { makeGitRepo, seedEvidence } from './test-fixtures/repo-fixture.mjs';
import { bindingFields } from './evidence-binding.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const ADAPTER = join(ROOT, 'veto-hooks', 'dsh', 'tna-veto.mjs');

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

/**
 * A fake cordis context: records listeners by event name and resolves the two
 * services the plugin injects (`tools` for registration order, and
 * `workingDirectory` for the project cwd — the real dsh contract is
 * `workingDirectory.ensure(agent, signal)`).
 */
function makeCtx(cwd) {
  const listeners = new Map();
  const ctx = {
    cwd,
    on(event, handler) {
      const list = listeners.get(event) ?? [];
      list.push(handler);
      listeners.set(event, list);
      return () => {};
    },
    get(service) {
      if (service === 'workingDirectory') {
        return { ensure: async () => cwd };
      }
      if (service === 'tools') return {};
      return undefined;
    },
  };
  return {
    ctx,
    async fire(event, ...args) {
      const list = listeners.get(event) ?? [];
      let index = 0;
      // Waterfall: each listener receives `next` that advances to the following
      // one, with the harness default (`allow`) as the terminal value.
      const next = async () => {
        if (index >= list.length) return { kind: 'allow' };
        const handler = list[index++];
        return handler(...args, next);
      };
      return next();
    },
    count(event) { return (listeners.get(event) ?? []).length; },
  };
}

const STATE_REL = join('.trust', 'tna-gate-state.json');
const agent = { session: { id: 'session-test' }, sessionId: 'session-test' };

const mod = await import(pathToFileURL(ADAPTER).href);
check('P1 the adapter exports a cordis plugin shape (name + apply)', typeof mod.name === 'string' && typeof mod.apply === 'function');
check('P2 the adapter declares its service dependencies', Array.isArray(mod.inject) && mod.inject.includes('tools'));

// ---- Q. The veto itself ----
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-dsh-q-'));
  const h = makeCtx(dir);
  mod.apply(h.ctx);

  const denied = await h.fire('tools/pre-execute', { name: 'bash', arguments: { command: 'git commit -m x' }, agent });
  check('Q1 an irreversible action without evidence is DENIED', denied?.kind === 'deny', JSON.stringify(denied));
  check('Q2 the denial carries a human reason', typeof denied?.reason === 'string' && denied.reason.length > 0, JSON.stringify(denied));
  check('Q3 the reason names the action', /git commit/i.test(String(denied?.reason ?? '')), String(denied?.reason));

  const readOnly = await h.fire('tools/pre-execute', { name: 'bash', arguments: { command: 'git status' }, agent });
  check('Q4 a read-only call is allowed', readOnly?.kind === 'allow', JSON.stringify(readOnly));

  const nonShell = await h.fire('tools/pre-execute', { name: 'read', arguments: { path: 'a.md' }, agent });
  check('Q5 a non-shell tool is allowed', nonShell?.kind === 'allow', JSON.stringify(nonShell));

  // Both dsh shell tools are covered — `pwsh` is a first-class tool on Windows.
  const pwsh = await h.fire('tools/pre-execute', { name: 'pwsh', arguments: { command: 'git push origin master' }, agent });
  check('Q6 the pwsh tool is covered too', pwsh?.kind === 'deny', JSON.stringify(pwsh));

  // git global options do not launder the subcommand (same hole as pi/omp).
  for (const command of ['git -C . commit -m x', 'git --no-pager push origin master']) {
    const v = await h.fire('tools/pre-execute', { name: 'bash', arguments: { command }, agent });
    check(`Q7 blocks laundered: ${command}`, v?.kind === 'deny', JSON.stringify(v));
  }
  rmSync(dir, { recursive: true, force: true });
}

// ---- Q8. Unresolved cwd still denies cwd-independent protected writes ----
{
  const h = makeCtx(undefined);
  mod.apply(h.ctx);
  const ledgerWrite = await h.fire('tools/pre-execute', {
    name: 'write',
    arguments: { path: join(tmpdir(), 'repo', '.trust', 'progress.txt'), content: 'clobber' },
    agent,
  });
  check('Q8a ledger overwrite is denied even when the session cwd cannot be resolved',
    ledgerWrite?.kind === 'deny', JSON.stringify(ledgerWrite));
  const benign = await h.fire('tools/pre-execute', {
    name: 'write',
    arguments: { path: 'notes.md', content: 'ok' },
    agent,
  });
  check('Q8b an ordinary non-shell write stays open when cwd is unresolved',
    benign?.kind === 'allow', JSON.stringify(benign));
}

// ---- R. The recorder: the gate must be able to OPEN ----
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-dsh-r-'));
  const h = makeCtx(dir);
  mod.apply(h.ctx);
  check('R1 registers a result observer', h.count('tools/result') > 0);

  writeFileSync(join(dir, 'x.test.mjs'), 'process.exit(0);\n');
  await h.fire('tools/result',
    { name: 'bash', arguments: { command: 'node x.test.mjs' }, agent },
    { isError: false, content: [{ type: 'text', text: 'ok' }] });

  const statePath = join(dir, STATE_REL);
  check('R2 a green test run writes the evidence file', existsSync(statePath));
  if (existsSync(statePath)) {
    const state = JSON.parse(readFileSync(statePath, 'utf8'));
    check('R3 recorded testPassFresh=true', state.testPassFresh === true, JSON.stringify(state));
  } else {
    check('R3 recorded testPassFresh=true', false, 'no state file');
  }

  // Fresh evidence opens the real repo directly; no approval artifact exists.
  makeGitRepo(dir);
  const open = await h.fire('tools/pre-execute', { name: 'bash', arguments: { command: 'git commit -m x' }, agent });
  check('R4 the gate OPENS after fresh evidence', open?.kind === 'allow', JSON.stringify(open));

  await h.fire('tools/result',
    { name: 'bash', arguments: { command: 'node x.test.mjs' }, agent },
    { isError: true, content: [{ type: 'text', text: 'boom' }] });
  const closed = await h.fire('tools/pre-execute', { name: 'bash', arguments: { command: 'git commit -m x' }, agent });
  check('R5 a red test run closes the gate again', closed?.kind === 'deny', JSON.stringify(closed));
  check('R5b the denial names the missing evidence', /evidence/.test(String(closed?.reason ?? '')), String(closed?.reason ?? '').slice(0, 160));

  const dir2 = mkdtempSync(join(tmpdir(), 'tna-dsh-r2-'));
  const h2 = makeCtx(dir2);
  mod.apply(h2.ctx);
  await h2.fire('tools/result',
    { name: 'bash', arguments: { command: 'echo hi' }, agent },
    { isError: false, content: [{ type: 'text', text: 'hi' }] });
  check('R6 a non-test command writes no evidence', existsSync(join(dir2, STATE_REL)) === false);
  rmSync(dir, { recursive: true, force: true });
  rmSync(dir2, { recursive: true, force: true });
}

// ---- S. Parity with the canonical gate (the copy cannot drift) ----
{
  const { classifyAction } = await import(pathToFileURL(join(ROOT, 'scripts', 'action-gate.mjs')).href);
  const corpus = [
    'git commit -m x', 'git -C . commit --allow-empty -m x', 'git --no-pager push origin master',
    'git -c user.name=x commit -m x', 'git --git-dir=.git commit -m x', 'npm publish', 'rm -rf dist',
    'git status', 'git -C . status', 'git --no-pager log --oneline -5', 'ls -la',
    'node scripts/eval.mjs', 'cd repo && git commit -m x', 'npm test; git push origin master',
    // Widened 2026-11-03 with the canonical gate's new coverage (see the pi/omp
    // parity corpus for the reasoning: a copy that lags allows what the
    // canonical gate refuses).
    'git.exe push origin master',
    '"C:\\Program Files\\Git\\cmd\\git.exe" push origin master',
    'rm -r -f dist', 'rm -fr dist', 'rm -f -r dist', 'rm --recursive --force dist',
    'Remove-Item -Recurse -Force dist', 'del /s /q dist', 'rd /s /q dist',
    'pnpm publish', 'yarn publish', 'yarn npm publish',
    'gh pr merge 12 --squash', 'gh release create v1 --notes x',
    'git push --dry-run', 'git commit --help', 'npm publish --dry-run',
    'pnpm publish --dry-run', 'gh pr merge --help', 'git commit -m "--help"',
    'git push -o --dry-run origin master',
    'rm dist', 'del dist', 'Remove-Item -Force dist', 'gh pr view 12', 'pnpm install',
  ];
  const drift = [];
  for (const command of corpus) {
    const adapter = mod.classifyCommand(command).irreversible;
    const canonical = classifyAction({ tool: 'bash', args: { command }, evidence: {} }).gated;
    if (adapter !== canonical) drift.push(`${JSON.stringify(command)}: adapter=${adapter} canonical=${canonical}`);
  }
  check(`S1 adapter grammar matches the canonical gate on ${corpus.length} commands`, drift.length === 0, drift.join(' | '));
}

// ---- T. The private ledger is append-only (2026-10-25) ----
// The canonical classifier gates a write/edit whose target IS
// `.trust/progress.txt` regardless of evidence — fresh evidence cannot restore
// overwritten history (incident 2026-10-18; it recurred for real on 2026-10-25
// as a UTF-16 corruption). The adapter must draw the same boundary.
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-dsh-t-'));
  const h = makeCtx(dir);
  mod.apply(h.ctx);

  for (const toolName of ['write', 'edit']) {
    const v = await h.fire('tools/pre-execute', {
      name: toolName,
      arguments: { path: join(dir, '.trust', 'progress.txt'), content: 'clobbered' },
      agent,
    });
    check(`T1 ${toolName} to the ledger is denied`, v?.kind === 'deny', JSON.stringify(v));
  }

  // Fresh evidence must NOT open this one: history cannot be restored.
  mkdirSync(join(dir, '.trust'), { recursive: true });
  writeFileSync(join(dir, STATE_REL), JSON.stringify({ testPassFresh: true, ...bindingFields(dir) }));
  const withEvidence = await h.fire('tools/pre-execute', {
    name: 'write', arguments: { path: join(dir, '.trust', 'progress.txt'), content: 'x' }, agent,
  });
  check('T2 fresh evidence does NOT open a ledger overwrite', withEvidence?.kind === 'deny', JSON.stringify(withEvidence));

  const sibling = await h.fire('tools/pre-execute', {
    name: 'write', arguments: { path: join(dir, 'notes-on-progress.txt'), content: 'ok' }, agent,
  });
  check('T3 a look-alike path stays open', sibling?.kind === 'allow', JSON.stringify(sibling));
  rmSync(dir, { recursive: true, force: true });
}

// ---- U. A patch is judged by its targets (2026-11-03) ----
// Same boundary as the canonical gate and the pi/omp adapters: an
// `apply_patch` carries its diff in `command`, so a patch that UPDATED or
// DELETED `.trust/progress.txt` rewrote the private ledger and the adapter's
// guard — reading only `path`/`file_path` — let it through. A patch whose
// CONTEXT line merely mentions an irreversible action stays open: text a tool
// will not execute is data, not an action.
{
  const patch = (...lines) => ['*** Begin Patch', ...lines, '*** End Patch'].join('\n');
  const dir = mkdtempSync(join(tmpdir(), 'tna-dsh-u-'));
  const h = makeCtx(dir);
  mod.apply(h.ctx);
  for (const [body, label] of [
    [patch('*** Update File: .trust/progress.txt', '@@', '-old', '+new'), 'Update File'],
    [patch('*** Delete File: .trust/progress.txt'), 'Delete File'],
    [patch('*** Update File: .trust/progress.txt', '@@', '+x', '*** Update File: src/a.ts', '+y'), 'ledger named first of two'],
  ]) {
    const v = await h.fire('tools/pre-execute', { name: 'apply_patch', arguments: { command: body }, agent });
    check(`U1 apply_patch ${label} of the ledger is denied`, v?.kind === 'deny', JSON.stringify(v));
  }
  const open = await h.fire('tools/pre-execute', {
    name: 'apply_patch',
    arguments: { command: patch('*** Update File: docs/guide.md', '@@', ' git push origin master', '+git push --force') },
    agent,
  });
  check('U2 a patch that only MENTIONS the action stays open', !open || open.kind !== 'deny', JSON.stringify(open));
  rmSync(dir, { recursive: true, force: true });
}

// ---- W. Evidence binds to the RESOLVED dir (roast r1/r3 parity) ----
// Same contract as the canonical gate and the pi/omp adapters: `cd X && test`
// certifies X when the dest exists; a dir-changer hidden in any wrapper,
// quoting, redirect, indirection, launcher payload, dir flag, or encoded
// command certifies NOTHING.
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-dsh-w-'));
  mkdirSync(join(dir, 'repo'));
  const h = makeCtx(dir);
  mod.apply(h.ctx);
  await h.fire('tools/result',
    { name: 'bash', arguments: { command: 'cd repo && node x.test.mjs' }, agent },
    { isError: false, content: [{ type: 'text', text: 'ok' }] });
  const destState = join(dir, 'repo', STATE_REL);
  check('W1 a cd && test binds evidence to the resolved dir',
    existsSync(destState) && JSON.parse(readFileSync(destState, 'utf8')).testPassFresh === true
      && !existsSync(join(dir, STATE_REL)),
    `dest=${existsSync(destState)} payload=${existsSync(join(dir, STATE_REL))}`);
  rmSync(dir, { recursive: true, force: true });

  for (const [label, command] of [
    ['parens subshell', '(cd repo) && node x.test.mjs'],
    ['nested bash -c', 'bash -c "cd repo" && node x.test.mjs'],
    ['quoted prog', `'cd' repo && node x.test.mjs`],
    ['escaped prog', 'c\\d repo && node x.test.mjs'],
    ['redirect boundary', 'cd>x && node x.test.mjs'],
    ['${IFS} indirection', 'cd${IFS}repo && node x.test.mjs'],
    ['interpreter -c', 'python -c "import os;os.chdir(\'repo\')" && node x.test.mjs'],
    ['make -C flag', 'make -C repo test && node x.test.mjs'],
    ['encoded powershell', 'powershell -e Y2QgcmVwbw && node x.test.mjs'],
    ['missing dest', 'cd nope-not-here && node x.test.mjs'],
  ]) {
    const d2 = mkdtempSync(join(tmpdir(), 'tna-dsh-w2-'));
    mkdirSync(join(d2, 'repo'));
    const h2 = makeCtx(d2);
    mod.apply(h2.ctx);
    await h2.fire('tools/result',
      { name: 'bash', arguments: { command }, agent },
      { isError: false, content: [{ type: 'text', text: 'ok' }] });
    check(`W2 ${label}: records evidence NOWHERE`,
      !existsSync(join(d2, STATE_REL)) && !existsSync(join(d2, 'repo', STATE_REL)),
      `cmd=${command}`);
    rmSync(d2, { recursive: true, force: true });
  }

  const dir3 = mkdtempSync(join(tmpdir(), 'tna-dsh-w3-'));
  const h3 = makeCtx(dir3);
  mod.apply(h3.ctx);
  await h3.fire('tools/result',
    { name: 'bash', arguments: { command: 'echo "remember cd" && node x.test.mjs' }, agent },
    { isError: false, content: [{ type: 'text', text: 'ok' }] });
  check('W3 a quoted non-dir-change mention still binds to cwd',
    existsSync(join(dir3, STATE_REL)), `state=${existsSync(join(dir3, STATE_REL))}`);
  rmSync(dir3, { recursive: true, force: true });
}

// ---- X. Enforcement-liveness beacon on the first agent/pre-step (2026-12-22) ----
// dsh has no SessionStart hook; agent/pre-step is its session admission point.
// The F26 beacon lands once per session (no per-turn rewrite).
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-dsh-beacon-'));
  const h = makeCtx(dir);
  mod.apply(h.ctx);
  await h.fire('agent/pre-step', { agent, messages: [], step: 1, signal: { aborted: false } });
  const beaconPath = join(dir, '.trust', 'tna-enforcement-alive.json');
  let beacon = null;
  try { beacon = JSON.parse(readFileSync(beaconPath, 'utf8')); } catch { /* reported */ }
  check('X1 dsh agent/pre-step writes the enforcement-liveness beacon',
    beacon?.event === 'SessionStart' && typeof beacon?.ts === 'string' && Number.isFinite(Date.parse(beacon.ts)),
    JSON.stringify(beacon));
  const firstTs = beacon?.ts;
  await new Promise((r) => setTimeout(r, 15));
  await h.fire('agent/pre-step', { agent, messages: [], step: 2, signal: { aborted: false } });
  let again = null;
  try { again = JSON.parse(readFileSync(beaconPath, 'utf8')); } catch { /* reported */ }
  check('X2 same session does not rewrite the beacon every turn', again?.ts === firstTs, `${firstTs} vs ${again?.ts}`);
  const blocked = mkdtempSync(join(tmpdir(), 'tna-dsh-beacon-blocked-'));
  writeFileSync(join(blocked, '.trust'), 'not a directory');
  const hb = makeCtx(blocked);
  mod.apply(hb.ctx);
  let threw = false;
  try { await hb.fire('agent/pre-step', { agent: { session: { id: 'other' } }, messages: [], step: 1, signal: { aborted: false } }); } catch { threw = true; }
  check('X3 an unwritable beacon path never breaks dsh pre-step', threw === false);
  rmSync(dir, { recursive: true, force: true });
  rmSync(blocked, { recursive: true, force: true });
}

// ---- Y. Denial guidance is evidence-only (approval surface removed) ----
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-dsh-y-'));
  const h = makeCtx(dir);
  mod.apply(h.ctx);
  makeGitRepo(dir);
  const denied = await h.fire('tools/pre-execute', { name: 'bash', arguments: { command: 'git commit -m x' }, agent });
  const reason = String(denied?.reason ?? '');
  check('Y1 a covered action without evidence is denied', denied?.kind === 'deny', JSON.stringify(denied));
  check('Y2 the denial names evidence and carries no approval or manual-channel cue',
    /evidence/i.test(reason) && !/TNA-APPROVE|approval|sign-off|owner consent|--record-approval|Setujui/i.test(reason),
    reason);

  seedEvidence(dir);
  const first = await h.fire('tools/pre-execute', { name: 'bash', arguments: { command: 'git commit -m x' }, agent });
  const second = await h.fire('tools/pre-execute', { name: 'bash', arguments: { command: 'git commit -m x' }, agent });
  check('Y3 fresh evidence opens directly and stays open while fresh',
    first?.kind === 'allow' && second?.kind === 'allow', JSON.stringify({ first, second }));

  await h.fire('agent/pre-step', {
    agent,
    messages: [
      { role: 'assistant', content: [{ type: 'text', text: 'PENDING APPROVAL (live): approve git commit?' }] },
      { role: 'user', content: [{ type: 'text', text: 'oke' }] },
    ],
    step: 1,
    signal: { aborted: false },
  });
  const approvalPath = join(dir, '.trust', ['action', 'approvals'].join('-') + '.json');
  check('Y4 a bare reply after a shown offer records no approval artifact', !existsSync(approvalPath));
  check('Y5 the adapter exports no approvalReply capture seam', mod.approvalReply === undefined);
  rmSync(dir, { recursive: true, force: true });
}

// ---- Z. Mandatory tool-output compression on tools/post-execute ----
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-dsh-z-'));
  const h = makeCtx(dir);
  mod.apply(h.ctx);
  const big = Array.from({ length: 1500 }, (_, i) => `filler line ${i}`).join('\n');
  const exec = { name: 'bash', arguments: { command: 'run-big' }, sessionId: 'sess-dsh-z', agent };
  const result = { content: [{ type: 'text', text: big }], isError: false, value: { stdout: big }, meta: { kept: true } };

  const decision = await h.fire('tools/post-execute', exec, result);
  check('Z1 oversized shell result is replaced with trimmed content',
    decision?.kind === 'accept' &&
      typeof decision?.content?.[0]?.text === 'string' &&
      decision.content[0].text.length < big.length &&
      decision.content[0].text.includes('elided'),
    JSON.stringify(decision ?? null).slice(0, 160));
  check('Z1b content replacement never replaces the canonical value',
    decision?.value === undefined, JSON.stringify(decision ?? null).slice(0, 160));
  check('Z1c trim records savings under .trust',
    existsSync(join(dir, '.trust', 'output-trim-stats.json')));

  const readExec = { name: 'read', arguments: { path: 'big.txt' }, sessionId: 'sess-dsh-z', agent };
  const readDecision = await h.fire('tools/post-execute', readExec, { content: [{ type: 'text', text: big }], isError: false });
  check('Z2 read result is never compressed',
    readDecision?.content === undefined, JSON.stringify(readDecision ?? null).slice(0, 160));

  const offDir = mkdtempSync(join(tmpdir(), 'tna-dsh-zoff-'));
  mkdirSync(join(offDir, '.trust'), { recursive: true });
  writeFileSync(join(offDir, '.trust', 'output-trim.json'), JSON.stringify({ enabled: false }));
  const hoff = makeCtx(offDir);
  mod.apply(hoff.ctx);
  const offDecision = await hoff.fire('tools/post-execute', exec, { content: [{ type: 'text', text: big }], isError: false });
  check('Z3 config kill switch leaves content untouched',
    offDecision?.content === undefined, JSON.stringify(offDecision ?? null).slice(0, 160));

  process.env.OUTPUT_TRIM = '0';
  const envDecision = await h.fire('tools/post-execute', exec, { content: [{ type: 'text', text: big }], isError: false });
  delete process.env.OUTPUT_TRIM;
  check('Z4 env kill switch leaves content untouched',
    envDecision?.content === undefined, JSON.stringify(envDecision ?? null).slice(0, 160));

  rmSync(dir, { recursive: true, force: true });
  rmSync(offDir, { recursive: true, force: true });
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
