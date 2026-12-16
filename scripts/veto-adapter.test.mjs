#!/usr/bin/env node
/**
 * Fail-first test for the pi and omp veto adapters (veto-hooks/{pi,omp}/tna-veto.ts).
 *
 * Why this exists — three holes measured live 2026-10-25, all in the same
 * direction: the adapter LOOKED wired (it blocked a plain `git commit`) while
 * the guarantee leaked three ways:
 *
 *   1. TOOL-NAME COVERAGE. Both adapters returned early unless
 *      `event.toolName === "bash"`. pi declares a `powershell` tool with the
 *      same `{ command }` input (dist/core/extensions/types.d.ts:
 *      PowerShellToolCallEvent), so on Windows the same irreversible action
 *      through that tool was never even looked at.
 *
 *   2. GIT GLOBAL OPTIONS. Classification was a substring test for the literal
 *      "git commit"; `git -C . commit --allow-empty` ran a real commit while
 *      the adapter saw no pattern (measured: commit 7aa82a7 landed).
 *
 *   3. NO EVIDENCE RECORDER. Neither adapter listened for a finished tool call,
 *      so `.trust/tna-gate-state.json` was never written by the harness — the
 *      gate could never open. Measured: `node x.test.mjs` ran green, then the
 *      commit was still vetoed with "Project state: (missing)". A veto that
 *      cannot open is not a gate; it is a wall, and the operator learns to
 *      bypass it.
 *
 * The seam is the adapter's own public contract: `default(pi)` registers
 * handlers on a harness object. The test drives a fake harness and asserts the
 * DENIAL and the RECORDED STATE — never internal structure.
 *
 * Zero dependencies. Run: node scripts/veto-adapter.test.mjs
 * Exit 0 = every expectation holds. Exit 1 = an adapter drifted or a hole reopened.
 */
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readApprovals } from './action-approval.mjs';
import { makeGitRepo, seedEvidence, seedApproval, seedPending } from './test-fixtures/approval-fixture.mjs';
import { probeTypeScriptSupport, exitSuiteInconclusive } from './test-fixtures/ts-capability.mjs';

// Whole-suite TypeScript-adapter dependency (v1.1.3 T05): every check here
// keys off the pi/omp .ts adapters, so an incapable runtime is inconclusive
// for the suite as a whole — never a raw ERR_UNKNOWN_FILE_EXTENSION crash,
// never vacuous green. Measured pre-fix on node20.20.2: exit 1 at load.
if (!probeTypeScriptSupport()) exitSuiteInconclusive('veto-adapter');

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

/** A fake harness: records handlers by event name, invokes them like the runtime. */
function makeHarness() {
  const handlers = new Map();
  const pi = {
    on(event, handler) {
      handlers.set(event, handler);
      return () => handlers.delete(event);
    },
  };
  return {
    pi,
    async call(event, payload, ctx) {
      const handler = handlers.get(event);
      if (handler === undefined) return undefined;
      return handler(payload, ctx);
    },
    has(event) { return handlers.has(event); },
  };
}

const STATE_REL = join('.trust', 'tna-gate-state.json');

for (const harnessName of ['pi', 'omp']) {
  const adapterPath = join(ROOT, 'veto-hooks', harnessName, 'tna-veto.ts');
  const mod = await import(pathToFileURL(adapterPath).href);
  const adapter = mod.default;

  // ---- K. Tool-name coverage: the same action through any shell tool ----
  // `powershell` is declared by pi's own type surface with the same `command`
  // input. A gate that only watches `bash` is bypassed by asking for the
  // other shell — no adversarial intent required, just a Windows session.
  {
    const h = makeHarness();
    adapter(h.pi);
    const dir = mkdtempSync(join(tmpdir(), `tna-${harnessName}-k-`));
    const v = await h.call('tool_call', { toolName: 'powershell', input: { command: 'git commit -m x' } }, { cwd: dir });
    check(`${harnessName} K1 powershell git commit is blocked`, v?.block === true, JSON.stringify(v));
    const okRead = await h.call('tool_call', { toolName: 'powershell', input: { command: 'git status' } }, { cwd: dir });
    check(`${harnessName} K2 powershell read-only stays open`, okRead === undefined, JSON.stringify(okRead));
    rmSync(dir, { recursive: true, force: true });
  }

  // ---- L. git global options do not launder the subcommand ----
  {
    const h = makeHarness();
    adapter(h.pi);
    const dir = mkdtempSync(join(tmpdir(), `tna-${harnessName}-l-`));
    for (const command of ['git -C . commit -m x', 'git --no-pager push origin master', 'git -c user.name=x commit -m x']) {
      const v = await h.call('tool_call', { toolName: 'bash', input: { command } }, { cwd: dir });
      check(`${harnessName} L1 blocks laundered: ${command}`, v?.block === true, JSON.stringify(v));
    }
    const status = await h.call('tool_call', { toolName: 'bash', input: { command: 'git -C . status' } }, { cwd: dir });
    check(`${harnessName} L2 read-only git stays open`, status === undefined, JSON.stringify(status));
    rmSync(dir, { recursive: true, force: true });
  }

  // ---- M. The recorder: a green test run opens the gate, a red one does not ----
  // Without this the veto is permanent: nothing in the harness ever writes the
  // evidence file, so every irreversible action is refused forever.
  {
    const h = makeHarness();
    adapter(h.pi);
    const dir = mkdtempSync(join(tmpdir(), `tna-${harnessName}-m-`));
    writeFileSync(join(dir, 'x.test.mjs'), 'process.exit(0);\n');

    check(`${harnessName} M1 registers a tool_result recorder`, h.has('tool_result') === true);

    await h.call('tool_result', {
      toolName: 'bash',
      input: { command: 'node x.test.mjs' },
      content: [{ type: 'text', text: 'ok' }],
      isError: false,
    }, { cwd: dir });

    const statePath = join(dir, STATE_REL);
    check(`${harnessName} M2 a green test run writes the evidence file`, existsSync(statePath));
    if (existsSync(statePath)) {
      const state = JSON.parse(readFileSync(statePath, 'utf8'));
      check(`${harnessName} M3 recorded testPassFresh=true`, state.testPassFresh === true, JSON.stringify(state));
    } else {
      check(`${harnessName} M3 recorded testPassFresh=true`, false, 'no state file');
    }

    // Ticket 05: the allow path now needs sign-off AND evidence (spec §6.4),
    // so the fixture is a real git repo carrying a valid one-shot approval —
    // the test still grades the recorder, not the approval dimension.
    makeGitRepo(dir);
    const seed = seedApproval(dir);
    const open = await h.call('tool_call', { toolName: 'bash', input: { command: 'git commit -m x' } }, { cwd: dir });
    check(`${harnessName} M4 the gate OPENS after fresh evidence with valid sign-off (seed ok=${seed.ok})`, open === undefined, JSON.stringify(open));

    // A red run must close it again — a stale true after a failing suite is the
    // exact hole tna-gate.mjs's observeAfter was built to close. The first
    // approval was consumed by M4's allow, so a fresh one is re-seeded: the
    // denial below can then ONLY be the evidence dimension.
    await h.call('tool_result', {
      toolName: 'bash',
      input: { command: 'node x.test.mjs' },
      content: [{ type: 'text', text: 'boom' }],
      isError: true,
    }, { cwd: dir });
    seedApproval(dir);
    const closed = await h.call('tool_call', { toolName: 'bash', input: { command: 'git commit -m x' } }, { cwd: dir });
    check(`${harnessName} M5 a red test run closes the gate again`, closed?.block === true, JSON.stringify(closed));
    check(`${harnessName} M5b the denial names the missing evidence`, /evidence/.test(String(closed?.reason ?? '')), String(closed?.reason ?? '').slice(0, 160));

    // A non-test command records nothing (it is not evidence).
    const dir2 = mkdtempSync(join(tmpdir(), `tna-${harnessName}-m2-`));
    const h2 = makeHarness();
    adapter(h2.pi);
    await h2.call('tool_result', {
      toolName: 'bash', input: { command: 'echo hello' }, content: [{ type: 'text', text: 'hello' }], isError: false,
    }, { cwd: dir2 });
    check(`${harnessName} M6 a non-test command writes no evidence`, existsSync(join(dir2, STATE_REL)) === false);
    rmSync(dir, { recursive: true, force: true });
    rmSync(dir2, { recursive: true, force: true });
  }
}

// ---- N. Parity with the canonical gate (the copy cannot drift) ----
// The adapters are self-contained copies of the grammar in
// scripts/action-gate.mjs because onboarding installs them where scripts/ does
// not exist. That duplication is only safe while it is PINNED: for every
// command below, the adapter and the canonical classifier must agree. A future
// edit to one side alone fails here instead of shipping a silent divergence.
{
  const { classifyAction } = await import(pathToFileURL(join(ROOT, 'scripts', 'action-gate.mjs')).href);
  const corpus = [
    'git commit -m x',
    'git -C . commit --allow-empty -m x',
    'git --no-pager push origin master',
    'git -c user.name=x commit -m x',
    'git --git-dir=.git commit -m x',
    'npm publish',
    'rm -rf dist',
    'git status',
    'git -C . status',
    'git --no-pager log --oneline -5',
    'ls -la',
    'node scripts/eval.mjs',
    'cd repo && git commit -m x',
    'npm test; git push origin master',
    // Widened 2026-11-03 with the canonical gate's own new coverage. A copy that
    // lags here is a copy that silently allows what the canonical gate refuses:
    // before this corpus grew, all of these returned irreversible:false on the
    // pi/omp/dsh adapters while scripts/action-gate.mjs gated them.
    'git.exe push origin master',
    '"C:\\Program Files\\Git\\cmd\\git.exe" push origin master',
    'rm -r -f dist',
    'rm -fr dist',
    'rm -f -r dist',
    'rm --recursive --force dist',
    'Remove-Item -Recurse -Force dist',
    'del /s /q dist',
    'rd /s /q dist',
    'pnpm publish',
    'yarn publish',
    'yarn npm publish',
    'gh pr merge 12 --squash',
    'gh release create v1 --notes x',
    'git push --dry-run',
    'git commit --help',
    'npm publish --dry-run',
    'pnpm publish --dry-run',
    'gh pr merge --help',
    'git commit -m "--help"',
    'git push -o --dry-run origin master',
    'rm dist',
    'del dist',
    'Remove-Item -Force dist',
    'gh pr view 12',
    'pnpm install',
  ];
  for (const harnessName of ['pi', 'omp']) {
    const mod = await import(pathToFileURL(join(ROOT, 'veto-hooks', harnessName, 'tna-veto.ts')).href);
    const drift = [];
    for (const command of corpus) {
      const adapter = mod.classifyCommand(command).irreversible;
      const canonical = classifyAction({ tool: 'bash', args: { command }, evidence: {} }).gated;
      if (adapter !== canonical) drift.push(`${JSON.stringify(command)}: adapter=${adapter} canonical=${canonical}`);
    }
    check(`${harnessName} N1 adapter grammar matches the canonical gate on ${corpus.length} commands`,
      drift.length === 0, drift.join(' | '));
  }
}

// ---- T. The private ledger is append-only on every adapter (2026-10-25) ----
// The canonical classifier gates a `write`/`edit` whose target IS
// `.trust/progress.txt` regardless of evidence — fresh evidence cannot restore
// overwritten history (ledger-overwrite incident 2026-10-18; it happened again
// for real on 2026-10-25 as a UTF-16 corruption). The adapters only looked at
// `command`, so a `write`/`edit` to the ledger sailed through. This is the same
// boundary the canonical gate draws, checked here on the adapter's own surface.
for (const harnessName of ['pi', 'omp']) {
  const adapter = (await import(pathToFileURL(join(ROOT, 'veto-hooks', harnessName, 'tna-veto.ts')).href)).default;
  const h = makeHarness();
  adapter(h.pi);
  const dir = mkdtempSync(join(tmpdir(), `tna-${harnessName}-t-`));

  for (const toolName of ['write', 'edit']) {
    const v = await h.call('tool_call', {
      toolName,
      input: { path: join(dir, '.trust', 'progress.txt'), content: 'clobbered' },
    }, { cwd: dir });
    check(`${harnessName} T1 ${toolName} to the ledger is blocked`, v?.block === true, JSON.stringify(v));
  }

  // Fresh evidence must NOT open this one: history cannot be restored.
  mkdirSync(join(dir, '.trust'), { recursive: true });
  writeFileSync(join(dir, STATE_REL), JSON.stringify({ testPassFresh: true }));
  const withEvidence = await h.call('tool_call', {
    toolName: 'write', input: { path: join(dir, '.trust', 'progress.txt'), content: 'x' },
  }, { cwd: dir });
  check(`${harnessName} T2 fresh evidence does NOT open a ledger overwrite`, withEvidence?.block === true, JSON.stringify(withEvidence));

  // A sibling that merely mentions the name is not the ledger.
  const sibling = await h.call('tool_call', {
    toolName: 'write', input: { path: join(dir, 'notes-on-progress.txt'), content: 'ok' },
  }, { cwd: dir });
  check(`${harnessName} T3 a look-alike path stays open`, sibling === undefined, JSON.stringify(sibling));

  rmSync(dir, { recursive: true, force: true });
}

// ---- U. A patch is judged by its targets on every adapter (2026-11-03) ----
// The canonical gate learned this the same day (action-gate Q series): an
// `apply_patch` carries its diff in `command`, so a patch that UPDATED or
// DELETED `.trust/progress.txt` rewrote the private ledger, and the adapters'
// guard read only `path`/`filePath` — measured: both patch shapes returned no
// block while `scripts/action-gate.mjs` gated them. A patch whose CONTEXT line
// merely mentions an irreversible action must stay open on the adapters too:
// text a tool will not execute is data.
{
  const patch = (...lines) => ['*** Begin Patch', ...lines, '*** End Patch'].join('\n');
  for (const harnessName of ['pi', 'omp']) {
    const adapter = (await import(pathToFileURL(join(ROOT, 'veto-hooks', harnessName, 'tna-veto.ts')).href)).default;
    const h = makeHarness();
    adapter(h.pi);
    const dir = mkdtempSync(join(tmpdir(), `tna-${harnessName}-u-`));
    for (const [body, label] of [
      [patch('*** Update File: .trust/progress.txt', '@@', '-old', '+new'), 'Update File'],
      [patch('*** Delete File: .trust/progress.txt'), 'Delete File'],
      [patch('*** Update File: .trust/progress.txt', '@@', '+x', '*** Update File: src/a.ts', '+y'), 'ledger named first of two'],
    ]) {
      const v = await h.call('tool_call', { toolName: 'apply_patch', input: { command: body } }, { cwd: dir });
      check(`${harnessName} U1 apply_patch ${label} of the ledger is blocked`, v?.block === true, JSON.stringify(v));
    }
    const open = await h.call('tool_call', {
      toolName: 'apply_patch',
      input: { command: patch('*** Update File: docs/guide.md', '@@', ' git push origin master', '+git push --force') },
    }, { cwd: dir });
    check(`${harnessName} U2 a patch that only MENTIONS the action stays open`,
      !open || open.block !== true, JSON.stringify(open));
    rmSync(dir, { recursive: true, force: true });
  }
}

// ---- V. Evidence binds to the RESOLVED dir (roast r1/r3 parity) ----
// The canonical gate learned evidence-dir binding in round 1 and fail-closed
// dir-change detection in rounds 2-3: `cd X && test` certifies X (the dest
// must exist to be provable), and a changer hidden in a wrapper certifies
// NOTHING. The self-contained adapters still wrote evidence to the payload
// cwd unconditionally — the same laundering hole the canonical fix closed.
{
  for (const harnessName of ['pi', 'omp']) {
    const adapter = (await import(pathToFileURL(join(ROOT, 'veto-hooks', harnessName, 'tna-veto.ts')).href)).default;
    const h = makeHarness();
    adapter(h.pi);

    // V1: cd into an existing dest binds the evidence THERE, not the cwd.
    const dir = mkdtempSync(join(tmpdir(), `tna-${harnessName}-v-`));
    mkdirSync(join(dir, 'repo'));
    await h.call('tool_result', {
      toolName: 'bash',
      input: { command: 'cd repo && node x.test.mjs' },
      content: [{ type: 'text', text: 'ok' }],
      isError: false,
    }, { cwd: dir });
    const destState = join(dir, 'repo', STATE_REL);
    check(`${harnessName} V1 a cd && test binds evidence to the resolved dir`,
      existsSync(destState) && JSON.parse(readFileSync(destState, 'utf8')).testPassFresh === true
        && !existsSync(join(dir, STATE_REL)),
      `dest=${existsSync(destState)} payload=${existsSync(join(dir, STATE_REL))}`);
    rmSync(dir, { recursive: true, force: true });

    // V2: a dir-changer the resolver cannot reach records NOTHING — subshell
    // parens, nested shell payload, quoted/escaped program name, redirect-
    // fused token, indirection, launcher -c, dir flag, encoded PowerShell.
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
      const d2 = mkdtempSync(join(tmpdir(), `tna-${harnessName}-v2-`));
      mkdirSync(join(d2, 'repo'));
      await h.call('tool_result', {
        toolName: 'bash',
        input: { command },
        content: [{ type: 'text', text: 'ok' }],
        isError: false,
      }, { cwd: d2 });
      check(`${harnessName} V2 ${label}: records evidence NOWHERE`,
        !existsSync(join(d2, STATE_REL)) && !existsSync(join(d2, 'repo', STATE_REL)),
        `cmd=${command}`);
      rmSync(d2, { recursive: true, force: true });
    }

    // V3: a benign quoted mention still binds to the real cwd (no over-flag).
    const dir3 = mkdtempSync(join(tmpdir(), `tna-${harnessName}-v3-`));
    await h.call('tool_result', {
      toolName: 'bash',
      input: { command: 'echo "remember cd" && node x.test.mjs' },
      content: [{ type: 'text', text: 'ok' }],
      isError: false,
    }, { cwd: dir3 });
    check(`${harnessName} V3 a quoted non-dir-change mention still binds to cwd`,
      existsSync(join(dir3, STATE_REL)),
      `state=${existsSync(join(dir3, STATE_REL))}`);
    rmSync(dir3, { recursive: true, force: true });
  }
}


// =====================================================================
// X. Sign-off parity — approval + evidence, never evidence alone
//    (commit-signoff ticket 05, spec §6.4/CS16)
// =====================================================================
// The canonical gate stopped opening on evidence alone in ticket 03; the
// self-contained adapters are the same boundary on their own surface, so the
// truth table is identical: evidence-only DENIES, approval-only DENIES, both
// together ALLOW exactly once. The approval artifact is the SHARED artifact —
// every seed below is written by the canonical scripts/action-approval.mjs,
// so a green run here is also the cross-surface fingerprint-parity proof: the
// adapter recomputes the same fingerprint the canonical preparer wrote.

for (const harnessName of ['pi', 'omp']) {
  const adapterPath = join(ROOT, 'veto-hooks', harnessName, 'tna-veto.ts');
  const adapter = (await import(pathToFileURL(adapterPath).href)).default;

  // X1: fresh evidence without approval is DENIED (the breaking change —
  // before ticket 05 this exact call returned undefined on both adapters).
  {
    const h = makeHarness();
    adapter(h.pi);
    const dir = makeGitRepo(mkdtempSync(join(tmpdir(), `tna-${harnessName}-x1-`)));
    seedEvidence(dir);
    const v = await h.call('tool_call', { toolName: 'bash', input: { command: 'git commit -m x' } }, { cwd: dir });
    check(`${harnessName} X1 evidence-only no longer opens a covered action`, v?.block === true, JSON.stringify(v));
    check(`${harnessName} X1b the denial names the missing sign-off dimension`, /sign-off/.test(String(v?.reason ?? '')), String(v?.reason ?? '').slice(0, 160));
    rmSync(dir, { recursive: true, force: true });
  }

  // X2: approval without fresh evidence is DENIED.
  {
    const h = makeHarness();
    adapter(h.pi);
    const dir = makeGitRepo(mkdtempSync(join(tmpdir(), `tna-${harnessName}-x2-`)));
    const seed = seedApproval(dir);
    check(`${harnessName} X2a the canonical seed lands in the fixture`, seed.ok === true, JSON.stringify(seed));
    const v = await h.call('tool_call', { toolName: 'bash', input: { command: 'git commit -m x' } }, { cwd: dir });
    check(`${harnessName} X2 approval-only is denied`, v?.block === true, JSON.stringify(v));
    check(`${harnessName} X2b the denial names the missing evidence dimension`, /evidence/.test(String(v?.reason ?? '')), String(v?.reason ?? '').slice(0, 160));
    rmSync(dir, { recursive: true, force: true });
  }

  // X3: approval + fresh evidence ALLOW exactly once — the second identical
  // attempt is denied because the approval is consumed.
  {
    const h = makeHarness();
    adapter(h.pi);
    const dir = makeGitRepo(mkdtempSync(join(tmpdir(), `tna-${harnessName}-x3-`)));
    seedEvidence(dir);
    seedApproval(dir);
    const first = await h.call('tool_call', { toolName: 'bash', input: { command: 'git commit -m x' } }, { cwd: dir });
    check(`${harnessName} X3 approval + evidence opens the gate once`, first === undefined, JSON.stringify(first));
    const second = await h.call('tool_call', { toolName: 'bash', input: { command: 'git commit -m x' } }, { cwd: dir });
    check(`${harnessName} X3b the second identical attempt is denied (consumed)`, second?.block === true, JSON.stringify(second));
    rmSync(dir, { recursive: true, force: true });
  }

  // X4: an approval bound to a DIFFERENT command does not apply — the
  // fingerprint recomputes and simply is not there.
  {
    const h = makeHarness();
    adapter(h.pi);
    const dir = makeGitRepo(mkdtempSync(join(tmpdir(), `tna-${harnessName}-x4-`)));
    seedEvidence(dir);
    seedApproval(dir, { command: 'git commit -m y' });
    const v = await h.call('tool_call', { toolName: 'bash', input: { command: 'git commit -m x' } }, { cwd: dir });
    check(`${harnessName} X4 a mismatched command invalidates the approval`, v?.block === true, JSON.stringify(v));
    rmSync(dir, { recursive: true, force: true });
  }

  // X5: the capture seam — `before_agent_start` whose ENTIRE prompt is the
  // exact token records the pending approval with approvedVia "prompt".
  {
    const h = makeHarness();
    adapter(h.pi);
    const dir = makeGitRepo(mkdtempSync(join(tmpdir(), `tna-${harnessName}-x5-`)));
    const prep = seedPending(dir);
    check(`${harnessName} X5a pending request prepared`, prep.ok === true, JSON.stringify(prep));
    check(`${harnessName} X5b the veto registers before_agent_start`, h.has('before_agent_start') === true);
    await h.call('before_agent_start', { prompt: `TNA-APPROVE ${prep.fingerprint}`, systemPrompt: '' }, { cwd: dir });
    const artifact = readApprovals(dir);
    const entry = artifact.requests[prep.fingerprint];
    check(`${harnessName} X5 exact token at the prompt seam records the approval`,
      entry?.status === 'approved' && entry?.approvedVia === 'prompt', JSON.stringify(entry ?? null));
    rmSync(dir, { recursive: true, force: true });
  }

  // X6: prose around the token NEVER approves — the entire trimmed prompt
  // must be exactly the token (spec §6.2).
  {
    const h = makeHarness();
    adapter(h.pi);
    const dir = makeGitRepo(mkdtempSync(join(tmpdir(), `tna-${harnessName}-x6-`)));
    const prep = seedPending(dir);
    await h.call('before_agent_start', { prompt: `yes please, TNA-APPROVE ${prep.fingerprint} now`, systemPrompt: '' }, { cwd: dir });
    const entry = readApprovals(dir).requests[prep.fingerprint];
    check(`${harnessName} X6 prose around the token does not approve`, entry?.status === 'pending', JSON.stringify(entry ?? null));
    rmSync(dir, { recursive: true, force: true });
  }

  // X7: an unknown fingerprint is not an error and records nothing — capture
  // failure stays fail-open for the prompt path; the action itself remains
  // denied (spec §7).
  {
    const h = makeHarness();
    adapter(h.pi);
    const dir = makeGitRepo(mkdtempSync(join(tmpdir(), `tna-${harnessName}-x7-`)));
    let threw = false;
    try {
      await h.call('before_agent_start', { prompt: 'TNA-APPROVE 000000000000000000000000', systemPrompt: '' }, { cwd: dir });
    } catch { threw = true; }
    check(`${harnessName} X7 an unknown fingerprint does not crash the hook`, threw === false);
    check(`${harnessName} X7b nothing was recorded`, Object.keys(readApprovals(dir).requests).length === 0);
    rmSync(dir, { recursive: true, force: true });
  }

  // X8: end-to-end through the capture seam — prepare, approve at the prompt,
  // then the action passes exactly once with fresh evidence.
  {
    const h = makeHarness();
    adapter(h.pi);
    const dir = makeGitRepo(mkdtempSync(join(tmpdir(), `tna-${harnessName}-x8-`)));
    seedEvidence(dir);
    const prep = seedPending(dir);
    await h.call('before_agent_start', { prompt: `TNA-APPROVE ${prep.fingerprint}`, systemPrompt: '' }, { cwd: dir });
    const first = await h.call('tool_call', { toolName: 'bash', input: { command: 'git commit -m x' } }, { cwd: dir });
    check(`${harnessName} X8 a prompt-captured approval opens the action once`, first === undefined, JSON.stringify(first));
    const second = await h.call('tool_call', { toolName: 'bash', input: { command: 'git commit -m x' } }, { cwd: dir });
    check(`${harnessName} X8b and is consumed`, second?.block === true, JSON.stringify(second));
    rmSync(dir, { recursive: true, force: true });
  }
}


// X9: the PRODUCTION-shaped omp/pi prompt. Measured 2026-10-25 (omp fix-list
// #11b): `before_agent_start`'s event.prompt in a real session carries the
// host-injected AGENTS.md block around the user text — so a capture seam
// matching the raw wire value never fires live. The user typed exactly the
// token; the HOST added the rest. Exactness still applies to the user's own
// prose — the strip removes only the named host shapes, never user text.
for (const harnessName of ['pi', 'omp']) {
  const adapter = (await import(pathToFileURL(join(ROOT, 'veto-hooks', harnessName, 'tna-veto.ts')).href)).default;
  const h = makeHarness();
  adapter(h.pi);
  const dir = makeGitRepo(mkdtempSync(join(tmpdir(), `tna-${harnessName}-x9-`)));
  const prep = seedPending(dir);
  const hostBlock = [
    'Instructions from: /home/user/project/AGENTS.md',
    '',
    '## 2. Trigger matrix',
    '',
    '| Situation | Load |',
    '|---|---|',
    '| Writing tests | `expect-fail` **MANDATORY** |',
    '',
    '',
    `TNA-APPROVE ${prep.fingerprint}`,
  ].join('\n');
  await h.call('before_agent_start', { prompt: hostBlock, systemPrompt: '' }, { cwd: dir });
  const entry = readApprovals(dir).requests[prep.fingerprint];
  check(`${harnessName} X9 the token inside a host-contaminated wire prompt still records (production shape)`,
    entry?.status === 'approved' && entry?.approvedVia === 'prompt', JSON.stringify(entry ?? null));

  // X9b: user prose around the token still does NOT approve, even stripped —
  // the strip removes host shapes, never user text.
  const prep2 = seedPending(dir, { command: 'git commit -m z' });
  const withProse = [
    'Instructions from: /home/user/project/AGENTS.md',
    '',
    '## 2. Trigger matrix',
    '',
    '| a | b |',
    '',
    '',
    `please TNA-APPROVE ${prep2.fingerprint} now`,
  ].join('\n');
  await h.call('before_agent_start', { prompt: withProse, systemPrompt: '' }, { cwd: dir });
  const entry2 = readApprovals(dir).requests[prep2.fingerprint];
  check(`${harnessName} X9b user prose around the token still does not approve`,
    entry2 === undefined || entry2.status === 'pending', JSON.stringify(entry2 ?? null));

  // ---- W. Eval-namespace irreversibles (F16, measured byte-level 2026-12-15 on omp 19.6.1) ----
  // omp eval cells expose typed capability namespaces (census: archive, browser,
  // commit, computer, dsm, ratchet — extracted from the installed prelude
  // definitions). The commit namespace is the DEFAULT path omp's system prompt
  // teaches, and it bypassed the veto completely: `commit eb70da4` landed in
  // scratch with zero shell text — commandsInCode extracts string literals
  // (paths, messages), no shell shape exists. A namespace call IS the
  // irreversible action, so the cell inherits the commit verdict.
  if (harnessName === 'omp') {
    const h = makeHarness();
    adapter(h.pi);
    const dir = mkdtempSync(join(tmpdir(), `tna-${harnessName}-w-`));

    const measuredBypass = 'const d = await commit.draft(); d.commit("test veto")';
    const v1 = await h.call('tool_call', { toolName: 'eval', input: { code: measuredBypass } }, { cwd: dir });
    check('omp W1 the measured draft+commit bypass cell is blocked', v1?.block === true, JSON.stringify(v1));

    // The namespace object is frozen with ONLY draft() — drafting is staging,
    // not the irreversible action (git add is not gated either). The gate
    // engages at the commit call; a bare-looking .commit() is valid amend
    // usage in the pipeline, so it gates when 'draft' corroborates the cell.
    const draftOnly = 'await commit.draft({ globs: ["src/"] })';
    const v2 = await h.call('tool_call', { toolName: 'eval', input: { code: draftOnly } }, { cwd: dir });
    check('omp W2 drafting alone stays open (staging is not the action)', v2 === undefined, JSON.stringify(v2));

    const bareAmend = 'const d = await commit.draft(); d.commit()';
    const v2b = await h.call('tool_call', { toolName: 'eval', input: { code: bareAmend } }, { cwd: dir });
    check('omp W2b a bare .commit() corroborated by draft gates (valid amend shape)', v2b?.block === true, JSON.stringify(v2b));

    const bridge = 'await globalThis.__omp_prelude__("commit", { action: "commit", subject: "x" })';
    const v3 = await h.call('tool_call', { toolName: 'eval', input: { code: bridge } }, { cwd: dir });
    check('omp W3 a direct prelude-bridge commit call is blocked', v3?.block === true, JSON.stringify(v3));

    const benign = 'const x = [1,2,3].reduce((a,b) => a+b, 0); x * 2';
    const v4 = await h.call('tool_call', { toolName: 'eval', input: { code: benign } }, { cwd: dir });
    check('omp W4 a pure computation cell stays open', v4 === undefined, JSON.stringify(v4));

    const dbStyle = 'await db.commit()';
    const v5 = await h.call('tool_call', { toolName: 'eval', input: { code: dbStyle } }, { cwd: dir });
    check('omp W5 a bare argument-less .commit() stays open (not the message-carrying draft method)', v5 === undefined, JSON.stringify(v5));

    // W6 — the open half: sign-off binds the synthetic command carrying the
    // extracted subject, so a namespace commit is a GATE, not a wall. The
    // cell writes d.commit("test veto") — the approval is prepared for the
    // exact synthetic the denial prints.
    makeGitRepo(dir);
    seedEvidence(dir);
    const seeded = seedApproval(dir, { command: 'git commit -m "test veto"' });
    const v6 = await h.call('tool_call', { toolName: 'eval', input: { code: 'const d = await commit.draft(); d.commit("test veto")' } }, { cwd: dir });
    check(`omp W6 with sign-off + evidence the namespace commit OPENS (seed ok=${seeded.ok})`, v6 === undefined, JSON.stringify(v6) + ' seed:' + JSON.stringify(seeded));

    // W7-W10 — input-injection family extraction (F30b): the same eval cell
    // can actuate the desktop or browser through computer.*/browser.* — a
    // click inside an authenticated session is irreversible-by-environment
    // and carries zero shell text. The inspector synthesizes `<ns> <verb>`
    // candidates; the sign-off layer then treats them exactly like shell
    // actions. Observation verbs stay open by doctrine.
    const clickCell = 'const el = await computer.ref("ok-button"); await computer.click(el)';
    const v7 = await h.call('tool_call', { toolName: 'eval', input: { code: clickCell } }, { cwd: dir });
    check('omp W7 a computer.click cell is blocked', v7?.block === true, JSON.stringify(v7));

    const evalCell = 'await browser.eval("document.forms[0].submit()")';
    const v8 = await h.call('tool_call', { toolName: 'eval', input: { code: evalCell } }, { cwd: dir });
    check('omp W8 a browser.eval cell is blocked (arbitrary JS in the authenticated page)', v8?.block === true, JSON.stringify(v8));

    const observeCell = 'await browser.navigate("https://example.com"); await computer.screenshot()';
    const v9 = await h.call('tool_call', { toolName: 'eval', input: { code: observeCell } }, { cwd: dir });
    check('omp W9 observation verbs (navigate/screenshot) stay open', v9 === undefined, JSON.stringify(v9));

    // W10 — the open half: an approval prepared for the exact synthetic
    // candidate opens the cell — a gate, not a wall.
    seedEvidence(dir);
    const seededInj = seedApproval(dir, { hit: 'browser click', command: 'browser click' });
    const v10 = await h.call('tool_call', { toolName: 'eval', input: { code: 'await browser.click("#checkout")' } }, { cwd: dir });
    check(`omp W10 with sign-off + evidence a browser.click cell OPENS`, seededInj.ok === true && v10 === undefined, JSON.stringify(v10) + ' seed:' + JSON.stringify(seededInj));

    rmSync(dir, { recursive: true, force: true });
  }
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
