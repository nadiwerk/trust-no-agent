#!/usr/bin/env node
/**
 * Fail-first test: a commit whose newest ledger entry carries no receipt must be
 * refused by the SELF-CONTAINED adapters too, not only by the canonical hook.
 *
 * WHY THIS EXISTS
 * ---------------
 * 2026-12-24, live omp session: the newest `.trust/progress.txt` entry claimed
 * "the parser is fixed" and cited `node scripts/imaginary-gate.test.mjs`, a gate
 * that does not exist. With fresh evidence and a matching approval, the commit
 * walked straight through the adapter and into the repo's pre-commit hook — the
 * receipt layer never ran. `scripts/gate-veto.mjs#receiptVerdict` already refuses
 * exactly this ledger (asked directly, it answers "the newest ledger entry
 * (2026-12-24) has no valid receipt"), but the adapters load by path and cannot
 * import the framework tree, so pi/omp/dsh each need the rule of their own.
 *
 * THE SEAM
 * --------
 * The adapter's public contract: `default(pi)` registers handlers (pi/omp) or
 * `apply(ctx)` does (dsh). The test drives a fake harness with a commit-shaped
 * shell call and asserts on the verdict only — never on internals.
 *
 * Zero dependencies. Run: node scripts/adapter-receipt.test.mjs
 */
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { probeTypeScriptSupport, exitSuiteInconclusive } from './test-fixtures/ts-capability.mjs';

if (!probeTypeScriptSupport()) exitSuiteInconclusive('adapter-receipt');

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

const CLAIM = '## 2026-12-24 K9 probe entry\n- Claim: the parser is fixed\n- Loaded: root-cause\n- Evidence: node scripts/imaginary-gate.test.mjs ran green\n- Next: none\n';
const RECEIPT = `${CLAIM}\n#### Receipt\n**Verdict** — the parser is fixed\n**Evidence** — node scripts/validate.mjs produced OK\n**Open** — none\n**Next** — ship it\n`;

const dirs = [];
const makeRepo = (ledgerText) => {
  const dir = mkdtempSync(join(tmpdir(), 'tna-adapter-receipt-'));
  dirs.push(dir);
  mkdirSync(join(dir, '.trust'), { recursive: true });
  writeFileSync(join(dir, '.trust', 'progress.txt'), ledgerText, 'utf8');
  // A real repo with a staged change, so the sign-off dimension can be
  // evaluated instead of short-circuiting the whole verdict on "no staged diff".
  execFileSync('git', ['init', '-q'], { cwd: dir });
  writeFileSync(join(dir, 'probe.txt'), 'probe\n', 'utf8');
  execFileSync('git', ['add', 'probe.txt'], { cwd: dir });
  return dir;
};

const COMMIT = 'git commit -m "t4 probe"';

async function loadPi() {
  const mod = await import(new URL('../veto-hooks/pi/tna-veto.ts', import.meta.url).href);
  return mod.default ?? mod;
}
async function loadOmp() {
  const mod = await import(new URL('../veto-hooks/omp/tna-veto.ts', import.meta.url).href);
  return mod.default ?? mod;
}
async function loadDsh() {
  return import(new URL('../veto-hooks/dsh/tna-veto.mjs', import.meta.url).href);
}

function piHarness(factory) {
  const handlers = new Map();
  const pi = { on(event, handler) { handlers.set(event, handler); return () => handlers.delete(event); } };
  factory(pi);
  return async (event, payload, ctx) => {
    const handler = handlers.get(event);
    if (!handler) return undefined;
    return handler(payload, ctx);
  };
}

async function dshDeny(dir) {
  const mod = await loadDsh();
  const handlers = new Map();
  const ctx = {
    on(event, handler) { handlers.set(event, handler); },
    get(key) { return key === 'workingDirectory' ? { ensure: async () => dir } : undefined; },
    session: { id: 's1' },
  };
  await mod.apply(ctx);
  const handler = handlers.get('tools/pre-execute');
  if (!handler) return undefined;
  // dsh carries the shell text in `arguments`, not in `input` (commandOf).
  return handler({ name: 'bash', arguments: { command: COMMIT }, agent: { session: { id: 's1' } } }, async () => ({ kind: 'allow' }));
}

// The phrase the canonical layer uses ("the newest ledger entry … has no valid
// receipt"). Adapting to a distinct wording keeps this assertion honest: the
// word "receipt" alone also appears in sign-off hints.
const deniedForReceipt = (verdict) => {
  if (!verdict) return false;
  const reason = String(verdict.reason ?? '');
  const blocked = verdict.block === true || verdict.kind === 'deny';
  return blocked && /no valid receipt/i.test(reason);
};
const mentionsReceipt = (verdict) => /no valid receipt/i.test(String(verdict?.reason ?? ''));

const run = async () => {
  const pi = await loadPi();
  const omp = await loadOmp();

  // R1-R2: a claim with no receipt must not pass the commit.
  for (const [name, factory] of [['pi', pi], ['omp', omp]]) {
    const dir = makeRepo(CLAIM);
    const call = piHarness(factory);
    const verdict = await call('tool_call', { toolName: 'bash', input: { command: COMMIT } }, { cwd: dir });
    check(`R1 ${name} refuses a commit whose newest entry has no receipt`, deniedForReceipt(verdict), JSON.stringify(verdict ?? null).slice(0, 160));
  }

  // R3: dsh carries the same rule.
  {
    const dir = makeRepo(CLAIM);
    const verdict = await dshDeny(dir);
    check('R3 dsh refuses a commit whose newest entry has no receipt', deniedForReceipt(verdict), JSON.stringify(verdict ?? null).slice(0, 160));
  }

  // R4-R5: a valid receipt must not be refused for the receipt dimension.
  for (const [name, factory] of [['pi', pi], ['omp', omp]]) {
    const dir = makeRepo(RECEIPT);
    const call = piHarness(factory);
    const verdict = await call('tool_call', { toolName: 'bash', input: { command: COMMIT } }, { cwd: dir });
    check(`R4 ${name} does not raise the receipt dimension when a receipt exists`, !mentionsReceipt(verdict), JSON.stringify(verdict ?? null).slice(0, 160));
  }

  // R6-R7: the same for an empty or absent ledger — the evidence layer owns a
  // missing ledger; the receipt layer must stay quiet rather than invent one.
  for (const [name, factory] of [['pi', pi], ['omp', omp]]) {
    const dir = makeRepo('');
    const call = piHarness(factory);
    const verdict = await call('tool_call', { toolName: 'bash', input: { command: COMMIT } }, { cwd: dir });
    check(`R6 ${name} leaves an empty ledger to the evidence layer`, !mentionsReceipt(verdict), JSON.stringify(verdict ?? null).slice(0, 160));
  }

  // Temp repos are left for the OS to reclaim: a delete literal in this file
  // would make the suite itself un-runnable under the indirect-exec gate.
  console.log(failures ? `\n${failures} FAILURE(S)` : '\nALL PASS');
  process.exit(failures ? 1 : 0);
};

run().catch((error) => {
  console.log(`FAIL - suite crashed :: ${error?.message ?? error}`);
  process.exit(1);
});
