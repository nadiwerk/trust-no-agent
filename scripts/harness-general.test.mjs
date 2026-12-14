#!/usr/bin/env node
/**
 * Fail-first test for docs/audit-run-blockers-2026-10-25.md — the GENERAL
 * findings, which apply to several harnesses at once.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * The per-harness suites (`dsh-fixlist`, `omp-fixlist`, `pi-recorder`) each closed
 * their own adapter. This file pins the findings the audit proved are NOT
 * harness-specific, measured across every path at once:
 *
 *   #2  a RED suite recorded as green   (pi, omp, gate-hook/canonical)
 *   #3  evidence never expires          (all four)
 *   #10 wrapper/interpreter blind       (pi)
 *   #12 done-gate block-type per shape  (pi, omp, dsh)
 *   #13 ledger append-only via shell    (canonical + pi + omp)
 *   #13b denial not logged → meter blind (pi)
 *   #14 logVeto turns a non-string cwd into a literal `[object Object]` dir
 *   #4  receipt veto anchors on the wrong ledger entry (canonical)
 *
 * Each check uses the harness's REAL result shape, not a synthetic one — that is
 * the lesson the audit states explicitly: "Test yang ada sekarang hijau karena
 * memakai bentuk yang salah".
 *
 * Zero dependencies. Run: node scripts/harness-general.test.mjs
 */
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { prepareApproval, recordApproval, readApprovals } from './action-approval.mjs';
import { makeGitRepo, seedEvidence, seedApproval } from './test-fixtures/approval-fixture.mjs';
import { probeTypeScriptSupport, TS_REQUIREMENT } from './test-fixtures/ts-capability.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

// Mixed-suite TypeScript honesty (v1.1.3 T05): the pi/omp adapter proofs in
// this file need type stripping; the canonical/doctor/plugin sections do not.
// An incapable runtime skips the TS-bound checks inconclusively — never a raw
// ERR_UNKNOWN_FILE_EXTENSION crash mid-run, never vacuous green (the banner
// never reads ALL PASS when anything was skipped). Measured pre-fix on
// node20.20.2: the suite died at the first TS import, exit 1.
const TS_SUPPORT = probeTypeScriptSupport();
const tsWhy = `runtime cannot import TypeScript adapters — requires ${TS_REQUIREMENT}; negative evidence from a dead import is never a pass`;
let inconclusive = 0;
const skip = (label, why) => {
  inconclusive++;
  console.log(`inconclusive - ${label} :: ${why}`);
};

const STATE_REL = join('.trust', 'tna-gate-state.json');
const LOG_REL = join('.trust', 'tna-gate-log.jsonl');

function makePiHarness() {
  const handlers = new Map();
  const pi = { on(e, h) { const l = handlers.get(e) ?? []; l.push(h); handlers.set(e, l); return () => {}; } };
  return {
    pi,
    async call(event, payload, ctx) {
      let out;
      for (const h of handlers.get(event) ?? []) {
        const r = await h(payload, ctx);
        if (r !== undefined) out = r;
      }
      return out;
    },
  };
}

async function loadVeto(harness) {
  const file = harness === 'dsh' ? 'tna-veto.mjs' : 'tna-veto.ts';
  return import(pathToFileURL(join(ROOT, 'veto-hooks', harness, file)).href);
}

/** Wire an adapter and return a `toolCall`/`toolResult` pair for its own contract. */
async function wireVeto(harness, dir) {
  const mod = await loadVeto(harness);
  if (harness === 'dsh') {
    const listeners = new Map();
    const ctx = {
      on(e, h) { const l = listeners.get(e) ?? []; l.push(h); listeners.set(e, l); return () => {}; },
      get(s) { return s === 'workingDirectory' ? { ensure: async (a) => { if (!a?.session) throw new Error('no agent'); return dir; }, get: (sess) => (sess ? dir : undefined) } : (s === 'tools' ? {} : undefined); },
    };
    mod.apply(ctx);
    const agent = { session: { id: 'fixture' } };
    return {
      listeners,
      async call(name, args) {
        const list = listeners.get('tools/pre-execute') ?? [];
        let i = 0;
        const next = async () => (i >= list.length ? { kind: 'allow' } : list[i++]({ name, agent, arguments: args }, next));
        return next();
      },
      async result(name, args, result) {
        for (const h of listeners.get('tools/result') ?? []) await h({ name, agent, arguments: args }, result);
      },
      // Waterfall-drive any registered event (the approval capture seam is
      // agent/pre-step, commit-signoff ticket 05) — same semantics as the
      // pre-execute chain: a terminal `allow` when no listener decides.
      async fireEvent(event, payload) {
        const list = listeners.get(event) ?? [];
        let i = 0;
        const next = async () => (i >= list.length ? { kind: 'allow' } : list[i++](payload, next));
        return next();
      },
    };
  }
  const h = makePiHarness();
  mod.default(h.pi);
  return {
    async call(name, args) {
      const r = await h.call('tool_call', { toolName: name, input: args }, { cwd: dir });
      // pi/omp signal a denial with `block: true`.
      return r === undefined ? { kind: 'allow' } : { kind: r.block === true ? 'deny' : 'allow', reason: r.reason };
    },
    async result(name, args, result) {
      await h.call('tool_result', { toolName: name, input: args, ...result }, { cwd: dir });
    },
    // Drive any registered event (the approval capture seam is
    // before_agent_start, commit-signoff ticket 05).
    async fireEvent(event, payload) {
      return h.call(event, payload, { cwd: dir });
    },
  };
}

// =====================================================================
// #2 — a RED suite must never be recorded as green (pi, omp)
// =====================================================================
if (!TS_SUPPORT) for (const harness of ['pi', 'omp']) skip(`${harness}: this section's adapter proof`, tsWhy);
for (const harness of (TS_SUPPORT ? ['pi', 'omp'] : [])) {
  const dir = mkdtempSync(join(tmpdir(), `tna-gen2-${harness}-`));
  const w = await wireVeto(harness, dir);

  // The REAL shape these harnesses send: an error flag plus an explicit exit code.
  await w.result('bash', { command: 'node x.test.mjs' }, { isError: true, exitCode: 1 });
  const afterRed = existsSync(join(dir, STATE_REL)) ? JSON.parse(readFileSync(join(dir, STATE_REL), 'utf8')) : null;
  check(`${harness} #2a a red run (isError+exitCode 1) records nothing or false`,
    afterRed === null || afterRed.testPassFresh !== true, JSON.stringify(afterRed));

  const gate = await w.call('bash', { command: 'git commit -m x' });
  check(`${harness} #2b the commit after a red run is DENIED`, gate.kind === 'deny', JSON.stringify(gate));

  // A green run with an explicit exit code must still open the gate.
  await w.result('bash', { command: 'node x.test.mjs' }, { isError: false, exitCode: 0 });
  const afterGreen = existsSync(join(dir, STATE_REL)) ? JSON.parse(readFileSync(join(dir, STATE_REL), 'utf8')) : null;
  check(`${harness} #2c a green run (exitCode 0) records true`, afterGreen?.testPassFresh === true, JSON.stringify(afterGreen));
  rmSync(dir, { recursive: true, force: true });
}

// =====================================================================
// #3 — evidence expires (pi, omp)
// =====================================================================
if (!TS_SUPPORT) for (const harness of ['pi', 'omp']) skip(`${harness}: this section's adapter proof`, tsWhy);
for (const harness of (TS_SUPPORT ? ['pi', 'omp'] : [])) {
  const dir = mkdtempSync(join(tmpdir(), `tna-gen3-${harness}-`));
  mkdirSync(join(dir, '.trust'), { recursive: true });
  writeFileSync(join(dir, STATE_REL), JSON.stringify({ testPassFresh: true, command: 'node x.test.mjs', updatedAt: '2020-01-01T00:00:00.000Z' }));
  const w = await wireVeto(harness, dir);
  const gate = await w.call('bash', { command: 'git commit -m x' });
  check(`${harness} #3 a 2020 state does not open the gate`, gate.kind === 'deny', JSON.stringify(gate));
  rmSync(dir, { recursive: true, force: true });
}

// =====================================================================
// #10 — wrapper / interpreter shapes (pi)
// =====================================================================
if (TS_SUPPORT) {
  const dir = mkdtempSync(join(tmpdir(), 'tna-gen10-'));
  const w = await wireVeto('pi', dir);
  for (const command of [
    'sudo git commit -m x',
    'bash -c "git commit -m x"',
    'sh -c "git push"',
    'env FOO=1 git commit -m x',
    'sudo -u root git commit -m x',
    'nohup git push origin master',
  ]) {
    const gate = await w.call('bash', { command });
    check(`pi #10 denies: ${command}`, gate.kind === 'deny', JSON.stringify(gate));
  }
  for (const command of ['git status', 'bash -c "git status"', 'sudo ls -la', 'echo "git commit"']) {
    const gate = await w.call('bash', { command });
    check(`pi #10 allows: ${command}`, gate.kind === 'allow', JSON.stringify(gate));
  }
  rmSync(dir, { recursive: true, force: true });
} else {
  skip('pi #10 wrapper/interpreter shapes', tsWhy);
}

// =====================================================================
// #13 — ledger append-only on the SHELL path (pi, omp)
// =====================================================================
if (!TS_SUPPORT) for (const harness of ['pi', 'omp']) skip(`${harness}: this section's adapter proof`, tsWhy);
for (const harness of (TS_SUPPORT ? ['pi', 'omp'] : [])) {
  const dir = mkdtempSync(join(tmpdir(), `tna-gen13-${harness}-`));
  mkdirSync(join(dir, '.trust'), { recursive: true });
  // Fresh evidence, so ONLY the ledger rule can block.
  writeFileSync(join(dir, STATE_REL), JSON.stringify({ testPassFresh: true, updatedAt: new Date().toISOString() }));
  const w = await wireVeto(harness, dir);

  for (const [tool, command] of [
    ['bash', '> .trust/progress.txt'],
    ['bash', 'echo x > .trust/progress.txt'],
    ['bash', 'Set-Content .trust/progress.txt "x"'],
    ['pwsh', 'Set-Content .trust/progress.txt "x"'],
    ['pwsh', 'Out-File .trust/progress.txt'],
    ['bash', 'echo x | tee .trust/progress.txt'],
  ]) {
    const gate = await w.call(tool, { command });
    check(`${harness} #13 denies ${tool}: ${command}`, gate.kind === 'deny', JSON.stringify(gate));
  }
  for (const command of ['echo x >> .trust/progress.txt', 'cat .trust/progress.txt', 'wc -l .trust/progress.txt']) {
    const gate = await w.call('bash', { command });
    check(`${harness} #13 allows: ${command}`, gate.kind === 'allow', JSON.stringify(gate));
  }
  rmSync(dir, { recursive: true, force: true });
}

// =====================================================================
// #13b — a denial is logged so the meter can count it (pi, omp)
// =====================================================================
if (!TS_SUPPORT) for (const harness of ['pi', 'omp']) skip(`${harness}: this section's adapter proof`, tsWhy);
for (const harness of (TS_SUPPORT ? ['pi', 'omp'] : [])) {
  const dir = mkdtempSync(join(tmpdir(), `tna-gen13b-${harness}-`));
  const w = await wireVeto(harness, dir);
  await w.call('bash', { command: 'git commit -m x' });
  check(`${harness} #13b a denial writes the veto log`, existsSync(join(dir, LOG_REL)));
  if (existsSync(join(dir, LOG_REL))) {
    const { parseVetoLog } = await import(pathToFileURL(join(HERE, 'gate-meter.mjs')).href);
    const { fires } = parseVetoLog(readFileSync(join(dir, LOG_REL), 'utf8'));
    check(`${harness} #13b the meter counts it`, fires === 1, String(fires));
  }
  rmSync(dir, { recursive: true, force: true });
}

// =====================================================================
// #12 — the done-gate recognises EVERY real block shape (pi, omp, dsh)
// =====================================================================
// pi emits `toolCall`, dsh emits `tool-call`, omp's adapter sees `toolCall`.
// All three spellings must count as evidence, or a turn that DID verify is
// flagged — a false positive that teaches the reader to ignore the notice.
{
  const SHAPES = ['tool-call', 'tool_use', 'toolCall'];

  // pi: agent_before_settle
  if (!TS_SUPPORT) skip('pi #12 block-shape evidence', tsWhy);
  else {
    const mod = await import(pathToFileURL(join(ROOT, 'veto-hooks', 'pi', 'tna-discipline.ts')).href);
    const h = makePiHarness();
    mod.default(h.pi);
    for (const shape of SHAPES) {
      const r = await h.call('agent_before_settle', {
        messages: [
          { role: 'user', content: [{ type: 'text', text: 'fix the bug' }] },
          { role: 'assistant', content: [{ type: shape, name: 'bash' }] },
          { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] },
        ],
      }, { cwd: ROOT });
      const flagged = /receipts gate/.test(JSON.stringify(r ?? {}));
      check(`pi #12 "${shape}" counts as evidence (no receipts notice)`, !flagged, String(JSON.stringify(r ?? {})).slice(0, 160));
    }
  }

  // omp: session_stop
  if (!TS_SUPPORT) skip('omp #12 block-shape evidence', tsWhy);
  else {
    const mod = await import(pathToFileURL(join(ROOT, 'veto-hooks', 'omp', 'tna-receipts-gate.ts')).href);
    for (const shape of SHAPES) {
      const h = makePiHarness();
      mod.default(h.pi);
      const r = await h.call('session_stop', {
        messages: [
          { role: 'user', content: [{ type: 'text', text: 'fix the bug' }] },
          { role: 'assistant', content: [{ type: shape, name: 'bash' }] },
          { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] },
        ],
      }, {});
      check(`omp #12 "${shape}" counts as evidence`, r?.decision !== 'block', String(JSON.stringify(r ?? {})).slice(0, 160));
    }
  }

  // dsh: agent/pre-step
  {
    const mod = await import(pathToFileURL(join(ROOT, 'veto-hooks', 'dsh', 'tna-discipline.mjs')).href);
    for (const shape of SHAPES) {
      const dir = mkdtempSync(join(tmpdir(), 'tna-gen12d-'));
      const listeners = new Map();
      const ctx = {
        on(e, h) { const l = listeners.get(e) ?? []; l.push(h); listeners.set(e, l); return () => {}; },
        get(s) { return s === 'workingDirectory' ? { ensure: async () => dir } : (s === 'tools' ? {} : undefined); },
      };
      mod.apply(ctx);
      const list = listeners.get('agent/pre-step') ?? [];
      let j = 0;
      const n = async () => (j >= list.length ? { kind: 'continue', messages: [] } : list[j++]({
        agent: { id: 'a' },
        messages: [
          { id: 'u', role: 'user', content: [{ type: 'text', text: 'fix the bug' }] },
          { id: 't', role: 'assistant', content: [{ type: shape, name: 'bash' }] },
          { id: 'a2', role: 'assistant', content: [{ type: 'text', text: 'Done.' }] },
        ],
        step: 2, turn: 1, signal: { aborted: false },
      }, n));
      const decision = await n();
      const flagged = /receipts gate/.test(JSON.stringify(decision ?? {}));
      check(`dsh #12 "${shape}" counts as evidence`, !flagged, JSON.stringify(decision).slice(0, 160));
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

// =====================================================================
// #14 — logVeto must not create a `[object Object]` directory
// =====================================================================
{
  const { logVeto } = await import(pathToFileURL(join(HERE, 'tna-gate.mjs')).href);
  const dir = mkdtempSync(join(tmpdir(), 'tna-gen14-'));
  const prev = process.cwd();
  process.chdir(dir);
  try {
    const ok = logVeto({ path: '/tmp/x' }, { harness: 'probe', tool: 'bash', command: 'git commit' });
    const bogus = existsSync(join(dir, '[object Object]'));
    check('#14 a non-string cwd does not create a `[object Object]` directory', !bogus, `ok=${ok}`);
    check('#14b the call reports failure instead of a false success', ok !== true, String(ok));
  } finally {
    process.chdir(prev);
    rmSync(dir, { recursive: true, force: true });
  }
}

// =====================================================================
// #4 — the receipt veto anchors on the NEWEST ledger partition
// =====================================================================
{
  const { newestEntry, vetoVerdict } = await import(pathToFileURL(join(HERE, 'receipt-enforcement.mjs')).href);
  const D = '\u2014';
  const ledger = [
    '## 2026-10-24', '', '#### Receipt', `**Verdict** ${D} old`,
    `constraints satisfied ${D} x`,
    `evidence fresh ${D} \`node scripts/validate.mjs\` \u2192 OK`,
    `scope held ${D} x`, `subject verified ${D} x`, `fail-first proven ${D} x`,
    `**Evidence** ${D} x`, `**Open** ${D} x`, `**Next** ${D} x`, '',
    '## 2026-10-25', '', '### newest entry, closed without a receipt heading', '',
  ].join('\n');

  check('#4a the anchor is the newest partition, not the newest receipt',
    newestEntry(ledger)?.date === '2026-10-25', String(newestEntry(ledger)?.date));

  const verdict = vetoVerdict({ ledgerText: ledger, today: new Date('2026-10-25T12:00:00Z'), root: ROOT });
  check('#4b a receiptless newest entry is NOT allowed', verdict.allow !== true, JSON.stringify(verdict));
}

// =====================================================================
// #13 (canonical) — the ledger rule must also cover the PowerShell tool
// =====================================================================
// `SHELL_TOOLS` guards the ledger-overwrite branch by NAME, so a harness that
// sends `pwsh`/`PowerShell` never reached it: `pwsh Set-Content
// .trust/progress.txt` PASSED while the same command via `bash` was blocked.
{
  const { classifyAction } = await import(pathToFileURL(join(HERE, 'action-gate.mjs')).href);
  for (const [tool, command] of [
    ['pwsh', 'Set-Content .trust/progress.txt "x"'],
    ['PowerShell', 'Out-File .trust/progress.txt'],
    ['pwsh', 'echo x > .trust/progress.txt'],
    ['bash', 'Set-Content .trust/progress.txt "x"'],
  ]) {
    const r = classifyAction({ tool, args: { command }, evidence: { testPassFresh: true } });
    check(`canonical #13 blocks ${tool}: ${command}`, r.gated === true, JSON.stringify(r));
  }
  // The documented append form stays open, and ordinary pwsh commands are not gated.
  for (const [tool, command] of [
    ['pwsh', 'echo x >> .trust/progress.txt'],
    ['pwsh', 'cat .trust/progress.txt'],
    ['pwsh', 'Get-Content .trust/progress.txt'],
  ]) {
    const r = classifyAction({ tool, args: { command }, evidence: {} });
    check(`canonical #13 allows ${tool}: ${command}`, r.gated === false, JSON.stringify(r));
  }
}

// =====================================================================
// #6 / #7 — the plugin manifests wire the events the gates need
// =====================================================================
// #6 Codex had no `PostToolUse`, so nothing ever wrote tna-gate-state.json: the
// gate was a PERMANENT WALL (every commit refused, no lawful way to open it).
// #7 Claude Code had no `PostCompact`, so after a compaction the Iron Laws and
// the MANDATORY section vanished from context — the exact failure reinject.mjs
// exists to prevent — while docs claimed both were wired.
{
  const codex = JSON.parse(readFileSync(join(ROOT, 'plugin', 'hooks', 'codex.hooks.json'), 'utf8'));
  const claude = JSON.parse(readFileSync(join(ROOT, 'plugin', 'hooks', 'hooks.json'), 'utf8'));

  check('#6a the Codex manifest wires PostToolUse (the recorder)',
    Array.isArray(codex.hooks?.PostToolUse) && codex.hooks.PostToolUse.length > 0,
    Object.keys(codex.hooks ?? {}).join(','));
  check('#6b it still wires PreToolUse (the veto)',
    Array.isArray(codex.hooks?.PreToolUse) && codex.hooks.PreToolUse.length > 0);
  check('#6c the recorder points at the same gate-hook script',
    JSON.stringify(codex.hooks?.PostToolUse ?? '').includes('gate-hook.mjs'));

  // #7 — corrected 2026-11-03. The old expectation asserted that
  // `plugin/hooks/hooks.json` HAS a `PostCompact` array: a shape assertion, and
  // it certified a no-op. Measured against both harnesses' documented event
  // contracts:
  //   - Claude Code: `PostCompact` has NO decision control. Claude DISCARDS
  //     `systemMessage` and `continue` on that event, its input is
  //     `trigger` + `compact_summary`, and the events that accept
  //     `hookSpecificOutput.additionalContext` are SessionStart, SubagentStart
  //     and PostModelSwitch — PostCompact is not among them.
  //   - Codex: `PostCompact` accepts only the common output fields
  //     (`continue`, `stopReason`, `systemMessage`, `suppressOutput`) — no
  //     `additionalContext`.
  //   So the PostCompact entry could never deliver the floor; it was a hook that
  //   ran, printed JSON, and had it dropped. The REAL re-injection path is
  //   `SessionStart`, which both harnesses fire with `source: "compact"` after a
  //   compaction — and the repo's SessionStart entry has no matcher, so it fires
  //   for every source including `compact`.
  check('#7a the Claude manifest does NOT wire PostCompact (its output cannot carry context)',
    claude.hooks?.PostCompact === undefined,
    `PostCompact=${JSON.stringify(claude.hooks?.PostCompact)?.slice(0, 160)}`);
  check('#7b SessionStart stays wired and is NOT narrowed to a source (compact must reach it)',
    Array.isArray(claude.hooks?.SessionStart) && claude.hooks.SessionStart.length > 0 &&
    !JSON.stringify(claude.hooks.SessionStart).includes('"matcher"'),
    JSON.stringify(claude.hooks?.SessionStart ?? '').slice(0, 240));
  check('#7c the Codex manifest does NOT wire PostCompact either (common fields only)',
    codex.hooks?.PostCompact === undefined,
    `PostCompact=${JSON.stringify(codex.hooks?.PostCompact)?.slice(0, 160)}`);
  check('#7d the Codex SessionStart entry carries no matcher (compact reaches it too)',
    Array.isArray(codex.hooks?.SessionStart) && codex.hooks.SessionStart.length > 0 &&
    !JSON.stringify(codex.hooks.SessionStart).includes('"matcher"'),
    JSON.stringify(codex.hooks?.SessionStart ?? '').slice(0, 240));
}

// =====================================================================
// #7e — the compact re-injection is PROVEN at the seam that delivers it
// =====================================================================
// A manifest-shape assertion cannot tell a working injection from a no-op (that
// is how the PostCompact entry survived). This drives the REAL hook as the
// harness would, with `source: "compact"`, and requires the floor to come back
// on stdout as `hookSpecificOutput.additionalContext` — the field the harness
// actually delivers. A `SessionStart` that emitted nothing = the discipline
// floor would be gone for the rest of the session, which is the failure the
// whole reinject mechanism exists to prevent.
{
  const { spawnSync } = await import('node:child_process');
  const hook = join(ROOT, 'scripts', 'gate-hook.mjs');
  const LAWS = ['No acting', 'No production code', 'No completion claims', 'No expensive'];
  for (const source of ['compact', 'startup']) {
    const r = spawnSync(process.execPath, [hook], {
      input: JSON.stringify({ hook_event_name: 'SessionStart', source }),
      encoding: 'utf8', timeout: 60000, cwd: ROOT,
    });
    let ctx = '';
    try { ctx = JSON.parse(r.stdout || '{}')?.hookSpecificOutput?.additionalContext || ''; } catch { /* reported below */ }
    check(`#7e SessionStart/${source} re-injects the floor as additionalContext`,
      // Structural, not length-calibrated: the 2000 pin measured the author machine
      // (CI floor is 1820-1866). 500 is a vacuity floor — a dropped section measures <=1348.
      LAWS.every((l) => ctx.includes(l)) && ctx.length > 500 && /MANDATORY/i.test(ctx),
      `exit=${r.status} ctxLen=${ctx.length} out=${String(r.stdout ?? '').slice(0, 160)}`);
  }
  // The PostCompact handler must not reach the floor through this hook at all:
  // with the entry unwired, a PostCompact payload is a payload nobody sends. If
  // a future harness DOES support it, this expectation is the reminder to
  // re-verify against that harness's docs first.
  const pc = spawnSync(process.execPath, [hook], {
    input: JSON.stringify({ hook_event_name: 'PostCompact', trigger: 'auto' }),
    encoding: 'utf8', timeout: 60000, cwd: ROOT,
  });
  check('#7f the hook stays silent on PostCompact (no unwired event invents a delivery path)',
    pc.status === 0 && String(pc.stdout ?? '').trim() === '',
    `exit=${pc.status} out=${String(pc.stdout ?? '').slice(0, 160)}`);
}

// =====================================================================
// #9 — the doctor finds the REAL Claude Code install (installed_plugins.json)
// =====================================================================
// The old C9 candidate was `~/.claude/plugins/<name>/.claude-plugin/plugin.json`,
// which never exists; Claude Code stores installs at
// `~/.claude/plugins/cache/<marketplace>/<plugin>/<version>/`. Because the first
// path was absent the check never ran, so a 0.1.50 install sat beside a 0.1.52
// repo and doctor said "version current" (that stamp is the PROJECT's, not the
// plugin's).
{
  const { installedPluginVerdict } = await import(pathToFileURL(join(HERE, 'doctor-checks.mjs')).href);

  const stale = installedPluginVerdict({
    repoVersion: '0.1.52',
    installed: [{ name: 'trust-no-agent', version: '0.1.50', installPath: '/h/.claude/plugins/cache/trust-no-agent/trust-no-agent/0.1.50' }],
  });
  check('#9a an older installed plugin is a WARN', stale.level === 'warn', JSON.stringify(stale));
  check('#9b the message names both versions', /0\.1\.50/.test(stale.message) && /0\.1\.52/.test(stale.message), stale.message);

  const current = installedPluginVerdict({
    repoVersion: '0.1.52',
    installed: [{ name: 'trust-no-agent', version: '0.1.52', installPath: '/h/x/0.1.52' }],
  });
  check('#9c a matching install passes', current.level === 'pass', JSON.stringify(current));

  const absent = installedPluginVerdict({ repoVersion: '0.1.52', installed: [] });
  check('#9d no install is a pass with a reason (not silence)', absent.level === 'pass' && /not installed/i.test(absent.message), JSON.stringify(absent));
}


// =====================================================================
// SIGN-OFF PARITY — one truth table across pi, omp, and dsh
// (commit-signoff ticket 05, spec §6.4/CS16)
// =====================================================================
// The canonical gate stopped opening on evidence alone in ticket 03 and the
// adapters are the same boundary on their own surfaces. Every approval below
// is written by the canonical scripts/action-approval.mjs into the fixture's
// own .trust/action-approvals.json — so a green row here is simultaneously
// the cross-surface fingerprint-parity proof: the adapter recomputes the
// exact fingerprint the canonical preparer wrote, over the same hit label,
// the same command string, and the same target.
{
  if (!TS_SUPPORT) for (const harness of ['pi', 'omp']) skip(`${harness}: this section's adapter proof`, tsWhy);
  for (const harness of (TS_SUPPORT ? ['pi', 'omp', 'dsh'] : ['dsh'])) {
    // P1: fresh evidence without approval is DENIED (the breaking change).
    {
      const dir = makeGitRepo(mkdtempSync(join(tmpdir(), `tna-parity1-${harness}-`)));
      seedEvidence(dir);
      const w = await wireVeto(harness, dir);
      const gate = await w.call('bash', { command: 'git commit -m x' });
      check(`${harness} P1 evidence-only no longer opens a covered action`, gate.kind === 'deny', JSON.stringify(gate));
      rmSync(dir, { recursive: true, force: true });
    }

    // P2: approval without fresh evidence is DENIED.
    {
      const dir = makeGitRepo(mkdtempSync(join(tmpdir(), `tna-parity2-${harness}-`)));
      const prep = seedApproval(dir);
      const w = await wireVeto(harness, dir);
      const gate = await w.call('bash', { command: 'git commit -m x' });
      check(`${harness} P2 approval-only is denied (seed ok=${prep.ok})`, gate.kind === 'deny', JSON.stringify(gate));
      rmSync(dir, { recursive: true, force: true });
    }

    // P3: approval + fresh evidence ALLOW exactly once, then consume.
    {
      const dir = makeGitRepo(mkdtempSync(join(tmpdir(), `tna-parity3-${harness}-`)));
      seedEvidence(dir);
      seedApproval(dir);
      const w = await wireVeto(harness, dir);
      const first = await w.call('bash', { command: 'git commit -m x' });
      check(`${harness} P3 approval + evidence opens once`, first.kind === 'allow', JSON.stringify(first));
      const second = await w.call('bash', { command: 'git commit -m x' });
      check(`${harness} P3b the second identical attempt is denied (consumed)`, second.kind === 'deny', JSON.stringify(second));
      rmSync(dir, { recursive: true, force: true });
    }

    // P4: an approval bound to a different command does not apply.
    {
      const dir = makeGitRepo(mkdtempSync(join(tmpdir(), `tna-parity4-${harness}-`)));
      seedEvidence(dir);
      seedApproval(dir, { command: 'git commit -m y' });
      const w = await wireVeto(harness, dir);
      const gate = await w.call('bash', { command: 'git commit -m x' });
      check(`${harness} P4 a mismatched command invalidates the approval`, gate.kind === 'deny', JSON.stringify(gate));
      rmSync(dir, { recursive: true, force: true });
    }
  }

  // P5-P8: the parity claim executed across the STATE-HASH families, not
  // just asserted for git commit (roast round 1, spec axis): each family
  // binds different state — refs, deletion targets, manifests, shared-root
  // destinations — and a drift in any one of them means canonical-prepared
  // approvals silently never validate in the adapters.
  if (!TS_SUPPORT) for (const harness of ['pi', 'omp']) skip(`${harness}: this section's adapter proof`, tsWhy);
  for (const harness of (TS_SUPPORT ? ['pi', 'omp', 'dsh'] : ['dsh'])) {
    for (const [label, hit, command] of [
      ['P5 git push (HEAD+refs binding)', 'git push', 'git push origin master'],
      ['P6 rm -rf (destination binding)', 'rm -rf', 'rm -rf dist'],
      ['P7 npm publish (manifest binding)', 'npm publish', 'npm publish'],
      ['P8 shared-root write (destination binding)', 'shared-root write', 'cp x ~/.agents/skills/y'],
    ]) {
      const dir = makeGitRepo(mkdtempSync(join(tmpdir(), `tna-parityx-${harness}-`)));
      seedEvidence(dir);
      const prep = prepareApproval({ hit, command, target: dir });
      if (prep.ok) recordApproval(prep.fingerprint, { root: dir });
      const w = await wireVeto(harness, dir);
      const first = await w.call('bash', { command });
      check(`${harness} ${label}: canonical-prepared approval opens once (seed ok=${prep.ok})`,
        first.kind === 'allow', JSON.stringify(first));
      const second = await w.call('bash', { command });
      check(`${harness} ${label}b: and is consumed`, second.kind === 'deny', JSON.stringify(second));
      rmSync(dir, { recursive: true, force: true });
    }
  }

  // ---- Prompt-seam capture parity (spec §6.2) ----
  // pi/omp capture at before_agent_start (event.prompt); dsh captures at
  // agent/pre-step reading the newest user message. In all three the ENTIRE
  // trimmed prompt must be exactly the token — prose never approves.
  if (!TS_SUPPORT) for (const harness of ['pi', 'omp']) skip(`${harness}: this section's adapter proof`, tsWhy);
  for (const harness of (TS_SUPPORT ? ['pi', 'omp', 'dsh'] : ['dsh'])) {
    const fireCapture = async (w, text) => {
      if (harness === 'dsh') {
        return w.fireEvent('agent/pre-step', {
          agent: { session: { id: 'fixture' } },
          messages: [{ role: 'user', content: [{ type: 'text', text }] }],
          step: 1,
        });
      }
      return w.fireEvent('before_agent_start', { prompt: text, systemPrompt: '' });
    };

    // Z1: the exact token at the capture seam records the pending approval
    // with approvedVia "prompt".
    {
      const dir = makeGitRepo(mkdtempSync(join(tmpdir(), `tna-capture1-${harness}-`)));
      const prep = prepareApproval({ hit: 'git commit', command: 'git commit -m x', target: dir });
      const w = await wireVeto(harness, dir);
      await fireCapture(w, `TNA-APPROVE ${prep.fingerprint}`);
      const entry = readApprovals(dir).requests[prep.fingerprint];
      check(`${harness} Z1 exact token at the capture seam records the approval`,
        entry?.status === 'approved' && entry?.approvedVia === 'prompt', JSON.stringify(entry ?? null));
      rmSync(dir, { recursive: true, force: true });
    }

    // Z2: prose around the token NEVER approves.
    {
      const dir = makeGitRepo(mkdtempSync(join(tmpdir(), `tna-capture2-${harness}-`)));
      const prep = prepareApproval({ hit: 'git commit', command: 'git commit -m x', target: dir });
      const w = await wireVeto(harness, dir);
      await fireCapture(w, `yes, TNA-APPROVE ${prep.fingerprint} please`);
      const entry = readApprovals(dir).requests[prep.fingerprint];
      check(`${harness} Z2 prose around the token does not approve`, entry?.status === 'pending', JSON.stringify(entry ?? null));
      rmSync(dir, { recursive: true, force: true });
    }

    // Z3: an unknown fingerprint neither crashes nor records.
    {
      const dir = makeGitRepo(mkdtempSync(join(tmpdir(), `tna-capture3-${harness}-`)));
      const w = await wireVeto(harness, dir);
      let threw = false;
      try {
        await fireCapture(w, 'TNA-APPROVE 000000000000000000000000');
      } catch { threw = true; }
      check(`${harness} Z3 an unknown fingerprint does not crash capture`, threw === false);
      check(`${harness} Z3b nothing was recorded`, Object.keys(readApprovals(dir).requests).length === 0);
      rmSync(dir, { recursive: true, force: true });
    }

    // Z4: end-to-end — prepare, capture at the seam, act once with evidence.
    {
      const dir = makeGitRepo(mkdtempSync(join(tmpdir(), `tna-capture4-${harness}-`)));
      seedEvidence(dir);
      const prep = prepareApproval({ hit: 'git commit', command: 'git commit -m x', target: dir });
      const w = await wireVeto(harness, dir);
      await fireCapture(w, `TNA-APPROVE ${prep.fingerprint}`);
      const first = await w.call('bash', { command: 'git commit -m x' });
      check(`${harness} Z4 a prompt-captured approval opens the action once`, first.kind === 'allow', JSON.stringify(first));
      const second = await w.call('bash', { command: 'git commit -m x' });
      check(`${harness} Z4b and is consumed`, second.kind === 'deny', JSON.stringify(second));
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

if (failures > 0) {
  console.log(`\n${failures} FAILURE(S)`);
  process.exitCode = 1;
} else if (inconclusive > 0) {
  // INCONCLUSIVE is not a pass (v1.1.3 T05): the banner never reads ALL PASS
  // and the exit code is a distinct 2 — "proven" and "could not be proven on
  // this runtime" are distinguishable at a glance.
  console.log(`\nINCONCLUSIVE — ${inconclusive} check(s) could not run on this runtime; proof incomplete (requires ${TS_REQUIREMENT} for TypeScript adapters)`);
  process.exitCode = 2;
} else {
  console.log('\nALL PASS');
  process.exitCode = 0;
}
