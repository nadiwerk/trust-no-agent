#!/usr/bin/env node
/**
 * Fail-first witness for cross-adapter taxonomy parity (commit-signoff
 * hardening, ticket 02 / CS16).
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * The canonical gate and the pi/omp/dsh adapters are self-contained copies of
 * the same classification grammar — a copy that lags is a copy that silently
 * allows what the canonical gate refuses (measured 2026-11-03, the reason the
 * N1 corpus exists). CS16 widens the requirement: all four enforcement
 * surfaces must produce the SAME allow/deny truth table for the SAME
 * fixtures. The fixtures are the shared corpus, so the comparison cannot
 * drift — a case exists once and grades every surface.
 *
 * Two seams, both the surfaces' real ones:
 *   - commands: each adapter's exported classifyCommand vs the canonical
 *     matchesAnyCommand, compared as booleans (gated or not);
 *   - write tools: each adapter's real event wiring (pi/omp tool_call, dsh
 *     tools/pre-execute) — a write into a shared root must block everywhere.
 *
 * Zero dependencies. Run: node scripts/action-taxonomy-parity.test.mjs
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { TAXONOMY_CORPUS, TAXONOMY_TOOL_CASES } from './test-fixtures/action-corpus.mjs';
import { probeTypeScriptSupport, exitSuiteInconclusive } from './test-fixtures/ts-capability.mjs';

// Whole-suite TypeScript-adapter dependency (v1.1.3 T05): every check here
// keys off the pi/omp .ts adapters, so an incapable runtime is inconclusive
// for the suite as a whole — never a raw ERR_UNKNOWN_FILE_EXTENSION crash,
// never vacuous green. Measured pre-fix on node20.20.2: exit 1 at load.
if (!probeTypeScriptSupport()) exitSuiteInconclusive('action-taxonomy-parity');

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

const { matchesAnyCommand } = await import(pathToFileURL(join(ROOT, 'scripts', 'action-gate.mjs')).href);

const adapters = {};
for (const name of ['pi', 'omp']) {
  adapters[name] = await import(pathToFileURL(join(ROOT, 'veto-hooks', name, 'tna-veto.ts')).href);
}
adapters.dsh = await import(pathToFileURL(join(ROOT, 'veto-hooks', 'dsh', 'tna-veto.mjs')).href);

// ---- P1. Command truth-table parity across all four surfaces ----
{
  const drift = [];
  for (const { c, hit, why } of TAXONOMY_CORPUS) {
    const canonical = matchesAnyCommand(c) !== null;
    for (const name of ['pi', 'omp', 'dsh']) {
      const adapter = adapters[name].classifyCommand(c).irreversible;
      if (adapter !== canonical) {
        drift.push(`${JSON.stringify(c)} (${why}): ${name}=${adapter} canonical=${canonical}`);
      }
    }
    // The corpus label itself must agree with the canonical boolean — a
    // fixture that expects open while the canonical gate closes is a corpus
    // bug, and it must fail here rather than certify nothing.
    const expected = hit !== null;
    if (canonical !== expected) {
      drift.push(`${JSON.stringify(c)} (${why}): corpus expects ${expected} but canonical=${canonical}`);
    }
  }
  check(`P1 all four surfaces agree on ${TAXONOMY_CORPUS.length} corpus commands`,
    drift.length === 0, drift.slice(0, 8).join(' | '));
}

// ---- P2. Write-tool parity through the real event wiring ----

/** pi/omp harness double, same shape the runtime exposes. */
function makePiHarness() {
  const handlers = new Map();
  const pi = {
    on(event, handler) { handlers.set(event, handler); return () => handlers.delete(event); },
  };
  return {
    pi,
    async call(event, payload, ctx) {
      const handler = handlers.get(event);
      return handler === undefined ? undefined : handler(payload, ctx);
    },
  };
}

/** dsh harness double: waterfall listeners, same shape harness-general pins. */
function makeDshHarness(dir) {
  const listeners = new Map();
  const ctx = {
    on(e, h) { const l = listeners.get(e) ?? []; l.push(h); listeners.set(e, l); return () => {}; },
    get(s) {
      return s === 'workingDirectory'
        ? { ensure: async (a) => { if (!a?.session) throw new Error('no agent'); return dir; }, get: (sess) => (sess ? dir : undefined) }
        : undefined;
    },
  };
  return {
    ctx,
    listeners,
    async preExecute(name, args) {
      const agent = { session: { id: 'fixture' } };
      const list = listeners.get('tools/pre-execute') ?? [];
      let i = 0;
      const next = async () => (i >= list.length ? { kind: 'allow' } : list[i++]({ name, agent, arguments: args }, next));
      return next();
    },
  };
}

{
  const dir = mkdtempSync(join(tmpdir(), 'tna-parity-p2-'));
  const rows = [];
  for (const name of ['pi', 'omp']) {
    const h = makePiHarness();
    adapters[name].default(h.pi);
    for (const { tool, args, hit, why } of TAXONOMY_TOOL_CASES) {
      const input = { path: args.filePath, content: 'x' };
      const v = await h.call('tool_call', { toolName: tool, input }, { cwd: dir });
      rows.push({ harness: name, tool, filePath: args.filePath, why, expected: hit !== null, blocked: v?.block === true });
    }
  }
  {
    const dsh = makeDshHarness(dir);
    adapters.dsh.apply(dsh.ctx);
    for (const { tool, args, hit, why } of TAXONOMY_TOOL_CASES) {
      const v = await dsh.preExecute(tool, { path: args.filePath, content: 'x' });
      rows.push({ harness: 'dsh', tool, filePath: args.filePath, why, expected: hit !== null, blocked: v?.kind === 'deny' || v?.block === true });
    }
  }
  const wrong = rows.filter((r) => r.blocked !== r.expected);
  check(`P2 write-tool shared-root parity across pi/omp/dsh on ${rows.length} cases`,
    wrong.length === 0,
    wrong.slice(0, 6).map((r) => `${r.harness} ${r.tool} ${r.filePath} (${r.why}): expected block=${r.expected}, got ${r.blocked}`).join(' | '));
  rmSync(dir, { recursive: true, force: true });
}

console.log(failures === 0 ? 'ALL PASS' : `${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
