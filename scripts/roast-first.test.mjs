/**
 * roast-first.test.mjs — fail-first seam tests for scripts/roast-first.mjs.
 * Pure seam: roastFirstVerdict + matchesChurn + fingerprint. The CLI's I/O
 * (stdin payload, git spawn, state file) is covered by the end-to-end block
 * at the bottom, which runs the real script against a fixture project.
 */
import { matchesChurn, fingerprint, roastFirstVerdict, gitEnvWithoutHookState } from './roast-first.mjs';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

// ---- A. Path matching ----
check('A1 dir/** matches inside the dir', matchesChurn('src/sync/engine.ts', 'src/sync/**'));
check('A2 dir/** does not match a sibling', !matchesChurn('src/syncer/x.ts', 'src/sync/**'));
check('A3 exact path matches only itself',
  matchesChurn('a/b.ts', 'a/b.ts') && !matchesChurn('a/b2.ts', 'a/b.ts'));

// ---- B. Fingerprint is order-insensitive, content-sensitive ----
check('B1 same fileset sorts to one fingerprint',
  fingerprint(['b.ts', 'a.ts']) === fingerprint(['a.ts', 'b.ts']));
check('B2 different filesets differ', fingerprint(['a.ts']) !== fingerprint(['b.ts']));

// ---- C. Verdict ----
{
  const v = roastFirstVerdict({
    stagedFiles: ['src/sync/engine.ts', 'README.md'],
    churnSources: ['src/sync/**'],
    seenFingerprints: [],
  });
  check('C1 churn-touching commit blocks once', v.block && v.matched.includes('src/sync/engine.ts'));
  const v2 = roastFirstVerdict({
    stagedFiles: ['src/sync/engine.ts', 'README.md'],
    churnSources: ['src/sync/**'],
    seenFingerprints: [v.fingerprint],
  });
  check('C2 identical retry passes (fingerprint seen)', !v2.block);
}
{
  const v = roastFirstVerdict({
    stagedFiles: ['README.md'],
    churnSources: ['src/sync/**'],
    seenFingerprints: [],
  });
  check('C3 clean commit never blocks', !v.block && v.matched.length === 0);
}
{
  const v = roastFirstVerdict({
    stagedFiles: ['src/sync/engine.ts'],
    churnSources: [],
    seenFingerprints: [],
  });
  check('C4 empty config is inert', !v.block);
}

// ---- D. End-to-end: fixture project, real script, real git ----
{
  const outer = mkdtempSync(join(tmpdir(), 'roast-first-outer-'));
  spawnSync('git', ['init'], { cwd: outer, env: gitEnvWithoutHookState() });
  const hookEnv = { ...process.env, GIT_INDEX_FILE: join(outer, '.git', 'index') };
  const fixtureEnv = gitEnvWithoutHookState(hookEnv);

  const dir = mkdtempSync(join(tmpdir(), 'roast-first-'));
  spawnSync('git', ['init'], { cwd: dir, env: fixtureEnv });
  writeFileSync(join(dir, 'x.ts'), 'x');
  mkdirSync(join(dir, 'src', 'sync'), { recursive: true });
  writeFileSync(join(dir, 'src', 'sync', 'e.ts'), 'e');
  mkdirSync(join(dir, '.trust'), { recursive: true });
  writeFileSync(join(dir, '.trust', 'roast-first.json'), JSON.stringify({ churnSources: ['src/sync/**'] }));
  spawnSync('git', ['add', '.'], { cwd: dir, env: fixtureEnv });

  const outerStaged = spawnSync('git', ['diff', '--cached', '--name-only'], {
    cwd: outer, env: fixtureEnv, encoding: 'utf8',
  });
  check('D0 fixture git commands never write the outer hook index', outerStaged.stdout.trim() === '',
    outerStaged.stdout.slice(0, 200));
  check('D0b fixture git commands use the fixture index', existsSync(join(dir, '.git', 'index')));

  const combined = () => spawnSync(process.execPath, [join(process.cwd(), 'plugin/scripts/gate-hook.mjs'), '--roast-first'], {
    input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Execute',
      cwd: dir, tool_input: { command: 'git commit -m x' } }),
    env: hookEnv, encoding: 'utf8',
  });
  const first = JSON.parse(combined().stdout || '{}').hookSpecificOutput;
  check('Droid keeps the review denial', first?.permissionDecision === 'deny' && /roast-first: this commit touches measured churn sources/.test(first.permissionDecisionReason));
  const retry = JSON.parse(combined().stdout || '{}').hookSpecificOutput;
  check('Droid retry passes roast-first and reaches the evidence gate', retry?.permissionDecision === 'deny' && /evidence/.test(retry.permissionDecisionReason) && !/roast-first:/.test(retry.permissionDecisionReason), JSON.stringify(retry));
  writeFileSync(join(dir, '.trust', 'roast-first-state.json'), '{}');

  const run = () => spawnSync('node', [join(process.cwd(), 'scripts', 'roast-first.mjs')], {
    input: JSON.stringify({ hookEventName: 'PreToolUse', tool_name: 'exec',
      cwd: dir, tool_input: { command: 'git commit -m x' } }),
    env: hookEnv,
    encoding: 'utf8',
  });

  const r1 = run();
  const out1 = JSON.parse(r1.stdout || '{}');
  check('D1 first commit touching churn source is denied',
    out1?.hookSpecificOutput?.permissionDecision === 'deny' && r1.status === 0,
    `status=${r1.status} out=${r1.stdout.slice(0, 200)}`);
  check('D1b deny names the review instruction',
    /roast-my-code/.test(out1?.hookSpecificOutput?.permissionDecisionReason || ''));

  const r2 = run();
  check('D2 identical retry exits silently (allow)',
    r2.status === 0 && r2.stdout.trim() === '', `out=${r2.stdout.slice(0, 100)}`);
  check('D3 state file recorded the fingerprint',
    existsSync(join(dir, '.trust', 'roast-first-state.json')) &&
    readFileSync(join(dir, '.trust', 'roast-first-state.json'), 'utf8').includes('fingerprints'));
}
{
  // D4 fail-open: malformed stdin never wedges
  const r = spawnSync('node', [join(process.cwd(), 'scripts', 'roast-first.mjs')], {
    input: 'not json', encoding: 'utf8' });
  check('D4 malformed payload fails open', r.status === 0 && r.stdout.trim() === '');
}

// ---- D5. State-write failure must not silently skip the review gate ----
{
  const dir = mkdtempSync(join(tmpdir(), 'roast-first-state-'));
  const env = gitEnvWithoutHookState();
  spawnSync('git', ['init'], { cwd: dir, env });
  mkdirSync(join(dir, 'src', 'sync'), { recursive: true });
  writeFileSync(join(dir, 'src', 'sync', 'e.ts'), 'e');
  mkdirSync(join(dir, '.trust'), { recursive: true });
  writeFileSync(join(dir, '.trust', 'roast-first.json'), JSON.stringify({ churnSources: ['src/sync/**'] }));
  mkdirSync(join(dir, '.trust', 'roast-first-state.json'));
  spawnSync('git', ['add', '.'], { cwd: dir, env });
  const r = spawnSync(process.execPath, [join(process.cwd(), 'scripts', 'roast-first.mjs')], {
    input: JSON.stringify({ hookEventName: 'PreToolUse', tool_name: 'exec',
      cwd: dir, tool_input: { command: 'git commit -m x' } }),
    env, encoding: 'utf8',
  });
  const out = JSON.parse(r.stdout || '{}').hookSpecificOutput;
  check('D5 unwritable state file still denies the first churn-source commit',
    r.status === 0 && out?.permissionDecision === 'deny'
      && /roast-first:/.test(out?.permissionDecisionReason || '')
      && /state/i.test(out?.permissionDecisionReason || ''),
    `status=${r.status} out=${r.stdout.slice(0, 260)}`);
  rmSync(dir, { recursive: true, force: true });
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
