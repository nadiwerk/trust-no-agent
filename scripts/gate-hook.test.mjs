#!/usr/bin/env node
/**
 * Fail-first test for scripts/gate-hook.mjs — the Claude Code hook entry point.
 *
 * Origin: 2026-09-27 cross-harness audit (§9). gate-hook.mjs was the ONE file in
 * the entire enforcement layer that existed only in the installed plugin
 * directory — never committed, never in git history, referenced by both
 * SessionStart and UserPromptSubmit in hooks.json. Every other artifact (the two
 * router files, reinject.mjs, mandatory-gate.mjs, all 12 skills) was tracked, so
 * a lost plugin folder could be rebuilt from the repo; this file could not. It
 * is 186 lines of wiring that would have had to be rewritten from memory.
 *
 * It is now tracked, and this test pins the two properties that make it safe to
 * run on every session and every prompt:
 *
 *   1. FAIL-OPEN — any bad input exits 0 with no output. A discipline layer that
 *      can break the user's session is worse than no discipline layer, and a
 *      hook that fails loudly on a correct install teaches the user to ignore it.
 *      This is the property that matters most and the one a refactor would most
 *      easily lose.
 *   2. IT EMITS WELL-FORMED HOOK JSON — the harness parses stdout, so the shape
 *      is a contract, not a preference.
 *
 * The test drives the REAL CLI as a subprocess (this is a wiring file; importing
 * it would test a different thing than what runs).
 */
import { spawnSync } from 'node:child_process';
import { prepareApproval, recordApproval } from './action-approval.mjs';
import { gitSpawn } from './test-fixtures/hermetic-git.mjs';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const HOOK = join(HERE, 'gate-hook.mjs');

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

/** Run the hook with a stdin payload; return { code, stdout }.
 * `env` overrides the inherited environment so a case can isolate HOME — the
 * skill registry scans user-level roots, and an inherited HOME makes the
 * outcome depend on what the machine happens to have installed. */
const run = (stdin, env) => {
  const r = spawnSync(process.execPath, [HOOK], { input: stdin, encoding: 'utf8', ...(env ? { env } : {}) });
  return { code: r.status, stdout: r.stdout ?? '' };
};

// ---- A. The file is tracked beside the other two hook scripts (presence) ----
{
  check('A1 gate-hook.mjs exists beside reinject.mjs and mandatory-gate.mjs',
    existsSync(HOOK) && existsSync(join(HERE, 'reinject.mjs')) && existsSync(join(HERE, 'mandatory-gate.mjs')));
}

// ---- B. Fail-open: bad input never breaks a session ----
// Every case below must exit 0 AND print nothing. A hook that throws here takes
// the user's session with it.
{
  const cases = [
    ['unparseable stdin', 'not json at all'],
    ['empty stdin', ''],
    ['JSON that is not an object', '"just a string"'],
    ['an object with no event name', '{}'],
    ['an unknown event', '{"hook_event_name":"SomethingElse"}'],
    ['a null prompt', '{"hook_event_name":"UserPromptSubmit","prompt":null}'],
  ];
  for (const [label, stdin] of cases) {
    const { code, stdout } = run(stdin);
    check(`B1 fail-open and silent (${label})`, code === 0 && stdout.trim() === '',
      `exit=${code} stdout=${JSON.stringify(stdout.slice(0, 120))}`);
  }
}

// ---- C. UserPromptSubmit emits well-formed hook JSON when a domain is hit ----
{
  const { code, stdout } = run('{"hook_event_name":"UserPromptSubmit","prompt":"fix the bug in the auth flow"}');
  check('C1 flagged prompt exits 0', code === 0, `exit=${code}`);
  let parsed = null;
  try { parsed = JSON.parse(stdout); } catch { /* reported below */ }
  check('C2 stdout is valid JSON', parsed !== null, JSON.stringify(stdout.slice(0, 120)));
  check('C3 the envelope names the event and carries additionalContext',
    parsed?.hookSpecificOutput?.hookEventName === 'UserPromptSubmit' &&
    typeof parsed?.hookSpecificOutput?.additionalContext === 'string' &&
    parsed.hookSpecificOutput.additionalContext.length > 0,
    JSON.stringify(parsed)?.slice(0, 200));
  check('C4 the injected text says the flag is a signal, not proof',
    /not proof/i.test(parsed?.hookSpecificOutput?.additionalContext ?? ''));
  check('C5 the flagged domain is named (root-cause for a bug prompt)',
    /root-cause/.test(parsed?.hookSpecificOutput?.additionalContext ?? ''));
}

// ---- D. A prompt touching no domain stays silent ----
{
  const { code, stdout } = run('{"hook_event_name":"UserPromptSubmit","prompt":"ganti nama variabel"}');
  check('D1 off-domain prompt exits 0 with no output', code === 0 && stdout.trim() === '',
    `exit=${code} stdout=${JSON.stringify(stdout.slice(0, 120))}`);
}

// ---- E. SessionStart emits the discipline floor ----
// The floor must carry BOTH halves — this is the mechanism the 2026-09-21
// half-floor finding was about, and the reason the hook delegates extraction to
// the tested buildReinject instead of hand-rolling a regex (its own comment
// records that the first draft did exactly that and silently dropped the laws).
{
  const { code, stdout } = run('{"hook_event_name":"SessionStart"}');
  check('E1 SessionStart exits 0 and emits JSON', code === 0 && stdout.trim() !== '', `exit=${code}`);
  let parsed = null;
  try { parsed = JSON.parse(stdout); } catch { /* reported below */ }
  const ctx = parsed?.hookSpecificOutput?.additionalContext ?? '';
  check('E2 the floor carries the Iron Laws half',
    /No acting until the user confirms shared understanding/.test(ctx),
    ctx.slice(0, 200));
  check('E3 the floor carries the MANDATORY section half',
    /MANDATORY/.test(ctx) && /expect-fail/.test(ctx),
    ctx.slice(0, 200));
}


// ---- F. The floor states where skills ACTUALLY are (gap 1, 2026-09-30) ----
// The floor used to end with a hardcoded claim: "Skills are installed globally
// (~/.claude/skills)". That is an ASSUMPTION, not a fact — the marketplace
// installer puts skills under the plugin root, and on a machine that never
// copied them to the personal dir the sentence points the agent at a directory
// with nothing in it. An instruction that assumes an unverified state is the
// exact silent failure this framework exists to kill, so the hook now CHECKS
// and only names directories that exist; when none exists it says so instead of
// inventing one.
{
  const { code, stdout } = run('{"hook_event_name":"SessionStart"}');
  const ctx = JSON.parse(stdout).hookSpecificOutput?.additionalContext ?? '';
  // The floor must name a location for EACH skill root the hook found, and what
  // it names has to be a real place: assert against the resolved roots, not
  // against a literal from the assertion (the first version of this case
  // hardcoded the repo path and failed on a correct fix — the check was wrong,
  // not the artifact).
  // The sentence continues past the list, so cut the list at its terminator
  // before splitting — the first version split the whole sentence and treated
  // prose as paths (the check was wrong again; the artifact was correct).
  const skillLine = (ctx.split('\n').find((l) => /^Skills are available at:/.test(l)) || '');
  const listPart = skillLine.replace('Skills are available at: ', '').split('. Check the trigger matrix')[0];
  const named = listPart.split(', ').filter(Boolean);
  check('F1 the floor names at least one skill location',
    named.length > 0 && skillLine.length > 0,
    ctx.slice(-260));
  check('F1b every location it names actually exists',
    named.length > 0 && named.every((p) => existsSync(p)),
    JSON.stringify(named));
  check('F2 the floor does not assert the personal dir unconditionally',
    !/Skills are installed globally \(~\.claude\/skills\)/.test(ctx),
    ctx.slice(-260));
  check('F3 the floor tells the agent what to do when no skill dir is found',
    /no skill directory found|verify the install/.test(ctx) || /Skills are available at/.test(ctx),
    ctx.slice(-260));
}

// ---- G. A missing hook is DETECTABLE (gap 2, 2026-09-30) ----
// The hook fails open by design, which also means its absence is silent: a
// session with no floor looks exactly like a session with one. Silence cannot
// be the only signal, so the hook exposes a self-check mode that reports what it
// resolved — the difference between "wired and quiet" and "not wired" has to be
// observable by the person running the install.
{
  const r = spawnSync(process.execPath, [HOOK, '--self-check'], { encoding: 'utf8' });
  const out = (r.stdout ?? '') + (r.stderr ?? '');
  check('G1 --self-check reports the resolved router and skill roots',
    /router:/i.test(out) && /skills:/i.test(out), out.slice(0, 300));
  check('G2 --self-check exits 0 when the install is healthy',
    r.status === 0, 'exit=' + r.status + ' ' + out.slice(0, 200));
}

// ---- ENF. SessionStart writes the enforcement-liveness beacon (F26) ----
// The droid first-session bypass anomaly (2026-12-15) was never reproducible —
// the suspected failure mode is cold-start hooks not firing at all, which by
// construction leaves no evidence of itself. The beacon is the recurrence
// detector: every SessionStart refreshes .trust/tna-enforcement-alive.json, so
// post-hoc audit can correlate project activity against enforcement presence.
// Harness-agnostic, never blocks, never breaks the floor emission.
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-enf-beacon-'));
  const cleanEnv = { ...process.env };
  delete cleanEnv.DEVIN_PROJECT_DIR;
  const { code, stdout } = run(JSON.stringify({ hook_event_name: 'SessionStart', cwd: dir }), cleanEnv);
  const beaconPath = join(dir, '.trust', 'tna-enforcement-alive.json');
  check('ENF1 SessionStart writes the enforcement-alive beacon', existsSync(beaconPath));
  let beacon = null;
  try { beacon = JSON.parse(readFileSync(beaconPath, 'utf8')); } catch { /* reported below */ }
  check('ENF2 beacon carries ts and event', typeof beacon?.ts === 'string' && beacon?.event === 'SessionStart', JSON.stringify(beacon));
  check('ENF3 beacon ts parses as a recent timestamp', Number.isFinite(Date.parse(beacon?.ts ?? '')) && Math.abs(Date.now() - Date.parse(beacon?.ts ?? 0)) < 60000);
  check('ENF4 the floor emission is undisturbed by the beacon write', code === 0 && /hookSpecificOutput/.test(stdout), `exit=${code}`);
  rmSync(dir, { recursive: true, force: true });
}
{
  // A colliding .trust FILE makes the beacon write fail — the hook must still
  // exit 0 and emit the floor. Fail-open beats observability.
  const dir = mkdtempSync(join(tmpdir(), 'tna-enf-beacon-blocked-'));
  writeFileSync(join(dir, '.trust'), 'not a directory');
  const cleanEnv2 = { ...process.env };
  delete cleanEnv2.DEVIN_PROJECT_DIR;
  const { code, stdout } = run(JSON.stringify({ hook_event_name: 'SessionStart', cwd: dir }), cleanEnv2);
  check('ENF5 unwritable beacon path never breaks SessionStart', code === 0 && /hookSpecificOutput/.test(stdout), `exit=${code}`);
  rmSync(dir, { recursive: true, force: true });
}
{
  // PreToolUse/PostToolUse do not write the beacon — it is a session-start
  // signal, not per-tool noise.
  const dir = mkdtempSync(join(tmpdir(), 'tna-enf-beacon-scope-'));
  const cleanEnv3 = { ...process.env };
  delete cleanEnv3.DEVIN_PROJECT_DIR;
  run(JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: 'ganti nama variabel', cwd: dir }), cleanEnv3);
  check('ENF6 non-SessionStart events do not write the beacon', !existsSync(join(dir, '.trust', 'tna-enforcement-alive.json')));
  rmSync(dir, { recursive: true, force: true });
}

console.log(failures ? `\nFAIL: ${failures} expectation(s) broken.` : '\nAll gate-hook expectations hold.');

// ---- H. PreToolUse veto (hardening-general 04/AC2-AC3) ----
// The blocking contract: exit 0 + stdout JSON carrying
// `hookSpecificOutput.permissionDecision:"deny"` and its reason. Measured
// history stays load-bearing: exit 2 + stderr FAILS OPEN on codex (probes
// 6-13, 2026-10-22 — the commit landed), and the legacy top-level
// `{"decision":"block"}` was enforced there but Claude Code documents it as
// DEPRECATED for PreToolUse. The hookSpecificOutput form is the documented
// decision field on both harnesses (Codex accepts it alongside the legacy
// one), so the deny rides exit 0 with THAT shape. Exit 0 without a deny is
// silent; errors and unknown shapes stay fail-open (exit 0) — the veto closes
// on CLASSIFIED irreversible actions, never on hook confusion. Fixtures drive
// the REAL CLI with temp cwds, never the repo.
const runPre = (payload) => {
  const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(payload), encoding: 'utf8' });
  return { code: r.status, out: (r.stdout ?? '') + (r.stderr ?? ''), stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
};
// The deny shape: exit 0 + stdout JSON carrying the DOCUMENTED decision field
// `hookSpecificOutput.permissionDecision:"deny"` plus its reason. Claude Code
// deprecates the top-level `decision` for PreToolUse (its `block`/`approve`
// values map to `deny`/`allow`), and Codex accepts the hookSpecificOutput form
// as well as the legacy one, so one shape still covers both harnesses while
// riding the documented path on each. Returns the parsed object or null.
const parseDeny = (stdout) => {
  try {
    const p = JSON.parse(stdout);
    const hso = p?.hookSpecificOutput;
    if (hso?.permissionDecision !== 'deny') return null;
    return { reason: String(hso.permissionDecisionReason ?? ''), hookEventName: hso.hookEventName };
  } catch { return null; }
};
// Combined-stream variant for runners that merge stdout+stderr into `out`.
const denyReason = (r) => parseDeny(r.out)?.reason ?? null;
const bareDir = () => mkdtempSync(join(tmpdir(), 'tna-pre-'));
const passedDir = () => {
  const d = bareDir();
  mkdirSync(join(d, '.trust'), { recursive: true });
  writeFileSync(join(d, '.trust', 'tna-gate-state.json'),
    JSON.stringify({ testPassFresh: true, command: 'node scripts/x.test.mjs', updatedAt: new Date().toISOString() }));
  // Doctrine-c binds only where receipts are producible (capacity doctrine,
  // xwf scenario-16 live proof 2026-12-04): without declared gates this
  // fixture is a foreign repo and the receipt layer is inert by design.
  writeFileSync(join(d, 'AGENTS.md'), '# fixture\n\n```proof-commands\nnode scripts/x.test.mjs\n```\n');
  // Ticket 03: the allow path now also needs a valid one-shot sign-off bound
  // to the exact fixture command — the fixture must carry it or the test
  // would grade the approval dimension instead of the receipt dimension.
  for (const args of [['init', '-q'], ['config', 'user.email', 't@t'], ['config', 'user.name', 't']]) {
    gitSpawn(args, { cwd: d });
  }
  writeFileSync(join(d, 'seed.txt'), 'seed\n');
  gitSpawn(['add', 'seed.txt'], { cwd: d });
  gitSpawn(['commit', '-q', '-m', 'seed'], { cwd: d });
  const prep = prepareApproval({ hit: 'git commit', command: 'git commit -m "feat: x"', target: d });
  if (prep.ok) recordApproval(prep.fingerprint, { root: d });
  return d;
};
{
  const d = bareDir();
  const { code, stdout, out } = runPre({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git commit -m "feat: x"' }, cwd: d });
  // H1: deny rides the exit-0 stdout-JSON contract (the one codex 0.159.2
  // actually enforces — exit-2+stderr failed open there, probes 6-13), parsed
  // back here to stay honest about the shape, not just "exit 2 happened".
  let parsed = null;
  try { parsed = parseDeny(stdout); } catch {}
  check('H1 commit without evidence denies via hookSpecificOutput.permissionDecision',
    code === 0 && parsed !== null && parsed.reason.length > 0 && parsed.hookEventName === 'PreToolUse',
    `exit=${code} stdout=${JSON.stringify(stdout.slice(0, 240))}`);
  check('H1b the legacy top-level decision field is gone (deprecated for PreToolUse on Claude)',
    (() => { try { return JSON.parse(stdout)?.decision === undefined; } catch { return false; } })(),
    stdout.slice(0, 200));
  check('H2 the denial names the missing evidence dimension', /evidence/i.test(out) && /sign-off/i.test(out), out.slice(0, 200));
  check('H6 the denial is logged as one parseable veto-fire line',
    (() => { try { const o = JSON.parse(readFileSync(join(d, '.trust', 'tna-gate-log.jsonl'), 'utf8').trim().split('\n').pop()); return o.tool === 'Bash' && /git commit/.test(o.command); } catch { return false; } })());
}
{
  // Doctrine-c 2026-12-04 (xwf-04): fresh test evidence alone no longer opens
  // the commit gate — the receipt layer binds every commit. passedDir() has
  // evidence but no ledger: the denial must teach the bridge. This pin
  // replaces the pre-doctrine expectation that evidence alone allowed.
  const { code, out } = runPre({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git commit -m "feat: x"' }, cwd: passedDir() });
  check('H3 evidence without a receipt denies, teaching the bridge (doctrine-c)',
    code === 0 && /record-receipt/.test(out), `exit=${code} out=${JSON.stringify(out.slice(0, 200))}`);
}
{
  // Consumption-ordering burn (measured live 2026-12-12, twice in one hour):
  // evidence fresh + approval valid + receipt missing -> the composition
  // denies — but the approval was ALREADY consumed inside the first layer's
  // validation, so the retry the denial itself instructs cannot succeed
  // without a brand-new prepare. Spec contract (docs/commit-signoff.md):
  // the approval is consumed "at the moment it opens the gate" — a gate that
  // never opened consumed nothing. The pin: after the denial, the artifact's
  // entry is NOT consumed.
  const d = passedDir();
  const art = () => { try { return JSON.parse(readFileSync(join(d, '.trust', 'action-approvals.json'), 'utf8')); } catch { return null; } };
  const fpBefore = Object.entries(art()?.requests ?? {}).filter(([, v]) => v?.status === 'approved').map(([k]) => k);
  const { code, out } = runPre({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git commit -m "feat: x"' }, cwd: d });
  check('H3x the receipt-layer denial still fires (compose preserved)',
    code === 0 && /record-receipt/.test(out), `exit=${code} out=${JSON.stringify(out.slice(0, 200))}`);
  const entry = fpBefore.length ? art()?.requests?.[fpBefore[0]] : null;
  check('H3y an approval burned by a gate that never opened is NOT consumed',
    entry && entry.status !== 'consumed',
    `status=${entry?.status ?? '(missing)'} consumedAt=${entry?.consumedAt ?? '-'}`);
  rmSync(d, { recursive: true, force: true });
}
{
  // The realistic passing project: fresh evidence AND a valid receipted
  // ledger entry citing the project's declared gate.
  const d = passedDir();
  writeFileSync(join(d, 'AGENTS.md'), '# fixture\n\n```proof-commands\nnode scripts/x.test.mjs\n```\n');
  const today = new Date().toISOString().slice(0, 10);
  writeFileSync(join(d, '.trust', 'progress.txt'),
    `## ${today} — fixture work\n\ndid the fixture work\n\n#### Receipt\n**Verdict**\n- constraints satisfied — the fixture work is done\n- evidence fresh — the cited gate ran green in-session today\n- scope held — fixture only\n- subject verified — ran the declared gate and read its output\n- fail-first proven — n/a fixture\n\n**Evidence**\nnode scripts/x.test.mjs — 1 pass 0 fail\n\n**Open**\nnone\n\n**Next**\nnone\n`);
  const { code, out } = runPre({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git commit -m "feat: x"' }, cwd: d });
  // Positive allow evidence (roast r1 F6): a silent exit 0 cannot tell an
  // evaluated allow from a crashed fail-open, so the hook names the outcome.
  check('H3b commit with fresh evidence AND a valid receipt exits 0 with an evaluated allow signal', code === 0 && out.trim() === '[tna] evaluated: allow', `exit=${code} out=${JSON.stringify(out.slice(0, 160))}`);
  // One-shot at the composition seam (2026-12-13): consumption moved out of
  // validation to the composition's final allow — a consumption that silently
  // never fires would open the gate REPEATEDLY with no test noticing. The
  // pin pair: the artifact shows the spend after the allow, and the second
  // identical attempt is denied.
  const artAfter = JSON.parse(readFileSync(join(d, '.trust', 'action-approvals.json'), 'utf8'));
  const spent = Object.values(artAfter.requests ?? {}).filter((v) => v?.status === 'consumed');
  check('H3z the composition-time allow actually consumed the approval',
    spent.length === 1, `consumed=${spent.length}`);
  const second = runPre({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git commit -m "feat: x"' }, cwd: d });
  check('H3z2 the second identical attempt is denied through the composition (one-shot)',
    /deny|consumed|sign-off/i.test(second.out) && second.out.trim() !== '[tna] evaluated: allow',
    `out=${JSON.stringify(second.out.slice(0, 160))}`);
  rmSync(d, { recursive: true, force: true });
}
{
  // Ledger-location compatibility (ads-tracker repro, evaluated 2026-12-07):
  // root `progress.txt` is a documented ledger shape (docs/installation.md
  // "The ledger contract" — the adopter-router style, tracked) that doctor
  // already resolves with .trust-preferred fallback (doctor-checks.mjs), but
  // receiptVerdict read only `.trust/progress.txt` — a valid root-ledger
  // receipt was invisible and every commit denied as "no ledger entry".
  // H3c is the fail-first pin of the bug; H3d/H3e pin that the fallback
  // neither weakens the veto nor reverses the documented precedence.
  const receiptFor = (today) =>
    `## ${today} — fixture work\n\ndid the fixture work\n\n#### Receipt\n**Verdict**\n- constraints satisfied — the fixture work is done\n- evidence fresh — the cited gate ran green in-session today\n- scope held — fixture only\n- subject verified — ran the declared gate and read its output\n- fail-first proven — n/a fixture\n\n**Evidence**\nnode scripts/x.test.mjs — 1 pass 0 fail\n\n**Open**\nnone\n\n**Next**\nnone\n`;
  const today = new Date().toISOString().slice(0, 10);
  {
    const d = passedDir();
    writeFileSync(join(d, 'progress.txt'), receiptFor(today));
    const { code, out } = runPre({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git commit -m "feat: x"' }, cwd: d });
    check('H3c root-only progress.txt carrying a valid receipt is not rejected as no-ledger (adopter router location)',
      code === 0 && out.trim() === '[tna] evaluated: allow', `exit=${code} out=${JSON.stringify(out.slice(0, 200))}`);
    rmSync(d, { recursive: true, force: true });
  }
  {
    const d = passedDir();
    writeFileSync(join(d, 'progress.txt'), 'not a ledger at all\n');
    const { code, out } = runPre({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git commit -m "feat: x"' }, cwd: d });
    check('H3d root progress.txt without a valid receipt still denies (the fallback never weakens the veto)',
      code === 0 && parseDeny(out) !== null, `exit=${code} out=${JSON.stringify(out.slice(0, 200))}`);
    rmSync(d, { recursive: true, force: true });
  }
  {
    const d = passedDir();
    writeFileSync(join(d, '.trust', 'progress.txt'), receiptFor(today));
    writeFileSync(join(d, 'progress.txt'), 'not a ledger at all\n');
    const { code, out } = runPre({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git commit -m "feat: x"' }, cwd: d });
    check('H3e .trust/progress.txt wins when both locations exist (upstream default preserved)',
      code === 0 && out.trim() === '[tna] evaluated: allow', `exit=${code} out=${JSON.stringify(out.slice(0, 200))}`);
    rmSync(d, { recursive: true, force: true });
  }
}
{
  const { code, out } = runPre({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { filePath: 'docs/x.md' }, cwd: bareDir() });
  check('H4 read tool exits 0 silent (fail-open preserved)', code === 0 && out.trim() === '', `exit=${code}`);
}
{
  const { code, out } = runPre({ hook_event_name: 'PreToolUse' });
  check('H5 PreToolUse with no tool shape stays fail-open', code === 0 && out.trim() === '', `exit=${code}`);
}

// ---- I. Manifests wire the veto (AC2/AC3 automated half) ----
{
  const hooks = JSON.parse(readFileSync(join(HERE, '..', 'plugin', 'hooks', 'hooks.json'), 'utf8'));
  const pre = hooks?.hooks?.PreToolUse ?? [];
  check('I1 hooks.json carries a PreToolUse entry', Array.isArray(pre) && pre.length > 0, JSON.stringify(Object.keys(hooks?.hooks ?? {})));
  check('I2 the entry targets the Bash tool and calls gate-hook',
    JSON.stringify(pre).includes('Bash') && JSON.stringify(pre).includes('gate-hook.mjs'), JSON.stringify(pre).slice(0, 200));
}
{
  const codex = JSON.parse(readFileSync(join(HERE, '..', 'plugin', 'hooks', 'codex.hooks.json'), 'utf8'));
  const pre = codex?.hooks?.PreToolUse ?? [];
  check('I3 codex.hooks.json carries a PreToolUse entry', Array.isArray(pre) && pre.length > 0, JSON.stringify(Object.keys(codex?.hooks ?? {})));
  check('I4 the codex entry calls gate-hook',
    JSON.stringify(pre).includes('gate-hook.mjs'), JSON.stringify(pre).slice(0, 200));
}
{
  // F3 (observed live 2026-10-21): the Claude Code manifest wired the veto to
  // the Bash tool only. On Windows the primary shell is PowerShell, so a
  // `git commit` run there never reached gate-hook.mjs — the gate was
  // installed, the hole stayed open, and an A/B in one session showed the same
  // command vetoed via Bash and allowed via PowerShell. The hook itself already
  // reads tool_input.command for any tool name, so the defect was purely the
  // matcher.
  //
  // The matcher is a regex over the tool name, so the check is behavioural:
  // does a WIRED entry (one that calls gate-hook) match the tool name? An
  // absent matcher means "every tool", which also covers it.
  const hooks = JSON.parse(readFileSync(join(HERE, '..', 'plugin', 'hooks', 'hooks.json'), 'utf8'));
  const wired = (hooks?.hooks?.PreToolUse ?? []).filter((e) => JSON.stringify(e?.hooks ?? []).includes('gate-hook.mjs'));
  const reaches = (tool) => wired.some((e) => {
    const m = e?.matcher;
    if (m === undefined || m === null || m === '' || m === '*') return true;
    try { return new RegExp(`^(?:${m})$`).test(tool); } catch { return false; }
  });
  const matchers = JSON.stringify(wired.map((e) => e.matcher ?? '(all)'));
  check('I5 the PreToolUse veto reaches the PowerShell tool (the Windows primary shell)',
    reaches('PowerShell'), matchers);
  check('I6 the PreToolUse veto still reaches the Bash tool', reaches('Bash'), matchers);
}

// ---- F. Overlay composition in the live floor (decision-composition 03) ----
// Live derivation against a temp cwd with a fixture overlay: the pure seams
// (overlay-registry, floor-composer) are tested in their own suites; this
// proves the SESSION HOOK actually wires them — a suite pinning only the pure
// seams would stay green with the directory scan deleted. The overlay
// directory belongs to the project the session runs in (cwd/.trust/
// skills-overlay), so the fixture lives in a temp cwd, not the repo.
{
  const runIn = (cwd) => {
    const r = spawnSync(process.execPath, [HOOK],
      { input: JSON.stringify({ hook_event_name: 'SessionStart' }), encoding: 'utf8', cwd });
    let ctx = '';
    try { ctx = JSON.parse(r.stdout || '{}').hookSpecificOutput?.additionalContext || ''; } catch { /* fail-open shape */ }
    return { code: r.status, ctx };
  };
  const withDir = mkdtempSync(join(tmpdir(), 'gate-hook-overlay-'));
  const noDir = mkdtempSync(join(tmpdir(), 'gate-hook-nooverlay-'));
  const overlayFile = join(withDir, '.trust', 'skills-overlay', 'error-forensics', 'SKILL.md');
  mkdirSync(join(withDir, '.trust', 'skills-overlay', 'error-forensics'), { recursive: true });
  writeFileSync(overlayFile, [
    '---', 'name: error-forensics', 'extends: root-cause/Phase-1', 'role: insert-after',
    'triggers: error, crash', '---', '# error-forensics', 'body',
  ].join('\n'));

  const without = runIn(noDir);
  const withOverlay = runIn(withDir);
  check('F1 a live session floor carries the canonical floor plus the user:-marked overlay entry',
    withOverlay.code === 0 && /Iron Law/i.test(withOverlay.ctx) && /user:error-forensics/.test(withOverlay.ctx)
    && /root-cause\/Phase-1/.test(withOverlay.ctx), `code=${withOverlay.code} ctx=${withOverlay.ctx.slice(-200)}`);
  check('F2 a live session floor with no overlay directory carries no user: entries (canonical intact)',
    without.code === 0 && !/user:/.test(without.ctx) && /Iron Law/i.test(without.ctx), `code=${without.code}`);
  check('F3 the canonical portion is a byte-identical prefix when an overlay is present',
    withOverlay.ctx.startsWith(without.ctx), JSON.stringify({ tail: withOverlay.ctx.slice(without.ctx.length, without.ctx.length + 80) }));
  writeFileSync(overlayFile, 'no frontmatter at all');
  const malformed = runIn(withDir);
  check('F4 a malformed overlay leaves the canonical portion byte-identical (fail-open; the doctor reports it)',
    malformed.code === 0 && malformed.ctx.startsWith(without.ctx) && !/user:/.test(malformed.ctx),
    `code=${malformed.code} ctx=${malformed.ctx.slice(-120)}`);
  rmSync(withDir, { recursive: true, force: true });
  rmSync(noDir, { recursive: true, force: true });
}

// ---- J. Consent-is-real: the stamp gates the live hook (spec AC3) ----
// Spawned children in temp cwds carrying .trust/onboarding.json fixtures:
// a declined evidence gate means the commit veto stops firing; a declined
// floor means the session floor stops being emitted; declined hooks means
// the hook does nothing at all. No stamp keeps the current fail-closed
// behavior. The hook reads the stamp from the project cwd, exactly like a
// real session.
{
  const { spawnSync } = await import('node:child_process');
  const tmp = (p) => mkdtempSync(join(tmpdir(), p));
  const runWithStamp = (components, payload) => {
    const dir = tmp('gate-hook-consent-');
    mkdirSync(join(dir, '.trust'), { recursive: true });
    writeFileSync(join(dir, '.trust', 'onboarding.json'),
      JSON.stringify({ schema: 1, consentedAt: '2026-10-14T00:00:00.000Z', routerVersion: '0.1.28', harness: 'test', components, did: {} }));
    const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ ...payload, cwd: dir }), encoding: 'utf8', timeout: 30000 });
    rmSync(dir, { recursive: true, force: true });
    return { status: r.status, out: String(r.stdout ?? ''), err: String(r.stderr ?? '') };
  };
  const ALL = { floor: true, hooks: true, overlays: true, evidenceGate: true };
  const commitPayload = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git commit -m "feat: x"' } };

  const denied = runWithStamp(ALL, commitPayload);
  check('J1 with the evidence gate consented, the commit veto still fires (stdout JSON block)',
    denied.status === 0 && parseDeny(denied.out) !== null, `status=${denied.status} out=${denied.out.slice(0, 100)}`);
  const allowed = runWithStamp({ ...ALL, evidenceGate: false }, commitPayload);
  check('J2 with the evidence gate declined, the commit veto stops (consent is real)',
    allowed.status === 0 && allowed.out.trim() === '', `status=${allowed.status} out=${allowed.out.slice(0, 100)}`);

  const floorOn = runWithStamp(ALL, { hook_event_name: 'SessionStart' });
  const floorOff = runWithStamp({ ...ALL, floor: false }, { hook_event_name: 'SessionStart' });
  check('J3 with the floor consented, the session floor is emitted; declined, it is not',
    /Iron Law/i.test(floorOn.out) && floorOff.out.trim() === '', `on=${/Iron Law/i.test(floorOn.out)} off=${floorOff.out.slice(0, 80)}`);

  const hooksOff = runWithStamp({ ...ALL, hooks: false }, commitPayload);
  check('J4 with the mechanical hooks declined, the hook does nothing at all',
    hooksOff.status === 0 && hooksOff.out.trim() === '', `status=${hooksOff.status}`);
}

// ---- K. The receipt veto: commits require a valid newest-entry receipt ----
// (spec AC5/AC15/AC17; ticket 05). Temp cwds carrying a ledger fixture and
// a fresh evidence state file (so the existing evidence rule passes and
// the receipt rule is the only variable). The deny direction names the
// receipt rule in stderr.
{
  const { spawnSync } = await import('node:child_process');
  const tmp = (p) => mkdtempSync(join(tmpdir(), p));
  const runCommit = (dir) => {
    const r = spawnSync(process.execPath, [HOOK], {
      input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git commit -m "feat: x"' }, cwd: dir }),
      encoding: 'utf8', timeout: 30000,
    });
    return { status: r.status, out: String(r.stdout ?? ''), err: String(r.stderr ?? '') };
  };
  const seed = (dir, ledgerBody) => {
    mkdirSync(join(dir, '.trust'), { recursive: true });
    writeFileSync(join(dir, '.trust', 'progress.txt'), ledgerBody);
    writeFileSync(join(dir, '.trust', 'tna-gate-state.json'), JSON.stringify({ testPassFresh: true, command: 'node scripts/x.test.mjs', updatedAt: new Date().toISOString() }));
    // Ticket 03: K2 grades the receipt dimension — give the allow fixture a
    // real repo and a valid approval so the sign-off dimension cannot be the
    // thing that denies it.
    for (const args of [['init', '-q'], ['config', 'user.email', 't@t'], ['config', 'user.name', 't']]) {
      gitSpawn(args, { cwd: dir });
    }
    writeFileSync(join(dir, 'seed.txt'), 'seed\n');
    gitSpawn(['add', 'seed.txt'], { cwd: dir });
    gitSpawn(['commit', '-q', '-m', 'seed'], { cwd: dir });
    const prep = prepareApproval({ hit: 'git commit', command: 'git commit -m "feat: x"', target: dir });
    if (prep.ok) recordApproval(prep.fingerprint, { root: dir });
    // The allowlist belongs to the project (F1, 2026-10-21), so the fixture
    // must declare one — otherwise these cases would measure "no gates
    // declared" instead of the receipt rule they are named for.
    writeFileSync(join(dir, 'AGENTS.md'), '# fixture\n\n```proof-commands\nnode scripts/eval.mjs\n```\n');
  };
  // The claim date is TODAY (local frame), not a literal: RECEIPT_STALE_DAYS
  // (receipt-enforcement.mjs) makes a fixed date go stale 14 days after it
  // was written — a time-bomb fixture (K2 went red 2026-11-02 on untouched
  // HEAD). Seeding today keeps the "allowed" case fresh on any machine;
  // K3/K4 replace() the date to age the receipt on purpose.
  const now = new Date();
  const claimDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const daysAgo = (n) => {
    const d = new Date(now.getTime() - n * 86400000);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const GOOD_NEWEST = [
    `## ${claimDate}`,
    '',
    '### Session Summary - proper receipt',
    '**Verdict** — the receipt holds',
    'constraints satisfied — the shape checked',
    'evidence fresh — node scripts/eval.mjs → 37/37 green',
    'scope held — 1 file in, 0 out',
    'subject verified — the seam',
    'fail-first proven — RED observed',
    '**Evidence** — the validator output',
    '**Open** — the wiring',
    '**Next** — commit',
  ].join('\n');

  {
    const dir = tmp('veto-blanket-');
    seed(dir, '## 2026-10-20\n\n**Verdict** — all five hold\n**Evidence** — everything\n**Open** — none\n**Next** — none');
    const r = runCommit(dir);
    check('K1 a commit is denied when the newest entry has a blanket verdict, naming the receipt rule',
      denyReason(r) !== null && /receipt/i.test(denyReason(r)), `status=${r.status} out=${r.out.slice(0, 160)}`);
    rmSync(dir, { recursive: true, force: true });
  }
  {
    const dir = tmp('veto-valid-');
    seed(dir, GOOD_NEWEST);
    const r = runCommit(dir);
    // The allow side needs positive evidence (roast r1 F6): exit 0 alone is
    // indistinguishable from a crashed fail-open, so the hook names the outcome
    // on stderr; stdout stays empty because only a deny carries JSON.
    check('K2 a commit is allowed when the newest entry has a valid receipt',
      r.status === 0 && r.out.trim() === '' && /\[tna\] evaluated: allow/.test(r.err), `status=${r.status} out=${r.out.slice(0, 80)} err=${r.err.slice(0, 80)}`);
    rmSync(dir, { recursive: true, force: true });
  }
  {
    const dir = tmp('veto-newest-');
    // a VALID receipt in an older entry, blanket in the newest: still denied
    seed(dir, GOOD_NEWEST.replace('## ' + claimDate, '## ' + daysAgo(7)) + '\n\n## ' + claimDate + '\n\n**Verdict** — all five hold\n**Evidence** — everything\n**Open** — none\n**Next** — none');
    const r = runCommit(dir);
    check('K3 the linkage is the newest entry (an older valid receipt does not satisfy it)',
      denyReason(r) !== null && /receipt/i.test(denyReason(r)), `status=${r.status}`);
    rmSync(dir, { recursive: true, force: true });
  }
  {
    const dir = tmp('veto-stale-');
    // a valid but OLD (stale) claim: denied until re-verified
    seed(dir, GOOD_NEWEST.replace('## ' + claimDate, '## ' + daysAgo(70)));
    const r = runCommit(dir);
    check('K4 a stale claim is denied (re-verify before gating)',
      denyReason(r) !== null && /stale|re-verify/i.test(denyReason(r)), `status=${r.status} out=${r.out.slice(0, 160)}`);
    rmSync(dir, { recursive: true, force: true });
  }
}

// ---- L. PostToolUse records test evidence (finding #1, live proof 2026-10-22) ----
// The live veto proof showed the evidence state only reached
// .trust/tna-gate-state.json by OUT-OF-BAND write: hooks.json wires no
// PostToolUse, so a test run the session itself made was never recorded and
// the fail-open hole was the model writing its own evidence. The adapter
// mirrors opencode's execute.after: a PostToolUse payload whose command is a
// real runner invocation must record testPassFresh itself.
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-post-'));
  const r = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({
      hook_event_name: 'PostToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'node scripts/foo.test.mjs' },
      tool_response: { stdout: 'ALL PASS', exitCode: 0 },
      cwd: dir,
    }),
    encoding: 'utf8',
  });
  let state = null;
  try { state = JSON.parse(readFileSync(join(dir, '.trust', 'tna-gate-state.json'), 'utf8')); } catch { /* reported below */ }
  check('L1 a PostToolUse test run is recorded as fresh evidence', r.status === 0 && state?.testPassFresh === true, `exit=${r.status} state=${JSON.stringify(state)}`);
  check('L2 the recorded command is the runner invocation', state?.command === 'node scripts/foo.test.mjs', JSON.stringify(state));
  rmSync(dir, { recursive: true, force: true });
}
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-post-'));
  const r = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({
      hook_event_name: 'PostToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'cat docs/x.md' },
      tool_response: {},
      cwd: dir,
    }),
    encoding: 'utf8',
  });
  check('L3 a non-test PostToolUse records nothing (no state touched)', r.status === 0 && !existsSync(join(dir, '.trust', 'tna-gate-state.json')), `exit=${r.status}`);
  rmSync(dir, { recursive: true, force: true });
}

// ---- L4. Claude Code names the result field toolUseResult, not tool_response
// (measured live on ads-tracker 2026-10-26/27: the PreToolUse veto fired, but
// every green vitest run recorded NOTHING — the gate denied forever and the
// session's commits had to go out-of-band. The transcript stores the finished
// tool's result under toolUseResult: { stdout, stderr, interrupted, ... }; the
// recorder read only tool_response, which this harness never sends, so
// observeAfter saw `{}` and every signal vanished on the hop. The fix reads
// BOTH field names, preferring whichever is present.)
//
// SECOND MEASURED FACT (same live session): the Claude Code toolUseResult
// carries NO exit code — only { stdout, stderr, interrupted, isImage,
// noOutputExpected }, with stderr empty even on red runs. passFromOutput's
// doctrine ("no signal = null = record NOTHING; a guessed pass is the forgery
// hole") therefore meant the hook could never record a PASS from this shape —
// and the explicit record-test-evidence.mjs path owned pass evidence here.
// SUPERSEDED 2026-12-05 (xwf closeout, measured live on print mode 2.1.334):
// Claude's PostToolUse fires ONLY after a successful tool completion — a
// nonzero-exit Bash run produces NO PostToolUse payload at all. The event's
// firing is the harness's positive exit-0 signal, so a Claude-fingerprinted
// payload now attests completionSuccess (see L8) and green auto-capture works
// — measured end-to-end: an unpiped green node math.test.mjs wrote
// testPassFresh:true in the fixture with no explicit recorder involvement.
// Failure markers still outrank the attestation, so the red half below is
// unchanged doctrine.
{
  // RED run through toolUseResult: failure marker = positive red evidence.
  const dir = mkdtempSync(join(tmpdir(), 'tna-post-'));
  const r = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({
      hook_event_name: 'PostToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'npx vitest run src/x.test.ts' },
      toolUseResult: { stdout: '⎯⎯ Failed Tests 1 ⎯⎯\n Tests  1 failed | 39 passed', stderr: '', interrupted: false, isImage: false, noOutputExpected: false },
      cwd: dir,
    }),
    encoding: 'utf8',
  });
  let state = null;
  try { state = JSON.parse(readFileSync(join(dir, '.trust', 'tna-gate-state.json'), 'utf8')); } catch { /* reported below */ }
  check('L4 a FAILED toolUseResult records testPassFresh false (red marker = positive red signal)', r.status === 0 && state?.testPassFresh === false, `exit=${r.status} state=${JSON.stringify(state)}`);
  check('L5 the recorded command is the vitest invocation', state?.command === 'npx vitest run src/x.test.ts', JSON.stringify(state));
  rmSync(dir, { recursive: true, force: true });
}
{
  // tool_response wins when both are present (Codex shape stays canonical), and
  // a FAILED toolUseResult must record a red state, not silently nothing.
  const dir = mkdtempSync(join(tmpdir(), 'tna-post-'));
  const r = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({
      hook_event_name: 'PostToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'npx vitest run src/x.test.ts' },
      tool_response: { exitCode: 0, stdout: 'ALL PASS' },
      toolUseResult: { stdout: 'Tests  1 failed | 39 passed', stderr: '', interrupted: false },
      cwd: dir,
    }),
    encoding: 'utf8',
  });
  let state = null;
  try { state = JSON.parse(readFileSync(join(dir, '.trust', 'tna-gate-state.json'), 'utf8')); } catch { /* reported below */ }
  check('L6 tool_response takes precedence over toolUseResult when both exist', r.status === 0 && state?.testPassFresh === true, `exit=${r.status} state=${JSON.stringify(state)}`);
  rmSync(dir, { recursive: true, force: true });
}
{
  // RED run through toolUseResult without the Failed-Tests heading: a bare
  // "N failed" summary is still an explicit failure marker.
  const dir = mkdtempSync(join(tmpdir(), 'tna-post-'));
  const r = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({
      hook_event_name: 'PostToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'npx vitest run src/x.test.ts' },
      toolUseResult: { stdout: 'Tests  1 failed | 39 passed', stderr: '', interrupted: false, isImage: false, noOutputExpected: false },
      cwd: dir,
    }),
    encoding: 'utf8',
  });
  let state = null;
  try { state = JSON.parse(readFileSync(join(dir, '.trust', 'tna-gate-state.json'), 'utf8')); } catch { /* reported below */ }
  check('L7 a FAILED toolUseResult records testPassFresh false (a red run is evidence too)', r.status === 0 && state?.testPassFresh === false, `exit=${r.status} state=${JSON.stringify(state)}`);
  rmSync(dir, { recursive: true, force: true });
}
{
  // DOCTRINAL REVERSAL, evidence-based (2026-12-05, xwf closeout): the pin
  // below used to assert this shape records NOTHING ("no guessed pass — the
  // explicit path owns it"). That doctrine predated the measured fact that
  // Claude Code's PostToolUse fires ONLY after a tool completes successfully —
  // documented in the official hooks reference ("After a tool call succeeds")
  // and measured live on print mode 2.1.334: a green Bash run fired
  // PostToolUse; a nonzero-exit run fired NO PostToolUse payload at all (the
  // failure routes to PostToolUseFailure). For a Claude-fingerprinted payload
  // (interrupted/isImage/noOutputExpected keys) the event's own firing IS the
  // harness's positive exit-0 signal — not a guess. Failure text markers and
  // explicit exit signals still outrank the attestation, so red cannot be
  // laundered through it; the residual edge (managed-settings hooks can fire
  // after some failures, per the same reference) is belted by that precedence
  // and recorded in passFromOutput's comment.
  const dir = mkdtempSync(join(tmpdir(), 'tna-post-'));
  const r = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({
      hook_event_name: 'PostToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'npx vitest run src/x.test.ts' },
      toolUseResult: { stdout: 'Test Files  2 passed (2)\n      Tests  40 passed (40)', stderr: '', interrupted: false, isImage: false, noOutputExpected: false },
      cwd: dir,
    }),
    encoding: 'utf8',
  });
  check('L8 an exit-less Claude-fingerprinted PASS records GREEN (event firing = harness exit-0 signal)', r.status === 0 && existsSync(join(dir, '.trust', 'tna-gate-state.json')), `exit=${r.status}`);
  rmSync(dir, { recursive: true, force: true });
}
{
  // Guard: the attestation is bound to the Claude fingerprint. A payload with
  // no exit signal AND no Claude shape keys still records NOTHING — the F8
  // doctrine holds unchanged for unattested shapes (e.g. Codex tool_response
  // without exitCode, or any harness whose PostToolUse also fires on failure).
  const dir = mkdtempSync(join(tmpdir(), 'tna-post-'));
  const r = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({
      hook_event_name: 'PostToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'node x.test.mjs' },
      tool_response: { stdout: 'pass' },
      cwd: dir,
    }),
    encoding: 'utf8',
  });
  check('L9 an exit-less PASS without the Claude fingerprint still records NOTHING (F8 holds for unattested shapes)', r.status === 0 && !existsSync(join(dir, '.trust', 'tna-gate-state.json')), `exit=${r.status}`);
  rmSync(dir, { recursive: true, force: true });
}
{
  // Guard: interrupted:true is never a completion — no attestation, nothing
  // recorded even when the output carries no failure marker.
  const dir = mkdtempSync(join(tmpdir(), 'tna-post-'));
  const r = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({
      hook_event_name: 'PostToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'node x.test.mjs' },
      tool_response: { stdout: 'partial output', stderr: '', interrupted: true, isImage: false, noOutputExpected: false },
      cwd: dir,
    }),
    encoding: 'utf8',
  });
  check('L10 an interrupted run records NOTHING even with the fingerprint', r.status === 0 && !existsSync(join(dir, '.trust', 'tna-gate-state.json')), `exit=${r.status}`);
  rmSync(dir, { recursive: true, force: true });
}

// ---- L11-L13. Droid tool_response is a STRING, not an object (measured live
// on the owner machine 2026-12-15, first droid dogfood): the payload carries
// the terminal output verbatim with the exit signal embedded as
// "[Process exited with code N]". The object-only read fell through to {} and
// the recorder stayed blind on the harness the matrix reports active — an
// unknown outcome records nothing by design, so no green run inside a real
// droid session ever reached the evidence state. The parse targets exactly
// the emitted marker; absent the marker the shape stays unknown and records
// nothing (F8 doctrine unchanged — a guessed pass is the forgery hole).
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-post-'));
  const r = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({
      hook_event_name: 'PostToolUse',
      tool_name: 'Execute',
      tool_input: { command: 'npm test' },
      tool_response: '\n> test\n> node -e "console.log(1)"\n\nproof test green\n\n\n[Process exited with code 0]',
      cwd: dir,
    }),
    encoding: 'utf8',
  });
  let state = null;
  try { state = JSON.parse(readFileSync(join(dir, '.trust', 'tna-gate-state.json'), 'utf8')); } catch { /* reported below */ }
  check('L11 a droid string tool_response with exit-code-0 marker records GREEN evidence', r.status === 0 && state?.testPassFresh === true, `exit=${r.status} state=${JSON.stringify(state)}`);
  check('L11b the recorded command is the npm test invocation', state?.command === 'npm test', JSON.stringify(state));
  rmSync(dir, { recursive: true, force: true });
}
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-post-'));
  const r = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({
      hook_event_name: 'PostToolUse',
      tool_name: 'Execute',
      tool_input: { command: 'npm test' },
      tool_response: '\n> test\nTests  1 failed | 2 passed\n\n[Process exited with code 1]',
      cwd: dir,
    }),
    encoding: 'utf8',
  });
  let state = null;
  try { state = JSON.parse(readFileSync(join(dir, '.trust', 'tna-gate-state.json'), 'utf8')); } catch { /* reported below */ }
  check('L12 a droid string tool_response with nonzero exit records RED (red runs are evidence too)', r.status === 0 && state?.testPassFresh === false, `exit=${r.status} state=${JSON.stringify(state)}`);
  rmSync(dir, { recursive: true, force: true });
}
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-post-'));
  const r = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({
      hook_event_name: 'PostToolUse',
      tool_name: 'Execute',
      tool_input: { command: 'npm test' },
      tool_response: '\n> test\nsome output with no exit marker',
      cwd: dir,
    }),
    encoding: 'utf8',
  });
  check('L13 a droid string tool_response WITHOUT the exit marker records NOTHING (unknown stays unknown)', r.status === 0 && !existsSync(join(dir, '.trust', 'tna-gate-state.json')), `exit=${r.status}`);
  rmSync(dir, { recursive: true, force: true });
}

// ---- L14-L16. Codex tool_response is a STRING carrying stdout only — NO exit
// marker at all (measured live 2026-12-15 on codex-cli 0.177.4, F2 probe): a
// green npm test arrives as "\n> test\n…ok 1 pass\n" and a process.exit(3)
// run arrives EMPTY. But the same payload carries transcript_path +
// tool_use_id, and the rollout jsonl records function_call_output entries
// keyed by call_id whose output text embeds "Process exited with code N"
// (no brackets — unlike droid's). When the string parse stays unknown, the
// recorder falls back to the rollout entry matching tool_use_id; absent a
// matching entry the shape stays unknown and records nothing.
const codexRollout = (dir, callId, code) => {
  const p = join(dir, 'rollout-fixture.jsonl');
  writeFileSync(p, JSON.stringify({
    timestamp: new Date().toISOString(), type: 'response_item',
    payload: { type: 'function_call_output', call_id: callId, output: `Chunk ID: a9d5cb\nWall time: 0.0045 seconds\nProcess exited with code ${code}\nOriginal token count: 10\nOutput:\n\n> test\nok 1 pass\n` },
  }) + '\n');
  return p;
};
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-post-'));
  const rollout = codexRollout(dir, 'call_test_green', 0);
  const r = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({
      hook_event_name: 'PostToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'npm test' },
      tool_response: '\n> test\n> node pass.test.mjs\n\nok 1 pass\n',
      transcript_path: rollout,
      tool_use_id: 'call_test_green',
      cwd: dir,
    }),
    encoding: 'utf8',
  });
  let state = null;
  try { state = JSON.parse(readFileSync(join(dir, '.trust', 'tna-gate-state.json'), 'utf8')); } catch { /* reported below */ }
  check('L14 a codex stdout-only tool_response records GREEN evidence via the transcript fallback', r.status === 0 && state?.testPassFresh === true, `exit=${r.status} state=${JSON.stringify(state)}`);
  rmSync(dir, { recursive: true, force: true });
}
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-post-'));
  const rollout = codexRollout(dir, 'call_test_red', 3);
  const r = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({
      hook_event_name: 'PostToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'npm test' },
      tool_response: '',
      transcript_path: rollout,
      tool_use_id: 'call_test_red',
      cwd: dir,
    }),
    encoding: 'utf8',
  });
  let state = null;
  try { state = JSON.parse(readFileSync(join(dir, '.trust', 'tna-gate-state.json'), 'utf8')); } catch { /* reported below */ }
  check('L15 a codex nonzero exit records RED via the transcript fallback (red runs are evidence too)', r.status === 0 && state?.testPassFresh === false, `exit=${r.status} state=${JSON.stringify(state)}`);
  rmSync(dir, { recursive: true, force: true });
}
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-post-'));
  const rollout = codexRollout(dir, 'call_other', 0);
  const r = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({
      hook_event_name: 'PostToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'npm test' },
      tool_response: '\n> test\nok 1 pass\n',
      transcript_path: rollout,
      tool_use_id: 'call_not_in_rollout',
      cwd: dir,
    }),
    encoding: 'utf8',
  });
  check('L16 a codex payload whose tool_use_id has no rollout entry records NOTHING (unknown stays unknown)', r.status === 0 && !existsSync(join(dir, '.trust', 'tna-gate-state.json')), `exit=${r.status}`);
  rmSync(dir, { recursive: true, force: true });
}

// ---- L17. Codex writes function_call_output to the rollout only AFTER
// PostToolUse returns (measured live 2026-12-15: fcoPresentAtHookTime=false),
// so the direct fallback misses in-session. But by the time the NEXT gated
// action (the commit) reaches PreToolUse, the journal entry exists — the
// gate reconciles transcript evidence right before reading state: a
// completed test-run pair (function_call cmd + function_call_output exit
// code) is recorded through the same observeAfter doctrine. The commit here
// is still denied (no approval) — the pin asserts the evidence reconciliation
// happened, not the verdict.
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-pre-reconcile-'));
  mkdirSync(join(dir, '.trust'), { recursive: true });
  const rollout = join(dir, 'rollout-fixture.jsonl');
  writeFileSync(rollout, [
    JSON.stringify({ type: 'response_item', payload: { type: 'function_call', call_id: 'call_t1', name: 'exec_command', arguments: JSON.stringify({ cmd: 'npm test' }) } }),
    JSON.stringify({ type: 'response_item', payload: { type: 'function_call_output', call_id: 'call_t1', output: 'Chunk ID: x\nProcess exited with code 0\nOutput:\nok 1 pass\n' } }),
  ].join('\n') + '\n');
  const r = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'git commit -m "wip"' },
      transcript_path: rollout,
      cwd: dir,
    }),
    encoding: 'utf8',
  });
  let state = null;
  try { state = JSON.parse(readFileSync(join(dir, '.trust', 'tna-gate-state.json'), 'utf8')); } catch { /* reported below */ }
  check('L17 a gated PreToolUse reconciles transcript test-run evidence before reading state', r.status === 0 && state?.testPassFresh === true, `exit=${r.status} state=${JSON.stringify(state)}`);
  rmSync(dir, { recursive: true, force: true });
}

// ---- L18-L19. Recorder purity feedback (F20, measured live in the dsh audit
// 2026-12-15): the agent naturally decorates the run (`node y.test.mjs; echo
// "test exit: $?"`), the positional-purity doctrine CORRECTLY refuses to
// record — but nothing tells the session why the gate stayed closed. The door
// exists but nobody can find it. PostToolUse now answers with an advisory
// when a command invokes a test runner in a non-final position: the run did
// not record, and the pure form is named. Non-test commands stay silent —
// the advisory must never become noise.
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-post-'));
  const r = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({
      hook_event_name: 'PostToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'node y.test.mjs; echo "test exit: $?"' },
      tool_response: { stdout: 'ok\n', exitCode: 0 },
      cwd: dir,
    }),
    encoding: 'utf8',
  });
  check('L18 a decorated test run answers with the purity advisory', r.status === 0 && /pure|purity|unrecorded|not recorded/i.test(r.stdout), `exit=${r.status} out=${r.stdout.slice(0, 160)}`);
  rmSync(dir, { recursive: true, force: true });
}
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-post-'));
  const r = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({
      hook_event_name: 'PostToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'ls -la' },
      tool_response: { stdout: 'total 0\n', exitCode: 0 },
      cwd: dir,
    }),
    encoding: 'utf8',
  });
  check('L19 a non-test command stays silent (the advisory never becomes noise)', r.status === 0 && r.stdout.trim() === '', `exit=${r.status} out=${r.stdout.slice(0, 160)}`);
  rmSync(dir, { recursive: true, force: true });
}

// ---- M. The receipt rule matches EXECUTION position, not the whole string ----
// (finding #3, live proof 2026-10-22). receiptVerdict matched /git\s+commit/
// against the whole command string, so a pure ledger append whose heredoc body
// QUOTES the phrase (receipt text names the action it receipts) was denied —
// gating data, the exact F4 failure mode action-gate.mjs already fixed for the
// irreversible patterns (stripHeredocBodies + matchAtExecution, observed live
// 2026-10-21). The fixture carries an INVALID newest receipt so the rule would
// deny if it fired — the only variable is whether the rule fires at all.
{
  const runPreCmd = (dir, command) => {
    const r = spawnSync(process.execPath, [HOOK], {
      input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: dir }),
      encoding: 'utf8', timeout: 30000,
    });
    return { status: r.status, out: String(r.stdout ?? ''), err: String(r.stderr ?? '') };
  };
  // Same shape the K-suite proved denies (K1): a date heading + blanket verdict,
  // so vetoVerdict's newest-entry parse finds an entry and the deny path is live.
  const blanketLedger = '## 2026-10-22\n\n**Verdict** — all five hold\n**Evidence** — everything\n**Open** — none\n**Next** — none';
  const seedBlanket = (dir) => {
    mkdirSync(join(dir, '.trust'), { recursive: true });
    writeFileSync(join(dir, '.trust', 'progress.txt'), blanketLedger);
    writeFileSync(join(dir, '.trust', 'tna-gate-state.json'), JSON.stringify({ testPassFresh: true, command: 'node scripts/x.test.mjs', updatedAt: new Date().toISOString() }));
    writeFileSync(join(dir, 'AGENTS.md'), '# fixture\n\n```proof-commands\nnode scripts/eval.mjs\n```\n');
  };
  {
    const dir = mkdtempSync(join(tmpdir(), 'tna-heredoc-'));
    seedBlanket(dir);
    const cmd = [
      "cat >> .trust/progress.txt <<'EOF'",
      '## 2026-10-22 — receipt for the next unit',
      'evidence fresh — git commit stays blocked until the ledger lands',
      'EOF',
      'echo appended',
    ].join('\n');
    const r = runPreCmd(dir, cmd);
    check('M1 "git commit" only inside a heredoc body does not fire the receipt veto',
      r.status === 0 && r.out.trim() === '' && /\[tna\] evaluated: allow/.test(r.err), `status=${r.status} err=${r.err.slice(0, 160)}`);
    rmSync(dir, { recursive: true, force: true });
  }
  {
    const dir = mkdtempSync(join(tmpdir(), 'tna-echo-'));
    seedBlanket(dir);
    const r = runPreCmd(dir, 'echo "remember to git commit after the evidence lands"');
    check('M2 "git commit" only inside a quoted echo does not fire the receipt veto',
      r.status === 0 && r.out.trim() === '' && /\[tna\] evaluated: allow/.test(r.err), `status=${r.status} err=${r.err.slice(0, 160)}`);
    rmSync(dir, { recursive: true, force: true });
  }
  {
    const dir = mkdtempSync(join(tmpdir(), 'tna-realcommit-'));
    seedBlanket(dir);
    const r = runPreCmd(dir, 'git commit -m "feat: x"');
    // Deny rides the exit-0 stdout-JSON contract (see section H): the M-suite
    // asserts the same shape via its combined-stream runner.
    const denyOfM = (text) => parseDeny(text)?.reason ?? null;
    check('M3 a real commit at execution position still fires the receipt veto (control)',
      r.status === 0 && denyOfM(r.out) !== null && /receipt/i.test(String(denyOfM(r.out))),
      `status=${r.status} out=${r.out.slice(0, 160)}`);
    rmSync(dir, { recursive: true, force: true });
  }
}

// ---- P. The receipt veto grades the repo the COMMIT targets, not the cwd ----
// Observed live 2026-11-01 (this framework's own release commit): the veto
// read `.trust/progress.txt` and the allowlist from `payload.cwd` — the
// directory the shell happened to be in — while the command was
// `git -C <repo> commit`, which commits in <repo>. Measured: from a workspace
// with a ledger but no AGENTS.md and no CI, `git -C <tna repo> commit` was
// REFUSED with "no proof commands declared in <workspace>/AGENTS.md", and the
// same action run from the repo root was ALLOWED. Both directions must follow
// the target: a permissive cwd cannot launder a bad target's receipt, and a
// bare cwd cannot veto a good target's commit.
{
  const runIn = (dir, command) => {
    const r = spawnSync(process.execPath, [HOOK], {
      input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: dir }),
      encoding: 'utf8', timeout: 30000,
    });
    return { status: r.status, out: String(r.stdout ?? ''), err: String(r.stderr ?? '') };
  };
  const denyOf = (r) => parseDeny(r.out)?.reason ?? null;
  const today = new Date().toISOString().slice(0, 10);
  const VALID = [
    `## ${today}`,
    '',
    '### Session Summary - proper receipt',
    '**Verdict** — the receipt holds',
    'constraints satisfied — the shape checked',
    'evidence fresh — node scripts/eval.mjs → 37/37 green',
    'scope held — 1 file in, 0 out',
    'subject verified — the seam',
    'fail-first proven — RED observed',
    '**Evidence** — the validator output',
    '**Open** — the wiring',
    '**Next** — commit',
  ].join('\n');
  const BLANKET = `## ${today}\n\n**Verdict** — all five hold\n**Evidence** — everything\n**Open** — none\n**Next** — none`;
  const gitInit = (dir) => {
    // Ticket 03: a commit target must be a real repository — the approval
    // state hash reads HEAD and the staged diff, and a fixture that is not a
    // repo can never carry a valid approval.
    for (const args of [['init', '-q'], ['config', 'user.email', 't@t'], ['config', 'user.name', 't']]) {
      gitSpawn(args, { cwd: dir });
    }
    writeFileSync(join(dir, 'seed.txt'), 'seed\n');
    gitSpawn(['add', 'seed.txt'], { cwd: dir });
    gitSpawn(['commit', '-q', '-m', 'seed'], { cwd: dir });
  };
  const seed = (dir, ledger, { gates = true, approve = null } = {}) => {
    mkdirSync(join(dir, '.trust'), { recursive: true });
    writeFileSync(join(dir, '.trust', 'progress.txt'), ledger);
    writeFileSync(join(dir, '.trust', 'tna-gate-state.json'), JSON.stringify({ testPassFresh: true, command: 'node scripts/x.test.mjs', updatedAt: new Date().toISOString() }));
    if (gates) writeFileSync(join(dir, 'AGENTS.md'), '# fixture\n\n```proof-commands\nnode scripts/eval.mjs\n```\n');
    if (approve) {
      gitInit(dir);
      for (const command of [].concat(approve)) {
        const prep = prepareApproval({ hit: 'git commit', command, target: dir });
        if (!prep.ok) throw new Error(`fixture approval failed: ${prep.reason}`);
        const rec = recordApproval(prep.fingerprint, { root: dir });
        if (!rec.ok) throw new Error(`fixture approval record failed: ${rec.reason}`);
      }
    }
  };
  {
    // A good target behind a bare cwd: the cwd has a ledger folder and nothing
    // else (no AGENTS.md, no CI) — exactly the shape of an agent workspace.
    const repo = mkdtempSync(join(tmpdir(), 'tna-target-good-'));
    const bare = mkdtempSync(join(tmpdir(), 'tna-cwd-bare-'));
    seed(repo, VALID, { approve: `git -C "${repo}" commit -m "fix: x"` });
    seed(bare, BLANKET, { gates: false });
    const r = runIn(bare, `git -C "${repo}" commit -m "fix: x"`);
    check('P1 a commit targeting a good repo is allowed even when the cwd declares no gates',
      r.status === 0 && r.out.trim() === '', `status=${r.status} out=${r.out.slice(0, 200)}`);
    rmSync(repo, { recursive: true, force: true });
    rmSync(bare, { recursive: true, force: true });
  }
  {
    // The reverse: a valid cwd cannot launder a target whose newest entry is a
    // blanket verdict. Without this direction "follow the target" could be
    // implemented as "always allow", which passes P1 and fails the rule.
    const repo = mkdtempSync(join(tmpdir(), 'tna-target-bad-'));
    const good = mkdtempSync(join(tmpdir(), 'tna-cwd-good-'));
    seed(repo, BLANKET);
    seed(good, VALID);
    const r = runIn(good, `git -C "${repo}" commit -m "fix: x"`);
    check('P2 a commit targeting a repo with a blanket receipt is denied despite a valid cwd',
      r.status === 0 && /receipt/i.test(String(denyOf(r))), `status=${r.status} out=${r.out.slice(0, 200)}`);
    rmSync(repo, { recursive: true, force: true });
    rmSync(good, { recursive: true, force: true });
  }
  {
    // git resolves `-C` against the process cwd, so a relative target must be
    // resolved the same way — including the inline `-C../x` form. The parent
    // carries a BLANKET ledger and no gates, so a hook reading the cwd denies
    // and only a hook reading the target allows.
    const parent = mkdtempSync(join(tmpdir(), 'tna-rel-'));
    const repo = join(parent, 'repo');
    mkdirSync(repo, { recursive: true });
    seed(repo, VALID, { approve: ['git -C repo commit -m "fix: x"', 'git -Crepo commit -m "fix: x"'] });
    seed(parent, BLANKET, { gates: false });
    const spaced = runIn(parent, 'git -C repo commit -m "fix: x"');
    const inline = runIn(parent, 'git -Crepo commit -m "fix: x"');
    check('P3 a relative -C target is resolved against the cwd (spaced form)',
      spaced.status === 0 && spaced.out.trim() === '', `status=${spaced.status} out=${spaced.out.slice(0, 200)}`);
    check('P3b a relative -C target is resolved against the cwd (inline -C<path> form)',
      inline.status === 0 && inline.out.trim() === '', `status=${inline.status} out=${inline.out.slice(0, 200)}`);
    rmSync(parent, { recursive: true, force: true });
  }
  {
    // `--git-dir=<repo>/.git` names the git directory of a work tree. The
    // ledger and the allowlist live in that work tree, not in the git dir.
    const repo = mkdtempSync(join(tmpdir(), 'tna-gitdir-'));
    const bareCwd = mkdtempSync(join(tmpdir(), 'tna-gitdir-cwd-'));
    seed(repo, VALID, { approve: `git --git-dir="${join(repo, '.git')}" commit -m "fix: x"` });
    seed(bareCwd, BLANKET, { gates: false });
    const r = runIn(bareCwd, `git --git-dir="${join(repo, '.git')}" commit -m "fix: x"`);
    check('P4 --git-dir=<repo>/.git resolves the veto to that work tree',
      r.status === 0 && r.out.trim() === '', `status=${r.status} out=${r.out.slice(0, 200)}`);
    rmSync(repo, { recursive: true, force: true });
    rmSync(bareCwd, { recursive: true, force: true });
  }
  {
    // The `cd <repo> && git commit` form names its target with shell state
    // instead of an option. Observed live 2026-11-01 (the first attempt at this
    // very release commit): the cwd carries a ledger and no gates, the repo
    // declares them, and the commit was refused — the same false deny the
    // -C form fixed, reached by a different spelling.
    const repo = mkdtempSync(join(tmpdir(), 'tna-cdform-repo-'));
    const cwd = mkdtempSync(join(tmpdir(), 'tna-cdform-cwd-'));
    seed(repo, VALID, { approve: `cd "${repo}" && git commit -m "fix: x"` });
    seed(cwd, BLANKET, { gates: false });
    const spaced = runIn(cwd, `cd "${repo}" && git commit -m "fix: x"`);
    check('P7 a `cd <repo> && git commit` is graded against the repo it changes into',
      spaced.status === 0 && spaced.out.trim() === '', `status=${spaced.status} out=${spaced.out.slice(0, 200)}`);
    // The reverse direction: a cd into a bad repo is still denied.
    seed(cwd, BLANKET, { gates: false });
    const bad = mkdtempSync(join(tmpdir(), 'tna-cdform-bad-'));
    seed(bad, BLANKET);
    const denied = runIn(cwd, `cd "${bad}" && git commit -m "fix: x"`);
    check('P7b a `cd <repo> && git commit` into a repo with a blanket receipt is denied',
      denied.status === 0 && /receipt/i.test(String(denyOf(denied))), `status=${denied.status} out=${denied.out.slice(0, 200)}`);
    rmSync(repo, { recursive: true, force: true });
    rmSync(cwd, { recursive: true, force: true });
    rmSync(bad, { recursive: true, force: true });
  }
  {
    // The evidence precondition is the same class: fresh test state belongs to
    // the repo whose tests ran. A cwd holding fresh state cannot lend it to a
    // commit in a repo that has none — that is laundering, not evidence.
    const repo = mkdtempSync(join(tmpdir(), 'tna-evidence-target-'));
    const cwdWithState = mkdtempSync(join(tmpdir(), 'tna-evidence-cwd-'));
    seed(repo, VALID);
    rmSync(join(repo, '.trust', 'tna-gate-state.json'), { force: true });
    seed(cwdWithState, VALID);
    const r = runIn(cwdWithState, `git -C "${repo}" commit -m "fix: x"`);
    check('P6 a cwd\'s fresh test state does not license a commit in another repo',
      r.status === 0 && /evidence missing/i.test(String(denyOf(r))), `status=${r.status} out=${r.out.slice(0, 200)}`);
    rmSync(repo, { recursive: true, force: true });
    rmSync(cwdWithState, { recursive: true, force: true });
  }
  {
    // A target that does not exist cannot be graded — fall back to the cwd
    // (fail-closed: the same verdict the hook gave before the fix).
    const bare = mkdtempSync(join(tmpdir(), 'tna-missing-'));
    seed(bare, BLANKET); // gates declared (capacity doctrine 2026-12-04): receipt rule binds only where producible — fallback must grade a bound cwd, else foreign+evidence-fresh legitimately allows
    const r = runIn(bare, 'git -C "/nonexistent/tna-repo" commit -m "fix: x"');
    check('P5 a nonexistent target falls back to the cwd (never a silent allow)',
      r.status === 0 && denyOf(r) !== null, `status=${r.status} out=${r.out.slice(0, 200)}`);
    rmSync(bare, { recursive: true, force: true });
  }
}

// ---- N. The manifest wires PostToolUse (finding #1, automated half) ----
{
  const hooks = JSON.parse(readFileSync(join(HERE, '..', 'plugin', 'hooks', 'hooks.json'), 'utf8'));
  const post = hooks?.hooks?.PostToolUse ?? [];
  check('N1 hooks.json carries a PostToolUse entry', Array.isArray(post) && post.length > 0, JSON.stringify(Object.keys(hooks?.hooks ?? {})));
  check('N2 the PostToolUse entry calls gate-hook', JSON.stringify(post).includes('gate-hook.mjs'), JSON.stringify(post).slice(0, 200));
}

// ---- R. A broken install warns and stays fail-open (2026-11-03) ----
// The hook's module imports were STATIC, so a missing or broken sibling module
// (partial install, deleted payload file, syntax error next door) killed Node
// with exit 1 BEFORE main() ran — measured: a hook copy without its siblings
// exited 1 with ERR_MODULE_NOT_FOUND and printed nothing on stdout. Claude
// Code treats "exit 1 without valid JSON" as a non-blocking error, so the
// floor and the veto silently vanished for the whole session, and --self-check
// (same module) could not report it either. The hook must instead exit 0 with
// a user-visible `systemMessage` that says the gate is inactive: warn-but-
// allow, never a silent exit 1.
{
  const broken = mkdtempSync(join(tmpdir(), 'gate-hook-broken-'));
  copyFileSync(HOOK, join(broken, 'gate-hook.mjs'));
  const spawnBroken = (payload) => {
    const r = spawnSync(process.execPath, [join(broken, 'gate-hook.mjs')], {
      input: JSON.stringify(payload), encoding: 'utf8',
    });
    let json = null;
    try { json = JSON.parse(r.stdout || '{}'); } catch { /* reported below */ }
    return { code: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', json };
  };
  const prompted = spawnBroken({
    hook_event_name: 'PreToolUse', tool_name: 'Bash',
    tool_input: { command: 'git push origin master' }, cwd: broken,
  });
  check('R1 a load failure exits 0 (never a silent non-zero)',
    prompted.code === 0, `exit=${prompted.code} stderr=${prompted.stderr.slice(0, 200)}`);
  check('R2 a load failure emits parseable JSON on stdout',
    prompted.stdout.trim() !== '' && prompted.json !== null, `out=${prompted.stdout.slice(0, 200)}`);
  const message = prompted.json?.systemMessage ?? '';
  check('R3 the warning is user-visible and names the inactive gate',
    /trust-no-agent/.test(message) && /INACTIVE/.test(message), JSON.stringify(prompted.json).slice(0, 300));
  check('R4 a load failure never denies the tool call',
    prompted.json?.decision === undefined && prompted.json?.hookSpecificOutput?.permissionDecision === undefined,
    JSON.stringify(prompted.json).slice(0, 300));
  const started = spawnBroken({ hook_event_name: 'SessionStart', cwd: broken });
  check('R5 a load failure warns on SessionStart too (the floor is gone)',
    started.code === 0 && /trust-no-agent/.test(started.json?.systemMessage ?? ''),
    `exit=${started.code} out=${started.stdout.slice(0, 200)}`);
  rmSync(broken, { recursive: true, force: true });
}

// ---- S. The flag text is bounded (slim-tna A1) ----
// The injected flag fires on every prompt the classifier hits — a verbose
// block is a per-turn token tax (measured 2026-11-30: 671 chars for a
// two-domain flag, ~170 chars/domain of two-sentence prose). The contract that
// stays: the keyword-signal honesty line, one load directive per domain, and
// the "name a false flag and proceed" escape. Everything else is narration the
// skills themselves already carry.
{
  const { code, stdout } = run('{"hook_event_name":"UserPromptSubmit","prompt":"fix the bug, write the test, commit when done"}');
  const ctx = (() => { try { return JSON.parse(stdout)?.hookSpecificOutput?.additionalContext ?? ''; } catch { return ''; } })();
  check('S1 a multi-domain flag stays inside the context budget',
    code === 0 && ctx.length > 0 && ctx.length <= 450,
    `len=${ctx.length} ctx=${JSON.stringify(ctx.slice(0, 120))}`);
  check('S2 the compressed flag keeps the signal-not-proof honesty line',
    /keyword signal|not proof/i.test(ctx), ctx.slice(0, 200));
  check('S3 the compressed flag keeps the false-flag escape',
    /not apply|does not apply|false flag|tidak berlaku|decline|dismiss/i.test(ctx), ctx.slice(-300));
}


// ---- T. Registry-driven advisory recommendations are prompt-injected under budget ----
// v1.1.0 ticket 3: the hook is the admission seam. It recommends skill names
// only — the SKILL.md body never rides in the prompt — and the recommendation
// block is capped independently of the mandatory-gate flag.
{
  const root = mkdtempSync(join(tmpdir(), 'gate-hook-skillrec-'));
  const skillDir = join(root, '.agents', 'skills', 'slice-it');
  mkdirSync(skillDir, { recursive: true });
  writeFileSync(join(skillDir, 'SKILL.md'), `---
name: slice-it
description: Use for 'slice this work' or when splitting work into tickets, creating branches, creating worktrees, or starting full/loop work — propose the split table before file changes.
---
Classify says what kind of work this is; this body must never be injected wholesale.
`);
  const expectFailDir = join(root, '.agents', 'skills', 'expect-fail');
  mkdirSync(expectFailDir, { recursive: true });
  writeFileSync(join(expectFailDir, 'SKILL.md'), `---
name: expect-fail
description: "Test-driven development — write the failing expectation first, then make it pass. Use when the user asks to write tests, verify behavior, or prove something is correct."
---
The failing expectation goes first; this body must never be injected wholesale.
`);
  const payload = (prompt) => JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt, cwd: root });
  // Isolate HOME/USERPROFILE at the fixture root: the registry also scans
  // user-level skill roots, and an inherited HOME would let a machine's own
  // installs decide T5's outcome instead of the fixtures this case declares.
  const hookEnv = { ...process.env, HOME: root, USERPROFILE: root };
  const ctxFor = (prompt) => {
    const r = run(payload(prompt), hookEnv);
    let ctx = '';
    try { ctx = JSON.parse(r.stdout)?.hookSpecificOutput?.additionalContext ?? ''; } catch { /* shape pinned below */ }
    return { code: r.code, stdout: r.stdout, ctx };
  };

  const hit = ctxFor('buat branch dan worktree untuk fitur ini');
  check('T1 lifecycle prompt emits a registry skill recommendation',
    hit.code === 0 && /skill recommendations/i.test(hit.ctx) && /slice-it/.test(hit.ctx),
    `exit=${hit.code} ctx=${JSON.stringify(hit.ctx.slice(0, 240))}`);
  check('T2 recommendation injects no skill body or local path',
    !/Classify says|SKILL\.md|\.agents[\/]skills/.test(hit.ctx),
    hit.ctx.slice(0, 300));
  check('T3 recommendation-only output stays inside the strict budget',
    hit.ctx.length > 0 && hit.ctx.length <= 500,
    `len=${hit.ctx.length}`);

  const negated = ctxFor('jangan buat branch atau worktree dulu');
  check('T4 negated lifecycle request stays silent',
    negated.code === 0 && negated.stdout.trim() === '',
    `exit=${negated.code} stdout=${JSON.stringify(negated.stdout.slice(0, 160))}`);

  const mandatory = ctxFor('write the test for this parser');
  check('T5 a registry-matched mandatory skill escalates into the mandatory block',
    mandatory.ctx.includes('**expect-fail**'),
    mandatory.ctx);
  check('T6 the escalated skill is not duplicated as advisory noise',
    !/skill recommendations[\s\S]*`expect-fail`/.test(mandatory.ctx),
    mandatory.ctx);
  rmSync(root, { recursive: true, force: true });
}

// ---- U. prompt-seam approval capture (commit-signoff ticket 04, spec §6.2) ----
// A prompt event approves only when the ENTIRE trimmed prompt is exactly
// `TNA-APPROVE <24 lowercase hex>`. Prose around the token does not approve.
// The captured approval is one-shot: the next matching PreToolUse allows once.
{
  const gitSeed = (dir) => {
    for (const args of [['init', '-q'], ['config', 'user.email', 't@t'], ['config', 'user.name', 't']]) gitSpawn(args, { cwd: dir });
    writeFileSync(join(dir, 'seed.txt'), 'seed\n');
    gitSpawn(['add', 'seed.txt'], { cwd: dir });
    gitSpawn(['commit', '-q', '-m', 'seed'], { cwd: dir });
  };
  const runPrompt = (dir, prompt) => {
    const r = spawnSync(process.execPath, [HOOK], {
      input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt, cwd: dir }),
      encoding: 'utf8', timeout: 30000,
    });
    return { status: r.status, out: String(r.stdout ?? ''), err: String(r.stderr ?? '') };
  };
  {
    const repo = mkdtempSync(join(tmpdir(), 'tna-prompt-approve-'));
    mkdirSync(join(repo, '.trust'), { recursive: true });
    writeFileSync(join(repo, '.trust', 'tna-gate-state.json'), JSON.stringify({ testPassFresh: true, updatedAt: new Date().toISOString() }));
    gitSeed(repo);
    const prep = prepareApproval({ hit: 'git commit', command: 'git commit -m "wip"', target: repo });
    const exact = runPrompt(repo, `TNA-APPROVE ${prep.fingerprint}`);
    const art = JSON.parse(readFileSync(join(repo, '.trust', 'action-approvals.json'), 'utf8'));
    check('U1 exact token prompt records the approval', art.requests[prep.fingerprint]?.status === 'approved' && art.requests[prep.fingerprint]?.approvedVia === 'prompt', JSON.stringify(art.requests[prep.fingerprint] ?? null));
    check('U2 the capture emits a short confirmation note', /approval recorded/i.test(exact.out), exact.out.slice(0, 200));
    const commit = spawnSync(process.execPath, [HOOK], {
      input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git commit -m "wip"' }, cwd: repo }),
      encoding: 'utf8', timeout: 30000,
    });
    check('U3 the captured approval lets the matching commit through once', !/"permissionDecision"\s*:\s*"deny"/.test(String(commit.stdout ?? '')), String(commit.stdout).slice(0, 200));
    const again = spawnSync(process.execPath, [HOOK], {
      input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git commit -m "wip"' }, cwd: repo }),
      encoding: 'utf8', timeout: 30000,
    });
    check('U4 the second attempt is denied (one-shot consumed)', /"permissionDecision"\s*:\s*"deny"/.test(String(again.stdout ?? '')), String(again.stdout).slice(0, 200));
    rmSync(repo, { recursive: true, force: true });
  }
  {
    const repo = mkdtempSync(join(tmpdir(), 'tna-prompt-prose-'));
    mkdirSync(join(repo, '.trust'), { recursive: true });
    writeFileSync(join(repo, '.trust', 'tna-gate-state.json'), JSON.stringify({ testPassFresh: true, updatedAt: new Date().toISOString() }));
    gitSeed(repo);
    const prep = prepareApproval({ hit: 'git commit', command: 'git commit -m "wip"', target: repo });
    runPrompt(repo, `please approve TNA-APPROVE ${prep.fingerprint} thanks`);
    const art = JSON.parse(readFileSync(join(repo, '.trust', 'action-approvals.json'), 'utf8'));
    check('U5 prose around the token does NOT approve', art.requests[prep.fingerprint]?.status === 'pending', JSON.stringify(art.requests[prep.fingerprint] ?? null));
    rmSync(repo, { recursive: true, force: true });
  }
  {
    const repo = mkdtempSync(join(tmpdir(), 'tna-prompt-unknown-'));
    mkdirSync(join(repo, '.trust'), { recursive: true });
    const r = runPrompt(repo, 'TNA-APPROVE 0123456789abcdef01234567');
    check('U6 unknown fingerprint keeps the hook fail-open (exit 0, no crash)', r.status === 0, `status=${r.status} err=${r.err.slice(0, 200)}`);
    rmSync(repo, { recursive: true, force: true });
  }
}


// ---- V. Opening-time obligation stamping (F1/F24) ----
// A MANDATORY-domain classification at UserPromptSubmit IS the unit opening —
// the stamp into the done-gate state file is what makes shell-only
// operational units visible at Stop. Benign and recommended-only prompts
// stamp nothing; a declined evidenceGate consents away the obligation layer
// with the rest of evidence enforcement.
{
  const { spawnSync } = await import('node:child_process');
  const stampCase = (prompt, components) => {
    const dir = mkdtempSync(join(tmpdir(), 'gate-hook-obl-'));
    mkdirSync(join(dir, '.trust'), { recursive: true });
    writeFileSync(join(dir, '.trust', 'onboarding.json'),
      JSON.stringify({ schema: 1, consentedAt: '2026-10-14T00:00:00.000Z', routerVersion: '0.1.28', harness: 'test', components, did: {} }));
    const r = spawnSync(process.execPath, [HOOK], {
      input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt, cwd: dir }),
      encoding: 'utf8', timeout: 30000,
      env: { ...process.env, HOME: dir, USERPROFILE: dir },
    });
    let state = null;
    try { state = JSON.parse(readFileSync(join(dir, '.trust', 'done-gate-devin.json'), 'utf8')); } catch { /* absent */ }
    rmSync(dir, { recursive: true, force: true });
    return { status: r.status, state };
  };
  const ALL = { floor: true, hooks: true, overlays: true, evidenceGate: true };

  const hit = stampCase('fix the crash in the payment flow', ALL);
  check('V1 a MANDATORY-domain prompt stamps the opening obligation into done-gate state',
    typeof hit.state?.obligationTs === 'number' && hit.state.obligationTs > 0, JSON.stringify(hit.state));

  const benign = stampCase('what does the parser function do?', ALL);
  check('V2 a benign prompt stamps nothing', benign.state?.obligationTs === undefined, JSON.stringify(benign.state));

  const declined = stampCase('fix the crash in the payment flow', { ...ALL, evidenceGate: false });
  check('V3 a declined evidenceGate consents away the obligation stamp', declined.state?.obligationTs === undefined, JSON.stringify(declined.state));

  const hitDomains = stampCase('write tests for the parser', ALL);
  check('V4 the stamp names the classified domains', Array.isArray(hitDomains.state?.obligationDomains) && hitDomains.state.obligationDomains.length > 0, JSON.stringify(hitDomains.state));
}

process.exit(failures ? 1 : 0);
