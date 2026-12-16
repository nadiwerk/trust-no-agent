#!/usr/bin/env node
/**
 * action-approval.test — fail-first witness for commit-signoff ticket 03:
 * the approval artifact lifecycle and the enforcement composition that makes
 * interactive covered actions require BOTH sign-off and fresh evidence.
 *
 * Contract source: .trust/commit-signoff-hardening/spec.md sections 5-7 and
 * acceptance criteria CS1-CS14. One approval authorizes one exact action,
 * bound to the target and a state fingerprint, ten-minute TTL, one-shot.
 *
 * Zero dependencies. Run: node scripts/action-approval.test.mjs
 */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { gitSpawn } from './test-fixtures/hermetic-git.mjs';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

const sha = (s) => createHash('sha256').update(String(s)).digest('hex');

function tmp() {
  return mkdtempSync(join(tmpdir(), 'tna-approval-'));
}

/** A real git repo fixture: one committed file, so HEAD exists. */
function gitRepo() {
  const d = tmp();
  for (const args of [
    ['init', '-q'],
    ['config', 'user.email', 'test@example.com'],
    ['config', 'user.name', 'test'],
  ]) gitSpawn(args, { cwd: d });
  writeFileSync(join(d, 'f.txt'), 'one\n');
  gitSpawn(['add', 'f.txt'], { cwd: d });
  gitSpawn(['commit', '-q', '-m', 'init'], { cwd: d });
  return d;
}

const git = (d, args) => gitSpawn(args, { cwd: d, encoding: 'utf8' });

let mod = null;
try {
  mod = await import(pathToFileURL(join(ROOT, 'scripts', 'action-approval.mjs')).href);
} catch {
  mod = null;
}
check('A0 scripts/action-approval.mjs exists and loads', mod !== null);

if (mod) {
  const {
    APPROVAL_MAX_AGE_MS, hashCommand, computeFingerprint, computeStateHash,
    prepareApproval, recordApproval, validateApproval, consumeApproval,
  } = mod;

  // ---- A. fingerprint + command hash primitives ----
  {
    check('A1 hashCommand is sha256 of the trimmed command',
      hashCommand('  git commit -m x  ') === sha('git commit -m x'));
    const fp = computeFingerprint({ hit: 'git commit', commandHash: 'a'.repeat(64), stateHash: 'b'.repeat(64), target: '/tmp/x' });
    check('A2 fingerprint is 24 lowercase hex', /^[0-9a-f]{24}$/.test(fp ?? ''), fp);
    const fp2 = computeFingerprint({ hit: 'git commit', commandHash: 'c'.repeat(64), stateHash: 'b'.repeat(64), target: '/tmp/x' });
    check('A3 changed commandHash changes the fingerprint', fp !== fp2);
    const fp3 = computeFingerprint({ hit: 'git commit', commandHash: 'a'.repeat(64), stateHash: 'b'.repeat(64), target: '/tmp/y' });
    check('A4 changed target changes the fingerprint', fp !== fp3);
    const fp5 = computeFingerprint({ hit: 'git push', commandHash: 'a'.repeat(64), stateHash: 'b'.repeat(64), target: '/tmp/x' });
    check('A5 changed action family changes the fingerprint', fp !== fp5);
  }

  // ---- B. prepare writes a pending request bound to current state ----
  {
    const repo = gitRepo();
    writeFileSync(join(repo, 'f.txt'), 'two\n');
    git(repo, ['add', 'f.txt']);
    const cmd = 'git commit -m "wip"';
    const r = prepareApproval({ hit: 'git commit', command: cmd, target: repo });
    check('B1 prepare returns ok with a 24-hex fingerprint', r?.ok === true && /^[0-9a-f]{24}$/.test(r.fingerprint ?? ''), JSON.stringify(r));
    const file = join(repo, '.trust', 'action-approvals.json');
    check('B2 prepare writes the artifact inside the TARGET repo', existsSync(file));
    if (existsSync(file)) {
      const art = JSON.parse(readFileSync(file, 'utf8'));
      const entry = art?.requests?.[r.fingerprint];
      check('B3 entry is pending with schema 1', art.schema === 1 && entry?.status === 'pending', JSON.stringify(entry ?? null));
      check('B4 entry stores hashes, never the raw command',
        typeof entry?.commandHash === 'string' && !JSON.stringify(art).includes('wip'));
      check('B5 entry carries expiry ~10 minutes out',
        entry && (new Date(entry.expiresAt) - new Date(entry.createdAt)) === APPROVAL_MAX_AGE_MS, JSON.stringify(entry?.expiresAt));
    }
    rmSync(repo, { recursive: true, force: true });
  }

  // ---- B2x. prepare survives a staged diff larger than 1MB ----
  // Found live 2026-12-12, first real use of the gate: the runtime-closure
  // commit (71 mirrored payload files, 1.25MB staged diff) could not be
  // prepared at all — gitOut's spawnSync hit Node's default 1MB maxBuffer,
  // the read returned null, and prepare refused with "could not read staged
  // diff". Every fixture in this corpus staged kilobytes, so the ceiling
  // was invisible. A commit's size is not the owner's mistake to route
  // around — large mirrored payloads are the framework's own shape.
  {
    const repo = gitRepo();
    writeFileSync(join(repo, 'large.txt'), 'x'.repeat(1_300_000) + '\n');
    git(repo, ['add', 'large.txt']);
    const r = prepareApproval({ hit: 'git commit', command: 'git commit -m "big"', target: repo });
    check('B2x1 prepare succeeds with a staged diff over 1MB',
      r?.ok === true && /^[0-9a-f]{24}$/.test(r.fingerprint ?? ''),
      JSON.stringify(r).slice(0, 200));
    rmSync(repo, { recursive: true, force: true });
  }

  // ---- C. record-approval marks approved; garbage refused ----
  {
    const repo = gitRepo();
    writeFileSync(join(repo, 'f.txt'), 'two\n');
    git(repo, ['add', 'f.txt']);
    const prep = prepareApproval({ hit: 'git commit', command: 'git commit -m "wip"', target: repo });
    const bad = recordApproval('not-hex!!', { root: repo });
    check('C1 non-hex fingerprint is refused', bad?.ok === false);
    const missing = recordApproval('0'.repeat(24), { root: repo });
    check('C2 unknown fingerprint is refused', missing?.ok === false);
    const rec = recordApproval(prep.fingerprint, { root: repo });
    check('C3 record-approval marks the pending entry approved', rec?.ok === true, JSON.stringify(rec));
    const art = JSON.parse(readFileSync(join(repo, '.trust', 'action-approvals.json'), 'utf8'));
    check('C4 status is approved via manual', art.requests[prep.fingerprint]?.status === 'approved' && art.requests[prep.fingerprint]?.approvedVia === 'manual');
    rmSync(repo, { recursive: true, force: true });
  }

  // ---- D. validate recomputes the fingerprint over CURRENT state ----
  {
    const repo = gitRepo();
    writeFileSync(join(repo, 'f.txt'), 'two\n');
    git(repo, ['add', 'f.txt']);
    const cmd = 'git commit -m "wip"';
    const prep = prepareApproval({ hit: 'git commit', command: cmd, target: repo });
    recordApproval(prep.fingerprint, { root: repo });
    const v1 = validateApproval({ hit: 'git commit', command: cmd, target: repo });
    check('D1 approved + unchanged state validates', v1?.valid === true, JSON.stringify(v1));
    // CS4: staged content changes after approval invalidate it.
    writeFileSync(join(repo, 'f.txt'), 'three\n');
    git(repo, ['add', 'f.txt']);
    const v2 = validateApproval({ hit: 'git commit', command: cmd, target: repo });
    check('D2 changed staged content invalidates the approval', v2?.valid === false);
    // CS5: changed command invalidates.
    const v3 = validateApproval({ hit: 'git commit', command: 'git commit -m "other"', target: repo });
    check('D3 changed command invalidates the approval', v3?.valid === false);
    rmSync(repo, { recursive: true, force: true });
  }

  // ---- E. TTL and clock skew ----
  {
    const repo = gitRepo();
    writeFileSync(join(repo, 'f.txt'), 'two\n');
    git(repo, ['add', 'f.txt']);
    const cmd = 'git commit -m "wip"';
    const now = new Date('2026-12-12T05:00:00.000Z');
    const prep = prepareApproval({ hit: 'git commit', command: cmd, target: repo, now });
    recordApproval(prep.fingerprint, { root: repo, now });
    const later = new Date(now.getTime() + APPROVAL_MAX_AGE_MS + 1000);
    const v = validateApproval({ hit: 'git commit', command: cmd, target: repo, now: later });
    check('E1 expired approval is invalid', v?.valid === false);
    // Future-dated record: createdAt ahead of now by more than 60s skew.
    const file = join(repo, '.trust', 'action-approvals.json');
    const art = JSON.parse(readFileSync(file, 'utf8'));
    const future = new Date(now.getTime() + 120000).toISOString();
    art.requests[prep.fingerprint].createdAt = future;
    art.requests[prep.fingerprint].expiresAt = new Date(now.getTime() + 120000 + APPROVAL_MAX_AGE_MS).toISOString();
    writeFileSync(file, JSON.stringify(art));
    const v2 = validateApproval({ hit: 'git commit', command: cmd, target: repo, now });
    check('E2 future-dated approval beyond skew is invalid', v2?.valid === false);
    rmSync(repo, { recursive: true, force: true });
  }

  // ---- F. one-shot consumption ----
  {
    const repo = gitRepo();
    writeFileSync(join(repo, 'f.txt'), 'two\n');
    git(repo, ['add', 'f.txt']);
    const cmd = 'git commit -m "wip"';
    const prep = prepareApproval({ hit: 'git commit', command: cmd, target: repo });
    recordApproval(prep.fingerprint, { root: repo });
    const c1 = consumeApproval({ fingerprint: prep.fingerprint, root: repo });
    check('F1 first consumption succeeds', c1?.ok === true, JSON.stringify(c1));
    const v = validateApproval({ hit: 'git commit', command: cmd, target: repo });
    check('F2 consumed approval no longer validates', v?.valid === false);
    const c2 = consumeApproval({ fingerprint: prep.fingerprint, root: repo });
    check('F3 second consumption fails', c2?.ok === false);
    rmSync(repo, { recursive: true, force: true });
  }

  // ---- G. malformed artifact reads as no approval ----
  {
    const repo = gitRepo();
    mkdirSync(join(repo, '.trust'), { recursive: true });
    writeFileSync(join(repo, '.trust', 'action-approvals.json'), '{{{{not json');
    const v = validateApproval({ hit: 'git commit', command: 'git commit -m "x"', target: repo });
    check('G1 malformed JSON reads as no approval', v?.valid === false);
    writeFileSync(join(repo, '.trust', 'action-approvals.json'), JSON.stringify({ schema: 99, requests: {} }));
    const v2 = validateApproval({ hit: 'git commit', command: 'git commit -m "x"', target: repo });
    check('G2 wrong schema version reads as no approval', v2?.valid === false);
    rmSync(repo, { recursive: true, force: true });
  }

  // ---- H. pruning: expired/consumed records older than 24h drop on next write ----
  {
    const repo = gitRepo();
    mkdirSync(join(repo, '.trust'), { recursive: true });
    const old = new Date(Date.now() - 25 * 3600 * 1000).toISOString();
    writeFileSync(join(repo, '.trust', 'action-approvals.json'), JSON.stringify({
      schema: 1,
      requests: {
        ['a'.repeat(24)]: { fingerprint: 'a'.repeat(24), hit: 'git commit', target: repo, commandHash: 'x', stateHash: 'y', createdAt: old, expiresAt: old, status: 'consumed', approvedAt: old, approvedVia: 'manual', consumedAt: old },
      },
    }));
    writeFileSync(join(repo, 'f.txt'), 'two\n');
    git(repo, ['add', 'f.txt']);
    prepareApproval({ hit: 'git commit', command: 'git commit -m "wip"', target: repo });
    const art = JSON.parse(readFileSync(join(repo, '.trust', 'action-approvals.json'), 'utf8'));
    check('H1 write prunes consumed records older than 24h', art.requests['a'.repeat(24)] === undefined, JSON.stringify(Object.keys(art.requests)));
    rmSync(repo, { recursive: true, force: true });
  }

  // ---- M. commit state binding: editor-only refused, -F file bound ----
  {
    const repo = gitRepo();
    writeFileSync(join(repo, 'f.txt'), 'two\n');
    git(repo, ['add', 'f.txt']);
    const r = prepareApproval({ hit: 'git commit', command: 'git commit', target: repo });
    check('M1 editor-only commit is refused at prepare', r?.ok === false && /-m|-F/.test(r?.reason ?? ''), JSON.stringify(r));
    // Cluster and glued inline forms carry a message too — -am, -ma, -m"msg"
    // are all real git spellings; refusing them as editor-only would block a
    // legitimate commit (roast r1).
    const rq = prepareApproval({ hit: 'git commit', command: 'git commit -m"fix: inline"', target: repo });
    check('M4 glued -m"msg" prepares (not mistaken for editor-only)', rq?.ok === true, JSON.stringify(rq));
    const ra = prepareApproval({ hit: 'git commit', command: 'git commit -am "fix: all"', target: repo });
    check('M5 clustered -am prepares (message inside the cluster)', ra?.ok === true, JSON.stringify(ra));
    writeFileSync(join(repo, 'msg.txt'), 'commit message\n');
    const r2 = prepareApproval({ hit: 'git commit', command: 'git commit -F msg.txt', target: repo });
    check('M2 -F form prepares successfully', r2?.ok === true, JSON.stringify(r2));
    if (r2?.ok) {
      recordApproval(r2.fingerprint, { root: repo });
      writeFileSync(join(repo, 'msg.txt'), 'CHANGED message\n');
      const v = validateApproval({ hit: 'git commit', command: 'git commit -F msg.txt', target: repo });
      check('M3 editing the message file invalidates the approval', v?.valid === false);
    }
    rmSync(repo, { recursive: true, force: true });
  }
}

// ---- I-N. enforcement composition through decideBefore ----
{
  const { decideBefore } = await import(pathToFileURL(join(ROOT, 'scripts', 'tna-gate.mjs')).href);
  let apMod = null;
  try { apMod = await import(pathToFileURL(join(ROOT, 'scripts', 'action-approval.mjs')).href); } catch { apMod = null; }

  const evidenceState = (d, fresh) => {
    mkdirSync(join(d, '.trust'), { recursive: true });
    writeFileSync(join(d, '.trust', 'tna-gate-state.json'), JSON.stringify({ testPassFresh: fresh, updatedAt: new Date().toISOString() }));
  };

  // CS1: fresh evidence but no approval is DENIED (the breaking change).
  {
    const repo = gitRepo();
    writeFileSync(join(repo, 'f.txt'), 'two\n');
    git(repo, ['add', 'f.txt']);
    evidenceState(repo, true);
    const v = decideBefore({ dir: repo, tool: 'bash', args: { command: 'git commit -m "wip"' } });
    check('I1 evidence-only commit is DENIED (sign-off required)', v.allow === false, JSON.stringify(v));
    check('I2 denial names the sign-off dimension and the prepare command',
      /sign-off/i.test(v.reason ?? '') && /prepare-approval/.test(v.reason ?? ''), v.reason);
    rmSync(repo, { recursive: true, force: true });
  }

  // CS2: approval but no fresh evidence is DENIED.
  {
    const repo = gitRepo();
    writeFileSync(join(repo, 'f.txt'), 'two\n');
    git(repo, ['add', 'f.txt']);
    evidenceState(repo, false);
    if (apMod) {
      const prep = apMod.prepareApproval({ hit: 'git commit', command: 'git commit -m "wip"', target: repo });
      apMod.recordApproval(prep.fingerprint, { root: repo });
    }
    const v = decideBefore({ dir: repo, tool: 'bash', args: { command: 'git commit -m "wip"' } });
    check('I3 approval-only commit is DENIED (evidence required)', v.allow === false, JSON.stringify(v));
    check('I4 denial names the evidence dimension', /evidence/i.test(v.reason ?? ''), v.reason);
    rmSync(repo, { recursive: true, force: true });
  }

  // CS3: approval + fresh evidence is ALLOWED once; the second identical attempt is DENIED.
  {
    const repo = gitRepo();
    writeFileSync(join(repo, 'f.txt'), 'two\n');
    git(repo, ['add', 'f.txt']);
    evidenceState(repo, true);
    if (apMod) {
      const prep = apMod.prepareApproval({ hit: 'git commit', command: 'git commit -m "wip"', target: repo });
      apMod.recordApproval(prep.fingerprint, { root: repo });
    }
    const v1 = decideBefore({ dir: repo, tool: 'bash', args: { command: 'git commit -m "wip"' } });
    check('I5 approval + evidence ALLOWS the commit', v1.allow === true, JSON.stringify(v1));
    const v2 = decideBefore({ dir: repo, tool: 'bash', args: { command: 'git commit -m "wip"' } });
    check('I6 second identical attempt is DENIED (consumed, one-shot)', v2.allow === false, JSON.stringify(v2));
    rmSync(repo, { recursive: true, force: true });
  }

  // CS12: automation still requires fresh evidence; self-assigned proof denied.
  {
    const repo = gitRepo();
    mkdirSync(join(repo, '.trust'), { recursive: true });
    writeFileSync(join(repo, '.trust', 'automation.json'), JSON.stringify({
      version: 1,
      runs: [{
        id: 'run-1', schedule: 'daily 03:00', harness: 'opencode', task: 'test run',
        rung: 'trusted', proofDate: new Date().toISOString().slice(0, 10),
        allowedActions: ['read', 'write', 'test', 'commit', 'push'],
        receipt: '.trust/automation-reports/run-1.md', escalate: [],
      }],
    }));
    const env = { TNA_AUTOMATION_RUN: 'run-1' };
    writeFileSync(join(repo, 'f.txt'), 'two\n');
    git(repo, ['add', 'f.txt']);
    evidenceState(repo, false);
    const v1 = decideBefore({ dir: repo, tool: 'bash', args: { command: 'git commit -m "wip"' }, env });
    check('J1 automation without fresh evidence is DENIED (I5 fixed)', v1.allow === false, JSON.stringify(v1));
    evidenceState(repo, true);
    const v2 = decideBefore({ dir: repo, tool: 'bash', args: { command: 'git commit -m "wip"' }, env });
    check('J2 automation with fresh evidence is ALLOWED without sign-off', v2.allow === true, JSON.stringify(v2));
    evidenceState(repo, true);
    const v3 = decideBefore({ dir: repo, tool: 'bash', args: { command: 'TNA_AUTOMATION_RUN=run-1 git commit -m "wip"' }, env: {} });
    check('J3 self-assigned inline proof stays denied', v3.allow === false, JSON.stringify(v3));
    rmSync(repo, { recursive: true, force: true });
  }

  // Roast r1 lock: the preparer's synthetic key and the enforcement's
  // approvalKeyFor must be the SAME string — a drift there is a permanent deny.
  {
    const repo = gitRepo();
    evidenceState(repo, true);
    const wd = await import(pathToFileURL(join(ROOT, 'scripts', 'would-deny.mjs')).href);
    const prep = wd.prepareApprovalCli('write ~/.tna/parity-probe.json', { cwd: repo });
    const rec = prep?.ok ? apMod?.recordApproval(prep.fingerprint, { root: repo }) : null;
    const v = decideBefore({ dir: repo, tool: 'write', args: { filePath: '~/.tna/parity-probe.json' } });
    check('I7 write-tool approval prepared via the CLI satisfies the enforcement composition',
      prep?.ok === true && rec?.ok === true && v.allow === true, JSON.stringify({ prep, rec, v }));
    rmSync(repo, { recursive: true, force: true });
  }

  // CS13: ledger overwrite denied regardless of approval/evidence.
  {
    const repo = gitRepo();
    evidenceState(repo, true);
    const v = decideBefore({ dir: repo, tool: 'write', args: { filePath: join(repo, '.trust', 'progress.txt'), content: 'x' } });
    check('K1 ledger overwrite stays denied regardless of evidence', v.allow === false, JSON.stringify(v));
    rmSync(repo, { recursive: true, force: true });
  }
}

// ---- L. would-deny: read-only default, target-resolved evidence (I4/CS10/CS11) ----
{
  const wd = await import(pathToFileURL(join(ROOT, 'scripts', 'would-deny.mjs')).href);
  const repo = gitRepo();
  mkdirSync(join(repo, '.trust'), { recursive: true });
  writeFileSync(join(repo, '.trust', 'tna-gate-state.json'), JSON.stringify({ testPassFresh: false, updatedAt: new Date().toISOString() }));
  // L1: the artifact path must not appear after a plain read-only dry-run.
  const before = existsSync(join(repo, '.trust', 'action-approvals.json'));
  if (wd.wouldDeny) {
    wd.wouldDeny('git commit -m "x"', { evidence: { testPassFresh: true }, cwd: repo });
  }
  check('L1 plain would-deny writes no approval artifact', before === false && !existsSync(join(repo, '.trust', 'action-approvals.json')));
  // L2: prepare mode writes only inside the resolved target.
  const out = wd.prepareApprovalCli('git commit -m "x"', { cwd: repo });
  check('L2 prepare mode returns the fingerprint block', typeof out === 'object' && typeof out.fingerprint === 'string', JSON.stringify(out ?? null));
  check('L3 prepare prints the exact reply line shape', out && out.replyLine === `TNA-APPROVE ${out.fingerprint}`, JSON.stringify(out ?? null));
  const nonCovered = wd.prepareApprovalCli('ls -la', { cwd: repo });
  check('L4 prepare refuses a non-covered command', nonCovered && nonCovered.ok === false, JSON.stringify(nonCovered ?? null));
  // Roast r1: file-tool shared writes are covered actions, so the preparer
  // must accept their synthetic key form — otherwise the enforcement could
  // never be satisfied and the action would deadlock behind a permanent deny.
  const wt = wd.prepareApprovalCli('write ~/.tna/some-file', { cwd: repo });
  check('L5 prepare accepts a write-tool synthetic key', wt && wt.ok === true && wt.action === 'shared-root write', JSON.stringify(wt ?? null));
  const ap = wd.prepareApprovalCli('apply_patch ~/.tna/a ~/.tna/b', { cwd: repo });
  check('L6 prepare accepts an apply_patch target list', ap && ap.ok === true && ap.action === 'shared-root write', JSON.stringify(ap ?? null));
  rmSync(repo, { recursive: true, force: true });
}

// ---- O. operator separation for the manual record-approval channel (ticket 05) ----
// The artifact itself is agent-writable, so --record-approval is meaningful
// only when it arrives through an operator-separated channel: an interactive
// terminal, an explicit operator shell, or a pre-authorized unattended scope.
{
  const wd = await import(pathToFileURL(join(ROOT, 'scripts', 'would-deny.mjs')).href);
  const pending = (repo) => {
    writeFileSync(join(repo, 'f.txt'), `two ${repo}\n`);
    git(repo, ['add', 'f.txt']);
    return mod.prepareApproval({ hit: 'git commit', command: 'git commit -m "wip"', target: repo });
  };
  const statusOf = (repo, fingerprint) => {
    try { return JSON.parse(readFileSync(join(repo, '.trust', 'action-approvals.json'), 'utf8'))?.requests?.[fingerprint]?.status ?? ''; } catch { return ''; }
  };

  {
    const repo = gitRepo();
    const prep = pending(repo);
    const r = wd.recordApprovalCli?.(prep.fingerprint, { cwd: repo, isTTY: false, env: {} });
    check('O1 non-TTY recordApprovalCli refuses without an operator channel',
      r?.ok === false && /operator separation required/.test(r?.reason ?? ''), JSON.stringify(r));
    check('O2 refused non-TTY record leaves the approval pending',
      statusOf(repo, prep.fingerprint) === 'pending', statusOf(repo, prep.fingerprint));
    rmSync(repo, { recursive: true, force: true });
  }

  {
    const repo = gitRepo();
    const prep = pending(repo);
    const env = { ...process.env };
    delete env.TNA_OPERATOR_APPROVAL;
    const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'would-deny.mjs'), '--record-approval', prep.fingerprint], {
      cwd: repo, env, encoding: 'utf8',
    });
    check('O3 piped CLI record-approval exits 1 with operator-separation refusal',
      r.status === 1 && /refused: operator separation required/.test(r.stderr ?? ''), JSON.stringify({ status: r.status, stdout: r.stdout, stderr: r.stderr }).slice(0, 500));
    check('O4 piped CLI refusal leaves the approval pending',
      statusOf(repo, prep.fingerprint) === 'pending', statusOf(repo, prep.fingerprint));
    rmSync(repo, { recursive: true, force: true });
  }

  {
    const repo = gitRepo();
    mkdirSync(join(repo, '.trust'), { recursive: true });
    writeFileSync(join(repo, '.trust', 'automation.json'), JSON.stringify({ version: 1, runs: [{ id: 'nightly' }] }));
    const prep = pending(repo);
    const r = wd.recordApprovalCli?.(prep.fingerprint, { cwd: repo, isTTY: false, env: {} });
    check('O5 pre-authorized unattended scope permits non-TTY recordApprovalCli', r?.ok === true, JSON.stringify(r));
    rmSync(repo, { recursive: true, force: true });
  }

  {
    const repo = gitRepo();
    const prep = pending(repo);
    const r = wd.recordApprovalCli?.(prep.fingerprint, { cwd: repo, isTTY: true, env: {} });
    check('O6 interactive TTY recordApprovalCli succeeds', r?.ok === true, JSON.stringify(r));
    rmSync(repo, { recursive: true, force: true });
  }

  {
    const { decideBefore } = await import(pathToFileURL(join(ROOT, 'scripts', 'tna-gate.mjs')).href);
    const repo = gitRepo();
    mkdirSync(join(repo, '.trust'), { recursive: true });
    writeFileSync(join(repo, '.trust', 'tna-gate-state.json'), JSON.stringify({ testPassFresh: true, updatedAt: new Date().toISOString() }));
    const prep = pending(repo);
    const v = decideBefore({ dir: repo, tool: 'bash', args: { command: 'git commit -m "wip"' } });
    check('O7 pending-approval denial teaches TNA-APPROVE, not agent self-record',
      !v.reason?.includes('--record-approval') && v.reason?.includes(`TNA-APPROVE ${prep.fingerprint}`), v.reason);
    rmSync(repo, { recursive: true, force: true });
  }
}

// ---- N. incident regression: inherited GIT_* must never redirect a fixture ----
// 2026-12-12: a fixture running under this repo's pre-commit hook inherited
// GIT_DIR/GIT_INDEX_FILE, wrote the fixture identity into the real config,
// staged into the real index, and committed the pending ticket work as
// "seed" on the live branch. The hermetic spawner is the fix; this pins it.
{
  const outer = gitRepo();
  const fixture = tmp();
  const hostileEnv = { ...process.env, GIT_DIR: join(outer, '.git'), GIT_WORK_TREE: outer, GIT_AUTHOR_NAME: 'fixture', GIT_AUTHOR_EMAIL: 'fixture@example.com' };
  gitSpawn(['init', '-q'], { cwd: fixture, env: hostileEnv });
  gitSpawn(['config', 'user.email', 't@t'], { cwd: fixture, env: hostileEnv });
  gitSpawn(['config', 'user.name', 't'], { cwd: fixture, env: hostileEnv });
  writeFileSync(join(fixture, 'seed.txt'), 'seed\n');
  gitSpawn(['add', 'seed.txt'], { cwd: fixture, env: hostileEnv });
  const commit = gitSpawn(['commit', '-q', '-m', 'seed'], { cwd: fixture, env: hostileEnv });
  check('N1 hermetic spawn commits inside the fixture even under a hostile GIT_DIR', commit.status === 0, JSON.stringify(commit.stderr ?? commit.error ?? null));
  const fixtureHead = spawnSync('git', ['-C', fixture, 'rev-parse', 'HEAD'], { encoding: 'utf8', env: { ...process.env } });
  const outerHead = spawnSync('git', ['-C', outer, 'rev-parse', 'HEAD'], { encoding: 'utf8', env: { ...process.env } });
  check('N2 the outer repo HEAD did not move', fixtureHead.stdout.trim() !== outerHead.stdout.trim() && fixtureHead.stdout.trim().length === 40, JSON.stringify({ fixtureHead: fixtureHead.stdout, outerHead: outerHead.stdout }));
  const outerEmail = spawnSync('git', ['-C', outer, 'config', '--local', 'user.email'], { encoding: 'utf8', env: { ...process.env } });
  check('N3 the fixture identity never lands in the outer config', !String(outerEmail.stdout).includes('t@t'), outerEmail.stdout);
  rmSync(outer, { recursive: true, force: true });
  rmSync(fixture, { recursive: true, force: true });
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
