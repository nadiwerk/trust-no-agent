#!/usr/bin/env node
/**
 * Fail-first test for the opencode done-gate (Gap 2: completion claim with no
 * verifying tool call in the turn).
 *
 * Canonical classifier: ~/.omo/agent/hooks/done-receipt-gate.mjs (senpi Stop
 * hook, CLAIM_PATTERNS + toolsUsedThisTurn). The opencode port keeps the SAME
 * claim table and the same turn boundary — the adapter changes only WHERE the
 * events come from: opencode V2 has no Stop hook, so the plugin subscribes to
 * `session.idle` on the server event stream and flags (not blocks — the
 * session is already idle; the router's done-gate layer is "flagged").
 *
 * Fixtures use the message shape MEASURED live 2026-11-15 via
 * `opencode api session.message.list --param sessionID=...`:
 *   user      -> { type: 'user', text: '...' }
 *   assistant -> { type: 'assistant', content: [ {type:'text', text}, {type:'tool', name, state:{status}} ] }
 * Expected verdicts are hand-written literals, never read from the code.
 *
 * Run: node scripts/tna-done-gate-v2.test.mjs   (exit 0 = green)
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const pluginUrl = new URL('../.opencode/plugins/tna-gate/index.js', import.meta.url);

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

const user = (text) => ({ type: 'user', text });
const toolPart = (name) => ({ type: 'tool', name, state: { status: 'completed' } });
const textPart = (text) => ({ type: 'text', text });

// --- unit: doneGateVerdict -------------------------------------------------
const { doneGateVerdict } = await import(new URL('../.opencode/plugins/tna-gate/done-gate.mjs', import.meta.url)).catch(() => ({ doneGateVerdict: null }));

check('done-gate module exists', typeof doneGateVerdict === 'function', 'import failed — module not written yet');

if (typeof doneGateVerdict === 'function') {
  // 1. Claim, no tool call this turn -> flagged.
  const v1 = doneGateVerdict([
    user('perbaiki bug login'),
    { type: 'assistant', content: [textPart('Sudah diperbaiki, selesai.')] },
  ]);
  check('claim without tool call is flagged', v1.claim !== null && v1.evidence === false, JSON.stringify(v1));

  // 2. Claim WITH a tool call this turn -> not flagged.
  const v2 = doneGateVerdict([
    user('perbaiki bug login'),
    { type: 'assistant', content: [toolPart('shell'), textPart('Fixed and verified.')] },
  ]);
  check('claim with a shell tool call this turn is not flagged', v2.claim !== null && v2.evidence === true, JSON.stringify(v2));

  // 3. Plain question, no claim -> nothing.
  const v3 = doneGateVerdict([
    user('boleh dijelaskan?'),
    { type: 'assistant', content: [textPart('Boleh — jalur komunikasinya begini...')] },
  ]);
  check('benign prose produces no claim', v3.claim === null, JSON.stringify(v3));

  // 4. Tool call in an EARLIER turn does not count as this turn's evidence.
  const v4 = doneGateVerdict([
    user('tugas pertama'),
    { type: 'assistant', content: [toolPart('shell'), textPart('run 1 ok')] },
    user('lanjutkan'),
    { type: 'assistant', content: [textPart('Done, semua beres.')] },
  ]);
  check('evidence from a previous turn does not cover this claim', v4.claim !== null && v4.evidence === false, JSON.stringify(v4));

  // 5. Empty/shapeless input is safe.
  const v5a = doneGateVerdict([]);
  const v5b = doneGateVerdict(null);
  check('empty input yields no claim, no throw', v5a.claim === null && v5b.claim === null, JSON.stringify([v5a, v5b]));

  // 6b. The measured end-of-turn event on service 2.2.6 (session.idle is never
  //     emitted there) must trigger the same flag.
  const v6b = doneGateVerdict([
    user('perbaiki bug login'),
    { type: 'assistant', content: [textPart('Sudah diperbaiki, selesai.')] },
  ]);
  check('claim without tool call is flagged (verdict basis for the execution.succeeded trigger)', v6b.claim !== null && v6b.evidence === false, JSON.stringify(v6b));
  const v6 = doneGateVerdict([
    { type: 'system' }, { type: 'idle' }, { type: 'agent-switched' },
    user('selesaikan'),
    { type: 'assistant', content: [textPart('Selesai.')] },
  ]);
  check('non-conversation message kinds are skipped', v6.claim !== null && v6.evidence === false, JSON.stringify(v6));
}

// --- integration: plugin wiring on the stable seam (F9 port, 2026-12-15) ----
// Mechanism: assistant prose is snapshotted through
// experimental.chat.messages.transform (the full message list rides every
// model call on the stable line); session.idle events evaluate the snapshot.
try {
  const mod = await import(pluginUrl);
  const plugin = mod.default;

  const { mkdtempSync } = await import('node:fs');
  const osModI = await import('node:os');
  const projDir = mkdtempSync(join(osModI.tmpdir(), 'tna-donegate-int-'));

  const hooks = await plugin.server({ directory: projDir, worktree: projDir });
  check('plugin exposes the messages transform seam', typeof hooks['experimental.chat.messages.transform'] === 'function');
  check('plugin exposes the lifecycle event hook', typeof hooks.event === 'function');

  // Feed snapshots per session, then fire the idle events.
  const feed = async (sid, convo) => {
    const messages = convo.map((m) => ({
      info: { role: m.type, sessionID: sid },
      parts: (m.content ?? []).map((pt) => ({ ...pt })),
    }));
    await hooks['experimental.chat.messages.transform']({}, { messages });
  };
  await feed('ses_claim', [
    user('perbaiki'),
    { type: 'assistant', content: [textPart('Sudah selesai.')] },
  ]);
  await feed('ses_evidence', [
    user('perbaiki'),
    { type: 'assistant', content: [toolPart('shell'), textPart('Selesai.')] },
  ]);
  await feed('ses_claim2', [
    user('perbaiki'),
    { type: 'assistant', content: [textPart('Beres, sudah jadi.')] },
  ]);

  for (const ev of [
    { type: 'session.idle', properties: { sessionID: 'ses_claim' } },
    { type: 'session.idle', properties: { sessionID: 'ses_evidence' } },
    { type: 'session.idle', properties: {} }, // shapeless -> ignored, no throw
    { type: 'session.execution.succeeded', properties: { sessionID: 'ses_claim2' } },
  ]) {
    await hooks.event({ event: ev });
  }

  // Flags persist through the FS-backed store (stable plugins write FS
  // in-process — the vanish finding belonged to the beta build).
  const { readFileSync: rfI, existsSync: exI } = await import('node:fs');
  const logPathI = join(projDir, '.trust', 'tna-gate-log.jsonl');
  const entries = exI(logPathI) ? rfI(logPathI, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  const flagged = entries.filter((e) => e && e.harness === 'opencode-stable-donegate');
  check('claim session is flagged in the veto log', flagged.some((e) => String(e.command).includes('ses_claim') || String(e.command).includes('selesai')), JSON.stringify(entries));
  check('execution.succeeded claim session is also flagged', flagged.some((e) => String(e.command).includes('ses_claim2')), JSON.stringify(entries));
  check('evidence session is NOT flagged', !flagged.some((e) => String(e.command).includes('ses_evidence')), JSON.stringify(entries));
  check('shapeless idle event did not throw or log', flagged.length <= 2, JSON.stringify(flagged.length));
} catch (e) {
  check('plugin integration importable and drivable', false, String(e));
}

// --- integration: FS mirror of the done-gate flag ---------------------------
// On the stable line the flag lands in the project's .trust/tna-gate-log.jsonl
// directly — the FS copy IS the primary artifact (in-process writes persist).
try {
  const { mkdtempSync, existsSync: ex, readFileSync: rf } = await import('node:fs');
  const osMod = await import('node:os');
  const plugMod = await import(new URL('../.opencode/plugins/tna-gate/index.js', import.meta.url).href);
  const plugin = plugMod.default;

  const projDir = mkdtempSync(join(osMod.tmpdir(), 'tna-donegate-fs-'));
  const hooks2 = await plugin.server({ directory: projDir, worktree: projDir });
  await hooks2['experimental.chat.messages.transform']({}, {
    messages: [
      { info: { role: 'user', sessionID: 'ses_fs' }, parts: [{ type: 'text', text: 'perbaiki' }] },
      { info: { role: 'assistant', sessionID: 'ses_fs' }, parts: [{ type: 'text', text: 'Sudah selesai, beres.' }] },
    ],
  });
  await hooks2.event({ event: { type: 'session.idle', properties: { sessionID: 'ses_fs' } } });

  const logPath = join(projDir, '.trust', 'tna-gate-log.jsonl');
  check('done-gate flag is mirrored to the project FS log', ex(logPath), 'no .trust/tna-gate-log.jsonl written');
  if (ex(logPath)) {
    const entries = rf(logPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const flag = entries.find((e) => e.harness === 'opencode-stable-donegate');
    check('FS mirror carries the done-gate harness tag', !!flag && String(flag.command).includes('ses_fs'), JSON.stringify(entries));
  }
} catch (e) {
  check('FS mirror integration drivable', false, String(e));
}

console.log(failures === 0 ? 'ALL GREEN' : `${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
