/**
 * output-trim.test.mjs — fail-first seam tests for scripts/output-trim.mjs.
 * Pure seams: scrub/compress/transform/toolAllowed/dedup markers; plus an
 * end-to-end stdin→stdout run of the real hook against a fixture payload.
 */
import { transform, trimText, rewritePreToolUse, compress, scrub, toolAllowed, extractText, rebuildResponse, duplicateMarker, THRESHOLDS } from './output-trim.mjs';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

const dir = mkdtempSync(join(tmpdir(), 'output-trim-'));
mkdirSync(join(dir, '.trust'), { recursive: true });
const stateDir = join(dir, '.trust');
const BIG = Array.from({ length: 500 }, (_, i) => `line ${i}`).join('\n');

// ---- A. Allowlist invariants ----
check('A1 Bash/exec output is trimmable', toolAllowed('Bash') && toolAllowed('exec'));
check('A2 Read/Edit/Write family is never trimmable',
  !toolAllowed('Read') && !toolAllowed('edit') && !toolAllowed('write') && !toolAllowed('view'));
{
  process.env.OUTPUT_TRIM_TOOLS = 'read,edit,Bash';
  const r = !toolAllowed('read') && toolAllowed('Bash');
  delete process.env.OUTPUT_TRIM_TOOLS;
  check('A3 allowlist override cannot unlock the read/write family', r);
}
{
  process.env.OUTPUT_TRIM_TOOLS = 'notebook_write';
  const envAllowed = toolAllowed('notebook_write');
  delete process.env.OUTPUT_TRIM_TOOLS;
  check('A4 notebook_write is never trimmable, even via allowlist override',
    !toolAllowed('notebook_write', ['notebook_write']) && !envAllowed);
}

// ---- B. Scrub tier ----
{
  const noisy = Array.from({ length: 10 }, (_, i) => `ok ${i + 1} test passed`).join('\n') +
    '\nreal error: boom\n' + 'tail line';
  const out = scrub(noisy);
  check('B1 passing-run collapses with marker', out.includes('more passing/progress lines'));
  check('B2 the error line survives the collapse', out.includes('real error: boom'));
}
{
  const dup = 'same line\n'.repeat(8) + 'end';
  const out = scrub(dup);
  check('B3 identical-line run collapses once', out.includes('line repeated 8×'));
}

// ---- C. Elision: head+tail+salvage, spill written ----
{
  const middle = Array.from({ length: 400 }, (_, i) => `filler ${i}`).join('\n') +
    '\nnpm ERR! Command failed with exit code 1\n' +
    Array.from({ length: 40 }, (_, i) => `tail ${i}`).join('\n');
  const big = 'head context line\n' + middle;
  const out = compress(big, THRESHOLDS, join(stateDir, 'x.txt'));
  check('C1 head kept', out.startsWith('head context line'));
  check('C2 tail kept', out.includes('tail 39'));
  check('C3 error line salvaged from the middle', out.includes('npm ERR!'));
  check('C4 marker names the elision + spill path', out.includes('elided') && out.includes('grep it'));
  check('C5 smaller than original', out.length < big.length);
}

// ---- D. transform: small output untouched, big output trimmed + spilled ----
{
  check('D1 under-SCRUB_MIN output is untouched', transform('tiny', THRESHOLDS, 'Bash', stateDir) === null);
  const big = BIG + '\n' + 'x'.repeat(9000);
  const out = transform(big, THRESHOLDS, 'Bash', stateDir);
  check('D2 big output is transformed', typeof out === 'string' && out.length < big.length);
  check('D3 spill file written under .trust', existsSync(join(stateDir, 'output-trim-spill')));
}

// ---- E. extractText / rebuildResponse shapes ----
{
  check('E1 object response extracts stdout+stderr',
    extractText({ stdout: 'a', stderr: 'b' }) === 'a\nb');
  const rebuilt = rebuildResponse({ stdout: 'a', stderr: 'b' }, 'T');
  check('E2 rebuilt keeps object shape, folds stderr',
    rebuilt.stdout === 'T' && rebuilt.stderr === '');
  check('E3 unrecognized shape returns null (skip, never guess)',
    rebuildResponse([{ type: 'x' }], 'T') === null);
}

// ---- F. Dedup marker ----
{
  const m = duplicateMarker('Bash', 'a\nb\nc');
  check('F1 dedup marker names the tool + size', m.includes('Bash') && m.includes('byte-identical'));
}

// ---- G. End-to-end: real hook, real stdin payload ----
{
  const payload = {
    hookEventName: 'PostToolUse', tool_name: 'Bash', cwd: dir,
    session_id: 's1',
    tool_response: { stdout: BIG + '\n' + 'y'.repeat(9000), stderr: '' },
  };
  const run = () => spawnSync('node', [join(process.cwd(), 'scripts', 'output-trim.mjs')], {
    input: JSON.stringify(payload), encoding: 'utf8',
  });
  const r1 = run();
  const out1 = JSON.parse(r1.stdout || '{}');
  check('G1 oversized Bash output emits updatedToolOutput',
    out1?.hookSpecificOutput?.updatedToolOutput?.stdout?.length <
      payload.tool_response.stdout.length, `out=${r1.stdout.slice(0, 160)}`);
  check('G1b stats ledger written', existsSync(join(stateDir, 'output-trim-stats.json')));
  const r2 = run();
  const out2 = JSON.parse(r2.stdout || '{}');
  check('G2 identical repeat emits the dedup marker',
    String(out2?.hookSpecificOutput?.updatedToolOutput?.stdout || '').includes('byte-identical'),
    `out=${r2.stdout.slice(0, 160)}`);
}
{
  // Read-tool payload: never compressed
  const r = spawnSync('node', [join(process.cwd(), 'scripts', 'output-trim.mjs')], {
    input: JSON.stringify({ tool_name: 'Read', cwd: dir, session_id: 's1',
      tool_response: { stdout: BIG + '\n' + 'z'.repeat(9000) } }),
    encoding: 'utf8',
  });
  check('G3 Read payload passes through untouched', r.stdout.trim() === '');
}
{
  // Malformed stdin fails open
  const r = spawnSync('node', [join(process.cwd(), 'scripts', 'output-trim.mjs')], {
    input: 'not json', encoding: 'utf8' });
  check('G4 malformed payload fails open', r.status === 0 && r.stdout.trim() === '');
}
{
  // Kill switch honored
  const r = spawnSync('node', [join(process.cwd(), 'scripts', 'output-trim.mjs')], {
    env: { ...process.env, OUTPUT_TRIM: '0' },
    input: JSON.stringify({ tool_name: 'Bash', cwd: dir, session_id: 's2',
      tool_response: { stdout: BIG + '\n' + 'z'.repeat(9000) } }),
    encoding: 'utf8',
  });
  check('G5 OUTPUT_TRIM=0 disables compression', r.stdout.trim() === '');
}
{
  // The shipped Claude manifest must wire the compressor, not just ship the bytes.
  const manifest = JSON.parse(readFileSync(join(process.cwd(), 'plugin', 'hooks', 'hooks.json'), 'utf8'));
  const post = manifest.hooks?.PostToolUse ?? [];
  const matched = (tool) => post
    .filter((g) => {
      const m = g.matcher;
      if (m === undefined || m === null || m === '' || m === '*') return true;
      try { return new RegExp(`^(?:${m})$`).test(tool); } catch { return false; }
    })
    .flatMap((g) => (g.hooks ?? []).map((h) => String(h.command ?? '')));
  check('G6 Claude PostToolUse wires output-trim for shell output', matched('Bash').some((c) => /output-trim\.mjs"$/.test(c)));
  check('G6b Claude PostToolUse never spawns output-trim for Read', !matched('Read').some((c) => /output-trim\.mjs/.test(c)));
  const codex = JSON.parse(readFileSync(join(process.cwd(), 'plugin', 'hooks', 'codex.hooks.json'), 'utf8'));
  const codexPre = (codex.hooks?.PreToolUse ?? []).flatMap((g) => (g.hooks ?? []).map((h) => String(h.command ?? '')));
  check('G6c Codex PreToolUse wires output-trim for shell output', codexPre.some((c) => /output-trim\.mjs"$/.test(c)));
  const droid = JSON.parse(readFileSync(join(process.cwd(), 'plugin', 'hooks', 'droid.hooks.json'), 'utf8'));
  const droidPre = (droid.PreToolUse ?? []).flatMap((g) => (g.hooks ?? []).map((h) => String(h.command ?? '')));
  check('G6d Droid PreToolUse wires output-trim for shell output', droidPre.some((c) => /output-trim\.mjs"$/.test(c)));
}

// ---- H. trimText: the in-process seam adapters call from tool_result ----
{
  const trimDir = mkdtempSync(join(tmpdir(), 'output-trim-seam-'));
  mkdirSync(join(trimDir, '.trust'), { recursive: true });
  const big = Array.from({ length: 1500 }, (_, i) => `seam line ${i}`).join('\n');
  const trimmed = trimText('bash', big, { cwd: trimDir, sessionId: 'sess-h1' });
  check('H1 oversized shell output is trimmed in-process',
    typeof trimmed === 'string' && trimmed.length < big.length && trimmed.includes('elided'),
    String(trimmed).slice(0, 120));
  check('H2 trimText records savings and a spill under .trust',
    existsSync(join(trimDir, '.trust', 'output-trim-stats.json')) &&
      existsSync(join(trimDir, '.trust', 'output-trim-spill')));
  check('H3 read family is refused before any trimming',
    trimText('read', big, { cwd: trimDir, sessionId: 'sess-h1' }) === null);
  const again = trimText('bash', big, { cwd: trimDir, sessionId: 'sess-h1', command: 'run-big' });
  check('H4 identical repeat returns the dedup marker',
    typeof again === 'string' && again.includes('byte-identical'), String(again).slice(0, 120));
  writeFileSync(join(trimDir, '.trust', 'output-trim.json'), JSON.stringify({ enabled: false }));
  check('H5 config kill switch disables trimText',
    trimText('bash', big, { cwd: trimDir, sessionId: 'sess-h2' }) === null);
  delete process.env.OUTPUT_TRIM;
  process.env.OUTPUT_TRIM = '0';
  check('H6 env kill switch disables trimText',
    trimText('bash', big, { cwd: dir, sessionId: 'sess-h3' }) === null);
  delete process.env.OUTPUT_TRIM;
  process.env.OUTPUT_TRIM = '1';
  check('H7 env OUTPUT_TRIM=1 forces trim even when config is disabled',
    typeof trimText('bash', big, { cwd: trimDir, sessionId: 'sess-h4' }) === 'string');
  delete process.env.OUTPUT_TRIM;
}

// ---- I. PreToolUse wrapper-at-source mode ----
{
  const wrapDir = mkdtempSync(join(tmpdir(), 'output-trim-wrap-'));
  const script = join(wrapDir, 'emit.mjs');
  writeFileSync(script, [
    'for (let i = 0; i < 1500; i++) console.log(`wrapped line ${i}`);',
    'process.exitCode = 7;',
  ].join('\n'));
  const prePayload = {
    hook_event_name: 'PreToolUse', tool_name: 'exec',
    tool_input: { command: 'node emit.mjs' }, cwd: wrapDir, session_id: 'wrap-s1',
  };
  const rew = rewritePreToolUse(prePayload, { cwd: wrapDir });
  const rewritten = rew?.hookSpecificOutput?.updatedInput?.command;
  check('I1 PreToolUse shell call gets an updatedInput wrapper command',
    rew?.hookSpecificOutput?.hookEventName === 'PreToolUse' &&
      rew?.hookSpecificOutput?.permissionDecision === 'allow' &&
      typeof rewritten === 'string' && rewritten.includes('--wrap') && rewritten.includes('--b64'),
    JSON.stringify(rew));
  const droidRew = rewritePreToolUse({ ...prePayload, tool_name: 'Execute' }, { cwd: wrapDir });
  check('I1b Droid Execute tool name is allowed through the wrapper preflight',
    droidRew?.hookSpecificOutput?.updatedInput?.command?.includes('--wrap'),
    JSON.stringify(droidRew));
  check('I2 the wrapper command encodes the original command verbatim',
    rewritten && Buffer.from(/(?:--b64 )(\S+)/.exec(rewritten)?.[1] ?? '', 'base64').toString('utf8') === 'node emit.mjs');
  const cli = spawnSync('node', [join(process.cwd(), 'scripts', 'output-trim.mjs')], {
    input: JSON.stringify(prePayload), encoding: 'utf8', cwd: wrapDir,
  });
  check('I3 CLI PreToolUse emits hookSpecificOutput.updatedInput JSON',
    cli.status === 0 && JSON.parse(cli.stdout || '{}')?.hookSpecificOutput?.updatedInput?.command?.includes('--wrap'),
    cli.stdout.slice(0, 160));
  check('I4 Read PreToolUse is never rewritten',
    rewritePreToolUse({ ...prePayload, tool_name: 'Read' }, { cwd: wrapDir }) === null);
  check('I5 background/interactive shell calls are skipped',
    rewritePreToolUse({ ...prePayload, tool_input: { command: 'node emit.mjs', shell_id: 's1' } }, { cwd: wrapDir }) === null &&
      rewritePreToolUse({ ...prePayload, tool_input: { command: 'node emit.mjs', timeout: 0 } }, { cwd: wrapDir }) === null);
  check('I6 POSIX-only syntax routes the wrapper through a POSIX shell',
    String(rewritePreToolUse({ ...prePayload, tool_input: { command: 'echo a\n echo b' } }, { cwd: wrapDir })
      ?.hookSpecificOutput?.updatedInput?.command ?? '').includes('--sh'));
  const offDir = mkdtempSync(join(tmpdir(), 'output-trim-wrap-off-'));
  mkdirSync(join(offDir, '.trust'), { recursive: true });
  writeFileSync(join(offDir, '.trust', 'output-trim.json'), JSON.stringify({ enabled: false }));
  writeFileSync(join(offDir, 'emit.mjs'), readFileSync(script, 'utf8'));
  check('I7 config kill switch suppresses the PreToolUse rewrite',
    rewritePreToolUse(prePayload, { cwd: offDir }) === null);
  process.env.OUTPUT_TRIM = '0';
  const envOff = rewritePreToolUse(prePayload, { cwd: wrapDir });
  delete process.env.OUTPUT_TRIM;
  check('I8 env kill switch suppresses the PreToolUse rewrite', envOff === null);

  // Run the rewritten command end to end: exit code preserved, output trimmed.
  const runWrapped = spawnSync(rewritten, { shell: true, cwd: wrapDir, encoding: 'utf8' });
  check('I9 wrapped run preserves the child exit code', runWrapped.status === 7, `status=${runWrapped.status} err=${(runWrapped.stderr ?? '').slice(0, 200)}`);
  check('I10 wrapped run compresses oversized output before it reaches the caller',
    (runWrapped.stdout ?? '').includes('elided') && (runWrapped.stdout ?? '').length < 15000,
    `len=${(runWrapped.stdout ?? '').length} head=${(runWrapped.stdout ?? '').slice(0, 100)}`);
  check('I11 wrapped run records spill/savings under the project .trust',
    existsSync(join(wrapDir, '.trust', 'output-trim-stats.json')) &&
      existsSync(join(wrapDir, '.trust', 'output-trim-spill')));
  const rawRun = spawnSync(rewritten, {
    shell: true, cwd: wrapDir, encoding: 'utf8', env: { ...process.env, OUTPUT_TRIM: '0' },
  });
  check('I12 wrapped run honors OUTPUT_TRIM=0 while preserving the exit code',
    rawRun.status === 7 && (rawRun.stdout ?? '').includes('wrapped line 1499') && !(rawRun.stdout ?? '').includes('elided'),
    `status=${rawRun.status} len=${(rawRun.stdout ?? '').length}`);
  const disabledRun = spawnSync(rewritten, { shell: true, cwd: offDir, encoding: 'utf8' });
  check('I13 wrapped run honors the project config kill switch',
    (disabledRun.stdout ?? '').includes('wrapped line 1499') && !(disabledRun.stdout ?? '').includes('elided'),
    `status=${disabledRun.status}`);
}

// ---- J. Generated veto adapters bundle the trim seam, not the CLI wrapper ----
for (const rel of ['veto-hooks/pi/tna-veto.ts', 'veto-hooks/omp/tna-veto.ts', 'veto-hooks/dsh/tna-veto.mjs']) {
  const code = readFileSync(join(process.cwd(), rel), 'utf8');
  check(`J1 ${rel} omits the CLI wrapper from its embedded trim engine`,
    !code.includes('function rewritePreToolUse') &&
      !code.includes('function runWrapped') &&
      !code.includes('function processPayload'),
    `wrapper marker present in ${rel}`);
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
