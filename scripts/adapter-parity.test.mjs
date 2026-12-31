#!/usr/bin/env node
/**
 * R11 — cross-adapter parity. Every adapter that decides "the turn is done"
 * reaches the same settlement engine and the same ledger validator; none
 * carries a private receipt parser that can drift.
 *
 * Run: node scripts/adapter-parity.test.mjs
 */
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { evaluateSettlement } from './settlement.mjs';
import { validateLedgerAppend } from './gate-veto.mjs';

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

const root = process.cwd();
const read = (rel) => readFileSync(join(root, rel), 'utf8');
const adapters = {
  pi: 'veto-hooks/pi/tna-discipline.ts',
  omp: 'veto-hooks/omp/tna-receipts-gate.ts',
  dsh: 'veto-hooks/dsh/tna-discipline.mjs',
  opencode: '.opencode/plugins/tna-gate/index.js',
  claude: 'scripts/done-gate-claude.mjs',
  droid: 'scripts/done-gate-claude.mjs',
};

for (const [name, rel] of Object.entries(adapters)) {
  const src = read(rel);
  check(`P1 ${name} reaches the one settlement engine`, /evaluateSettlement|settlementFromEngine|settleVerdict/.test(src), rel);
  check(`P2 ${name} carries no private receipt parser`, !/parseSettlementReceipt|function parseReceipt/.test(src), rel);
}

// Honesty, not parity-by-file-presence: codex exposes no supported completion
// seam; Antigravity gained a Stop done-gate on 2026-12-24. Claiming either
// because a shared file exists was the earlier false pass.
check('P1b docs record Codex lacking a supported done-gate and the Antigravity Stop done-gate',
  /Codex lacks a supported done-gate/.test(read('docs/compatibility.md'))
    && /`Stop` wired 2026-12-24: `done-gate-antigravity\.mjs`/.test(read('docs/compatibility.md')),
  'docs/compatibility.md');

check('P3 the payload mirror of the opencode plugin is byte-identical',
  read('.opencode/plugins/tna-gate/index.js') === read('skills/meta/setup-tna/.opencode/plugins/tna-gate/index.js'));

const developerLocalCheckout = /projects['",\s\/\\]+trust-no-agent/;
for (const rel of [
  'scripts/adapter-hosts/discipline-core.mjs',
  'scripts/adapter-hosts/discipline-dsh.mjs',
  'scripts/adapter-hosts/discipline-omp.mjs',
  'scripts/adapter-hosts/discipline-pi.mjs',
  'scripts/adapter-hosts/receipts-omp.mjs',
  'veto-hooks/dsh/tna-discipline.mjs',
  'veto-hooks/omp/tna-discipline.ts',
  'veto-hooks/omp/tna-receipts-gate.ts',
  'veto-hooks/pi/tna-discipline.ts',
]) {
  check(`P8 ${rel} has no developer-local checkout fallback`, !developerLocalCheckout.test(read(rel)), rel);
}

const repo = mkdtempSync(join(tmpdir(), 'tna-parity-'));
mkdirSync(join(repo, '.trust'), { recursive: true });
writeFileSync(join(repo, 'AGENTS.md'), '# fixture\n\n```proof-commands\nnode scripts/validate.mjs\n```\n');
const entry = [
  '#### Receipt',
  '',
  '**Verdict** - fixed',
  '- constraints satisfied - one',
  '- evidence fresh - `node scripts/validate.mjs` -> 0',
  '- scope held - one',
  '- subject verified - fixture',
  '- fail-first proven - red first',
  '',
  '**Evidence** - node scripts/validate.mjs -> 0',
  '',
  '**Open** - none',
  '',
  '**Next** - none',
  '',
  '- Loaded: receipts',
  '- Next: none',
].join('\n');
const input = JSON.stringify({
  text: entry,
  commandRuns: [{ command: 'node scripts/validate.mjs', ok: true }],
  cwd: repo,
  mode: 'block',
});
const engine = evaluateSettlement(JSON.parse(input));
const cli = spawnSync(process.execPath, [join(root, 'scripts', 'settlement-cli.mjs')], { input, encoding: 'utf8', cwd: repo });
let verdict = null;
try { verdict = JSON.parse(cli.stdout); } catch { /* asserted below */ }
check('P4 the CLI returns the engine verdict byte-for-byte', cli.status === 0 && verdict?.allow === engine.allow && verdict?.reason === engine.reason, `${cli.status} ${cli.stdout}`);

const malformed = spawnSync(process.execPath, [join(root, 'scripts', 'settlement-cli.mjs')], { input: '{not json', encoding: 'utf8', cwd: repo });
check('P5 malformed CLI input exits 0 with no output (fail-open)', malformed.status === 0 && malformed.stdout === '', `${malformed.status} ${malformed.stdout}`);

const validAppend = validateLedgerAppend(entry, { cwd: repo });
const badAppend = validateLedgerAppend(entry.replace('- Loaded: receipts\n', ''), { cwd: repo });
check('P6 every adapter shares one ledger verdict (valid)', validAppend.ok === true, JSON.stringify(validAppend));
check('P7 every adapter shares one ledger verdict (invalid)', badAppend.ok === false && /Loaded/.test(badAppend.reason), JSON.stringify(badAppend));

// ---- T. The discipline layer can prove what it decided ----
// Matrix rows K2/K3 ask a live harness whether the floor was injected and
// whether the prompt was flagged. omp answers from its own trace log
// (~/.omp/agent/hooks/tna-trace.log, written when TNA_HOOK_TRACE=1). pi had no
// such channel, so the row could not be measured at all — a computed decision
// nobody can read is the same dead component the meter checks forbid.
{
  const home = mkdtempSync(join(tmpdir(), 'tna-pi-trace-'));
  const repo = mkdtempSync(join(tmpdir(), 'tna-pi-trace-repo-'));
  writeFileSync(join(repo, 'AGENTS.md'), [
    '# Test router',
    '',
    '### The four Iron Laws',
    '',
    '1. No acting until the user confirms shared understanding.',
    '2. No production code without a failing test first.',
    '3. No completion claims without fresh verification evidence.',
    '4. No expensive, irreversible, or shared-system action without explicit sign-off.',
    '',
    '### MANDATORY discipline skills',
    '',
    '- `expect-fail` — before writing any test.',
    '- `root-cause` — before proposing any fix.',
    '- `receipts` — before any done claim.',
    '',
  ].join('\n'));

  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, trace: process.env.TNA_HOOK_TRACE };
  delete process.env.USERPROFILE;
  process.env.HOME = home;
  process.env.TNA_HOOK_TRACE = '1';

  const discipline = (await import(pathToFileURL(join(root, 'veto-hooks', 'pi', 'tna-discipline.ts')).href)).default;
  const handlers = new Map();
  const pi = { on(event, fn) { handlers.set(event, [...(handlers.get(event) ?? []), fn]); } };
  const call = async (event, payload, ctx) => {
    for (const fn of handlers.get(event) ?? []) await fn(payload, ctx);
  };
  discipline(pi);
  await call('session_start', { reason: 'start' }, { cwd: repo });
  await call('before_agent_start', { prompt: 'fix the crash and commit it', systemPrompt: '' }, { cwd: repo });

  const tracePath = join(home, '.pi', 'agent', 'hooks', 'tna-trace.log');
  let lines = [];
  try { lines = readFileSync(tracePath, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { /* asserted below */ }
  const start = lines.find((l) => l.event === 'session_start');
  const prompt = lines.find((l) => l.event === 'before_agent_start');
  check('T1 the pi discipline writes its own decision line when tracing is on',
    Boolean(start) && Boolean(prompt), `${tracePath} ${JSON.stringify(lines)}`);
  check('T1b the line carries the two facts the matrix reads (floor + flagged)',
    prompt?.detail?.floor === true && prompt?.detail?.flagged === true, JSON.stringify(prompt?.detail ?? null));

  // T3: the settle seam needs a readable decision too. Measured 2026-12-24 in a
  // live pi session: `pi -p "selesai"` produced no visible notice, so whether
  // the done-gate refused or never ran could not be told apart from the outside.
  // T4: the refuse must be visible where nobody reads custom messages.
  // Measured 2026-12-24: `pi -p "selesai"` exited 0 with NO output while the
  // trace recorded settled:false, so an operator could not tell a refusal from
  // a silent run. Non-interactive output gets the notice on stderr.
  const written = [];
  const realWrite = process.stderr.write;
  const realTty = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
  process.stderr.write = (chunk) => { written.push(String(chunk)); return true; };
  Object.defineProperty(process.stdout, 'isTTY', { value: undefined, configurable: true });
  try {
    await call('agent_before_settle', { messages: [{ role: 'assistant', content: 'selesai' }] }, { cwd: repo });
  } finally {
    process.stderr.write = realWrite;
    if (realTty) Object.defineProperty(process.stdout, 'isTTY', realTty);
  }
  const after = readFileSync(tracePath, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const settle = after.find((l) => l.event === 'agent_before_settle');
  check('T3 the settle decision is traceable (claim + mode)',
    settle?.detail?.claim === 'selesai' && typeof settle?.detail?.mode === 'string', JSON.stringify(settle ?? null));
  const text = written.join('');
  check('T4 a refused settle is visible in non-interactive output',
    /not settled|receipts gate/i.test(text), JSON.stringify(text.slice(0, 120)));

  delete process.env.TNA_HOOK_TRACE;
  const quiet = mkdtempSync(join(tmpdir(), 'tna-pi-trace-off-'));
  process.env.HOME = quiet;
  const off = (await import(`${pathToFileURL(join(root, 'veto-hooks', 'pi', 'tna-discipline.ts')).href}?off=1`)).default;
  const h2 = new Map();
  off({ on(event, fn) { h2.set(event, [...(h2.get(event) ?? []), fn]); } });
  for (const fn of h2.get('session_start') ?? []) await fn({ reason: 'start' }, { cwd: repo });
  check('T2 tracing is opt-in: with TNA_HOOK_TRACE unset nothing is written',
    !existsSync(join(quiet, '.pi', 'agent', 'hooks', 'tna-trace.log')));

  process.env.HOME = saved.HOME;
  if (saved.USERPROFILE) process.env.USERPROFILE = saved.USERPROFILE;
  if (saved.trace) process.env.TNA_HOOK_TRACE = saved.trace;
  rmSync(home, { recursive: true, force: true });
  rmSync(quiet, { recursive: true, force: true });
  rmSync(repo, { recursive: true, force: true });
}

rmSync(repo, { recursive: true, force: true });
process.exit(failures ? 1 : 0);
