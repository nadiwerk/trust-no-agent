#!/usr/bin/env node
/**
 * Fail-first test: OpenCode-backed improvements over Claude Code (2026-11-17).
 *
 * 1. restore: Claude restores a missing file from a snapshot that may be older
 *    than HEAD. OpenCode prefers HEAD (authoritative) and audits EVERY verdict.
 * 2. /output-trim: Claude has on/off only. OpenCode adds `status` reading the real
 *    savings stats — an extra capability, not just parity.
 *
 * Run: node scripts/tna-better-v2.test.mjs (exit 0 = green)
 */
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';

const plug = (n) => new URL(`../.opencode/plugins/tna-gate/${n}`, import.meta.url);
let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

const mod = await import(plug('restore-guard.mjs')).catch(() => null);
check('R0 restore-guard module exports restorePlan', !!mod && typeof mod.restorePlan === 'function');
if (mod && typeof mod.restorePlan === 'function') {
  const p1 = mod.restorePlan({ disk: null, head: 'HEAD content', snapshot: 'old snapshot' });
  check('R1 missing file is restored from HEAD, not a stale snapshot', p1.action === 'restored' && p1.content === 'HEAD content' && p1.target === 'disk', JSON.stringify(p1));
  const p2 = mod.restorePlan({ disk: null, head: null, snapshot: 'snapshot' });
  check('R2 snapshot is the fallback when HEAD is unavailable', p2.content === 'snapshot' && p2.target === 'disk', JSON.stringify(p2));
  const p3 = mod.restorePlan({ disk: 'wip', head: 'committed', snapshot: 'committed' });
  check('R3 dirty disk is never written', p3.action === 'warn' && p3.content === null, JSON.stringify(p3));
  const p4 = mod.restorePlan({ disk: 'fresh', head: 'fresh', snapshot: 'stale' });
  check('R4 stale snapshot is refreshed from disk', p4.action === 'refreshed' && p4.content === 'fresh' && p4.target === 'snapshot', JSON.stringify(p4));
}

// Integration on the stable line (F9 port, 2026-12-15): session.created fires
// through the plugin's event hook — but the restore guard is deliberately
// LOG-ONLY in the port (an auto-write over possibly-dirty WIP is irreversible;
// a real revert is one git command away). The auto-restore expectation of the
// beta era is RETIRED, not ported: what remains pinnable is the audit artifact.
const { default: plugin } = await import(plug('index.js'));
{
  const dir = mkdtempSync(join(tmpdir(), 'tna-restore-git-'));
  mkdirSync(join(dir, '.trust', 'keep'), { recursive: true });
  writeFileSync(join(dir, '.trust', 'keep', 'AGENTS.md'), 'snapshot bytes\n');
  const hooks = await plugin.server({ directory: dir, worktree: dir });
  await hooks.event({ event: { type: 'session.created', properties: { sessionID: 'ses_restore_git' } } });
  const logPath = join(dir, '.trust', 'tna-gate-log.jsonl');
  let audit = '';
  try { audit = readFileSync(logPath, 'utf8'); } catch {}
  check('R5 stable: restore-needed pairs are audited at session start (log-only by design)',
    /opencode-stable-restore/.test(audit), audit.slice(-200));
}

// Command registration: RETIRED on the stable line (F9 port) — opencode
// 1.19.x exposes no command-registration seam in the plugin Hooks, so
// /output-trim cannot exist there. The compression itself still applies in
// tool.execute.after (pinned by the output-trim module suites); the toggle
// flag file is read the same way. Documented in the port header + fixlist.

console.log(failures === 0 ? 'ALL GREEN' : `${failures} FAILURE(S)`);
