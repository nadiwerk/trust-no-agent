#!/usr/bin/env node
/**
 * tna-ci.mjs — run the CI validate job locally, verbatim (process pack item 5).
 *
 * The bug class this kills is "green locally, red on CI" — parity must be
 * mechanical, not aspirational. Parses .github/workflows/ci.yml's validate
 * job, extracts every `run:` step in order, and executes them sequentially
 * in the repo root, stopping at the first failure with the step's name.
 * Only the validate job — update/deploy steps are never run locally.
 *
 * CLI:
 *   node scripts/tna-ci.mjs          run every validate run: step in order
 *   node scripts/tna-ci.mjs --list   print the steps without running
 *   node scripts/tna-ci.mjs --from "step name substring"   resume from a step
 * Exit 1 on the first failing step.
 */
import { closeSync, existsSync, fstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, readSync, unlinkSync, writeSync } from 'node:fs';
import { availableParallelism, homedir, tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CI_FILE = join(ROOT, '.github', 'workflows', 'ci.yml');

// Hermetic git environment: when a git hook (pre-push) invokes this suite,
// git exports GIT_DIR/GIT_OBJECT_DIRECTORY/GIT_ALTERNATE_OBJECT_DIRECTORIES
// and friends into the hook process — and every spawned step inherits them.
// Measured live 2026-12-10 during the v1.1.0 release push: fixture repos in
// onboarding.test.mjs read AND WROTE the pushing repo's real config through
// the leaked GIT_DIR (I3/I4 red, core.hooksPath polluted), while the same
// bytes passed in a clean shell. CI runners never carry these variables, so
// stripping them is strictly closer to parity — every git invocation inside
// the steps must discover its repository from its cwd, never from the
// ambient hook context.
for (const k of Object.keys(process.env)) if (/^GIT_/.test(k)) delete process.env[k];

/**
 * Extract {name, run} steps from the `validate:` job or its `validate-shard-2`
 * sibling in a ci.yml text. YAML-lite parsing — `uses:` steps and
 * other jobs are skipped by indentation + section tracking.
 */
export function parseSteps(ciText, job = 'validate,validate-shard-2') {
  const lines = String(ciText).split('\n');
  const steps = [];
  let inJob = false;
  let pendingName = null;
  for (const line of lines) {
    // Job boundary: "  <name>:" at two-space indent under jobs:
    const jobMatch = /^  ([\w-]+):\s*$/.exec(line);
    if (jobMatch) { inJob = job.split(',').includes(jobMatch[1]); continue; }
    if (!inJob) continue;
    const nameMatch = /^\s+- name:\s*(.+?)\s*$/.exec(line);
    if (nameMatch) { pendingName = nameMatch[1]; continue; }
    const runMatch = /^\s+run:\s*(.+?)\s*$/.exec(line);
    if (runMatch) { steps.push({ name: pendingName ?? '(unnamed)', run: runMatch[1] }); pendingName = null; }
  }
  return steps;
}

// Only standalone test steps may be skipped. Unknown inputs always use full CI.
function affectedSteps(steps, base) {
  const git = (...args) => {
    const r = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' });
    if (r.status !== 0) throw Error('Git comparison unavailable');
    return r.stdout.split('\0').filter(Boolean);
  };
  try {
    const paths = [...git('diff', '--cached', '--no-renames', '--name-only', '-z', '--end-of-options', base, '--'),
      ...git('diff', '--no-renames', '--name-only', '-z', '--'),
      ...git('ls-files', '--others', '--exclude-standard', '-z')];
    if (!paths.length || paths.some(p => !/^scripts\/[\w.-]+\.mjs$/.test(p) || !existsSync(join(ROOT, p)))) return steps;
    const scripts = join(ROOT, 'scripts');
    const sources = readdirSync(scripts).filter(f => f.endsWith('.mjs')).map(f => [f, readFileSync(join(scripts, f), 'utf8')]);
    const related = new Set(paths.map(p => p.slice(8)));
    const tests = steps.map(s => /^node scripts\/([\w.-]+\.test\.mjs)$/.exec(s.run)?.[1]);
    for (const file of related) {
      const test = file.endsWith('.test.mjs') ? file : file.replace(/\.mjs$/, '.test.mjs');
      if (!tests.includes(test)) return steps;
      related.add(test);
      for (const [caller, code] of sources) if (code.includes(file)) related.add(caller);
    }
    return steps.filter((_, i) => !tests[i] || related.has(tests[i]));
  } catch { return steps; }
}

// Full CI mutates/creates temporary fixtures in several suites. Serialize runs
// per checkout so two local terminals (or a hook plus a terminal) cannot make
// the hermetic suites contend for the same temporary resources. The lock is
// process-owned, stale-safe, and bounded: a crashed runner cannot block CI
// forever, while a live runner is never silently overlapped.
function ciLockPath() {
  const key = createHash('sha256').update(resolve(ROOT)).digest('hex').slice(0, 24);
  // Keep the lock outside the checkout even when tests override TMPDIR to a
  // hermetic fixture; otherwise the lock itself appears as an untracked input
  // and changes --affected selection.
  const dir = join(homedir(), '.cache', 'trust-no-agent');
  mkdirSync(dir, { recursive: true });
  return join(dir, `ci-${key}.lock`);
}
function acquireCiLock() {
  const path = ciLockPath();
  const waitMs = Number(process.env.TNA_CI_LOCK_WAIT_MS ?? 900000);
  const deadline = Date.now() + (Number.isFinite(waitMs) ? Math.max(0, waitMs) : 900000);
  while (true) {
    try {
      const fd = openSync(path, 'wx', 0o600);
      writeSync(fd, `${process.pid}\n${Date.now()}\n${ROOT}\n`);
      closeSync(fd);
      return path;
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      let owner = '';
      try { owner = readFileSync(path, 'utf8'); } catch { continue; }
      const pid = Number(owner.split('\n')[0].trim());
      let alive = false;
      try { if (pid > 0) { process.kill(pid, 0); alive = true; } } catch (e) { alive = e?.code === 'EPERM'; }
      if (!alive) { try { unlinkSync(path); } catch {} continue; }
      if (Date.now() >= deadline) throw new Error(`CI lock busy at ${path}; owner PID ${pid} is still running`);
      spawnSync('sleep', ['0.2'], { stdio: 'ignore' });
    }
  }
}
function releaseCiLock(path) {
  if (!path) return;
  try {
    const owner = readFileSync(path, 'utf8').split('\n')[0].trim();
    if (Number(owner) === process.pid) unlinkSync(path);
  } catch {}
}

// File descriptors avoid buffering a noisy suite in memory or hitting maxBuffer.
function runSteps(steps, compact) {
  let fd;
  if (compact) {
    const path = join(mkdtempSync(join(tmpdir(), 'tna-ci-')), 'run.log');
    fd = openSync(path, 'wx+', 0o600);
    console.log(`Log: ${path}`);
  }
  try {
    for (const [i, step] of steps.entries()) {
      const label = `[${i + 1}/${steps.length}] ${step.name}`;
      if (compact) writeSync(fd, `\n${label}\n`);
      else console.log(label);
      const start = compact ? fstatSync(fd).size : 0;
      const r = spawnSync(step.run, { cwd: ROOT, shell: true, stdio: compact ? ['inherit', fd, fd] : 'inherit' });
      if (r.status === 0) continue;
      if (compact) {
        const size = fstatSync(fd).size;
        const tail = Buffer.alloc(Math.min(2048, size - start));
        readSync(fd, tail, 0, tail.length, size - tail.length);
        console.error(tail.toString());
      }
      console.error(`\nFAIL: step "${step.name}" exited ${r.status ?? r.signal ?? r.error?.message} — this is what CI would see`);
      return 1;
    }
    return 0;
  } finally {
    if (compact) closeSync(fd);
  }
}

function runStep(step, index, dir) {
  return new Promise((resolveStep) => {
    const logPath = join(dir, `step-${String(index).padStart(4, '0')}.log`);
    const fd = openSync(logPath, 'wx+', 0o600);
    let settled = false;
    const finish = (code, signal) => {
      if (settled) return;
      settled = true;
      try { closeSync(fd); } catch {}
      resolveStep({ index, name: step.name, code, signal, logPath });
    };
    try {
      const child = spawn(step.run, { cwd: ROOT, shell: true, stdio: ['ignore', fd, fd] });
      child.on('error', (error) => finish(1, error.message));
      child.on('close', (code, signal) => finish(code ?? 1, signal));
    } catch (error) {
      finish(1, error?.message ?? String(error));
    }
  });
}

async function runStepsParallel(steps, compact, jobs) {
  const dir = mkdtempSync(join(tmpdir(), 'tna-ci-'));
  const runLog = join(dir, 'run.log');
  let fd;
  if (compact) {
    fd = openSync(runLog, 'wx+', 0o600);
    console.log(`Log: ${runLog}`);
  } else {
    console.log(`Running ${steps.length} CI step(s) in parallel (jobs=${jobs})...\n`);
  }
  const results = new Array(steps.length);
  let next = 0;
  let active = 0;
  let failure = null;
  await new Promise((resolveAll) => {
    let finished = false;
    const maybeDone = () => {
      if (finished || active !== 0 || (!failure && next < steps.length)) return;
      finished = true;
      resolveAll();
    };
    const launch = () => {
      while (active < jobs && next < steps.length && !failure) {
        const index = next++;
        active++;
        runStep(steps[index], index, dir).then((result) => {
          results[index] = result;
          active--;
          if (result.code !== 0 && !failure) failure = result;
          launch();
          maybeDone();
        });
      }
      maybeDone();
    };
    launch();
  });
  for (let i = 0; i < results.length; i++) {
    const result = results[i];
    if (!result) continue;
    const content = readFileSync(result.logPath, 'utf8');
    if (compact) {
      writeSync(fd, `\n[${i + 1}/${steps.length}] ${result.name}\n${content}`);
    } else {
      console.log(`[${i + 1}/${steps.length}] ${result.name}`);
      if (content) process.stdout.write(content.endsWith('\n') ? content : `${content}\n`);
    }
  }
  if (compact) closeSync(fd);
  if (!failure) return 0;
  const detail = readFileSync(failure.logPath, 'utf8').slice(-2048);
  if (detail) console.error(detail);
  console.error(`\nFAIL: step "${failure.name}" exited ${failure.code ?? failure.signal} — this is what CI would see`);
  return 1;
}

// ---- CLI ----
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (!existsSync(CI_FILE)) {
    console.error('FAIL: .github/workflows/ci.yml not found');
    process.exit(2);
  }
  let steps = parseSteps(readFileSync(CI_FILE, 'utf8'));
  const fromIdx = args.indexOf('--from');
  const total = steps.length;
  const affected = args.includes('--affected');
  const base = args.indexOf('--base');
  if (!total || (affected && fromIdx >= 0) || (base >= 0 && (!affected || !args[base + 1] || args[base + 1].startsWith('-')))) {
    console.error('FAIL: expected a nonempty workflow and either --affected [--base REF] or --from NAME');
    process.exit(2);
  }
  const jobsAt = args.indexOf('--jobs');
  let jobs = Math.max(1, Math.min(4, availableParallelism()));
  if (jobsAt >= 0) {
    const raw = args[jobsAt + 1];
    if (!raw || !/^[1-9]\d*$/.test(raw)) {
      console.error('FAIL: --jobs expects a positive integer');
      process.exit(2);
    }
    jobs = Number(raw);
  }
  if (affected) {
    steps = affectedSteps(steps, base < 0 ? 'HEAD' : args[base + 1]);
    console.log(`Affected: ${steps.length}/${total} (${steps.length === total ? 'full suite' : 'local subset only'})`);
  }
  if (fromIdx >= 0) {
    const needle = args[fromIdx + 1].toLowerCase();
    const i = steps.findIndex((s) => s.name.toLowerCase().includes(needle));
    if (i < 0) { console.error(`FAIL: no step matching "${needle}"`); process.exit(2); }
    steps = steps.slice(i);
  }
  if (args.includes('--list')) {
    for (const [i, s] of steps.entries()) console.log(`${String(i + 1).padStart(2)}. ${s.name}\n    ${s.run}`);
    process.exit(0);
  }
  const compact = args.includes('--compact');
  const parallel = steps.length > 1 && jobs > 1;
  if (!compact && !parallel) console.log(`Running ${steps.length} CI step(s) verbatim...\n`);
  let lock;
  try {
    lock = acquireCiLock();
    process.exitCode = parallel ? await runStepsParallel(steps, compact, jobs) : runSteps(steps, compact);
    if (!process.exitCode) console.log(`\nOK: all ${steps.length} ${steps.length < total ? 'selected ' : ''}CI step(s) pass locally.`);
  } catch (error) {
    console.error(`FAIL: ${error.message}`);
    process.exitCode = 1;
  } finally {
    releaseCiLock(lock);
  }
}
