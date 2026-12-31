#!/usr/bin/env node
/**
 * Fail-first test for content-bound test evidence (P0.3/K4).
 *
 * The old gate trusted a green run for 30 minutes. That is backwards in both
 * directions: unchanged code loses its evidence while waiting, and changed
 * code keeps evidence it no longer deserves. Evidence now binds to the worktree
 * content fingerprint; timestamp-only legacy state cannot open the gate.
 *
 * Run: node scripts/evidence-binding.test.mjs
 */
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { observeAfter, readState } from './tna-gate.mjs';
import { evidenceStatus, treeFingerprint } from './evidence-binding.mjs';
import { makeStore } from './tna-store.mjs';
import { writeEvidence } from './record-test-evidence.mjs';
import { gitSpawn } from './test-fixtures/hermetic-git.mjs';

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};
const freshDir = () => mkdtempSync(join(tmpdir(), 'tna-evidence-'));
const STATE = join('.trust', 'tna-gate-state.json');

// H1/H2 — the fingerprint is content-bound: a green run survives an old
// timestamp only while the tree is unchanged, and a content edit stales it
// immediately (no 30-minute wait).
{
  const dir = freshDir();
  gitSpawn(['init', '-q'], { cwd: dir });
  gitSpawn(['config', 'user.email', 't@t'], { cwd: dir });
  gitSpawn(['config', 'user.name', 't'], { cwd: dir });
  writeFileSync(join(dir, 'src.js'), 'export const value = 1;\n');
  gitSpawn(['add', 'src.js'], { cwd: dir });
  gitSpawn(['commit', '-q', '-m', 'seed'], { cwd: dir });

  const recorded = observeAfter(
    dir,
    { tool: 'bash', sessionID: 's', callID: 'c', args: { command: 'node scripts/x.test.mjs' } },
    { title: '', output: 'ALL PASS', metadata: { error: false } },
  );
  check('H1 a green run records a content-bound tree hash',
    recorded !== null && typeof recorded.treeHash === 'string' && recorded.treeHash.length > 0,
    JSON.stringify(recorded));

  const statePath = join(dir, STATE);
  const saved = JSON.parse(readFileSync(statePath, 'utf8'));
  writeFileSync(statePath, JSON.stringify({ ...saved, updatedAt: '2020-01-01T00:00:00.000Z' }, null, 2));
  check('H2 an old timestamp does not stale unchanged content (no 30-minute wait)',
    readState(dir).testPassFresh === true, JSON.stringify(readState(dir)));

  writeFileSync(join(dir, 'src.js'), 'export const value = 2;\n');
  const afterEdit = readState(dir);
  check('H2b editing a source file stales the evidence immediately',
    afterEdit.testPassFresh === false && afterEdit.stale === true,
    JSON.stringify(afterEdit));
}

// H3 — timestamp-only legacy state never opens the gate. A forged
// `{"testPassFresh":true,"updatedAt":"<now>"}` carries no content binding and
// must be rejected even when its timestamp is fresh.
{
  const dir = freshDir();
  mkdirSync(join(dir, '.trust'), { recursive: true });
  writeFileSync(join(dir, STATE), JSON.stringify({
    testPassFresh: true, command: 'node scripts/x.test.mjs', updatedAt: new Date().toISOString(),
  }));
  const recentLegacy = readState(dir);
  check('H3 timestamp-only legacy state with a recent timestamp is rejected',
    recentLegacy.testPassFresh === false && recentLegacy.stale === true,
    JSON.stringify(recentLegacy));
  writeFileSync(join(dir, STATE), JSON.stringify({
    testPassFresh: true, command: 'node scripts/x.test.mjs', updatedAt: '2020-01-01T00:00:00.000Z',
  }));
  check('H3b timestamp-only legacy state from 2020 is rejected',
    readState(dir).testPassFresh === false && readState(dir).stale === true,
    JSON.stringify(readState(dir)));
}

// H4 — the store-backed path writes and verifies the same fingerprint.
{
  const dir = freshDir();
  writeFileSync(join(dir, 'src.js'), 'one\n');
  const s = makeStore({ fsDir: dir });
  await s.writeState({ testPassFresh: true, command: 'node scripts/x.test.mjs' });
  const fresh = await s.readState();
  check('H4 store write records content-bound evidence', fresh.testPassFresh === true, JSON.stringify(fresh));
  writeFileSync(join(dir, 'src.js'), 'two\n');
  const stale = await s.readState();
  check('H4b store evidence stales when content changes', stale.testPassFresh === false && stale.stale === true,
    JSON.stringify(stale));
}

// H5 — the explicit evidence recorder also binds content.
{
  const dir = freshDir();
  writeFileSync(join(dir, 'src.js'), 'one\n');
  const w = writeEvidence(dir, { command: 'node scripts/x.test.mjs' });
  check('H5 record-test-evidence writes a content-bound state', w.ok === true, JSON.stringify(w));
  check('H5b freshly recorded evidence reads fresh', readState(dir).testPassFresh === true, JSON.stringify(readState(dir)));
  writeFileSync(join(dir, 'src.js'), 'two\n');
  check('H5c editing content stales explicitly recorded evidence', readState(dir).testPassFresh === false && readState(dir).stale === true,
    JSON.stringify(readState(dir)));
}

// H6 — non-git directories are fingerprinted too (no git dependency for
// adopters running outside a repository).
{
  const dir = freshDir();
  writeFileSync(join(dir, 'src.js'), 'one\n');
  observeAfter(
    dir,
    { tool: 'bash', sessionID: 's', callID: 'c', args: { command: 'node scripts/x.test.mjs' } },
    { title: '', output: 'ALL PASS', metadata: { error: false } },
  );
  check('H6 non-git evidence reads fresh', readState(dir).testPassFresh === true, JSON.stringify(readState(dir)));
  writeFileSync(join(dir, 'src.js'), 'two\n');
  check('H6b non-git content change stales evidence', readState(dir).testPassFresh === false && readState(dir).stale === true,
    JSON.stringify(readState(dir)));
}

// H7 — old approval artifacts are inert: only the recorder's state file counts,
// and an unfingerprintable worktree is refused at the writer itself.
{
  const dir = freshDir();
  mkdirSync(join(dir, '.trust'), { recursive: true });
  for (const f of ['approval.json', 'pending-approval.json']) {
    writeFileSync(join(dir, '.trust', f), JSON.stringify({ testPassFresh: true, updatedAt: new Date().toISOString() }));
  }
  check('H7 legacy approval state files do not open the gate', readState(dir).testPassFresh === false,
    JSON.stringify(readState(dir)));

  const missing = join(dir, 'does-not-exist');
  const w = writeEvidence(missing, { command: 'node scripts/x.test.mjs' });
  check('H8 record-test-evidence refuses an unfingerprintable worktree',
    w.ok === false && /fingerprint/i.test(w.reason), JSON.stringify(w));
}

// H9 — seeded property: fingerprint is deterministic, content-sensitive, and ignores .trust state.
{
  const rand = (seed) => {
    let state = seed >>> 0;
    return () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  };
  let deterministic = true, sensitive = true, ignored = true, stale = true;
  for (let trial = 0; trial < 12; trial++) {
    const dir = freshDir();
    const rnd = rand(9000 + trial);
    const files = {};
    for (let i = 0; i < 4; i++) {
      const name = `f${i}.txt`;
      const content = Array.from({ length: 8 }, () => Math.floor(rnd() * 36).toString(36)).join('');
      files[name] = content;
      writeFileSync(join(dir, name), content);
    }
    mkdirSync(join(dir, '.trust'), { recursive: true });
    writeFileSync(join(dir, '.trust', 'state.json'), 'one');
    const first = treeFingerprint(dir);
    writeFileSync(join(dir, '.trust', 'state.json'), 'two');
    const second = treeFingerprint(dir);
    if (first.hash !== second.hash) ignored = false;
    if (treeFingerprint(dir).hash !== first.hash) deterministic = false;
    const target = `f${Math.floor(rnd() * 4)}.txt`;
    writeFileSync(join(dir, target), `${files[target]}changed`);
    if (treeFingerprint(dir).hash === first.hash) sensitive = false;
    if (evidenceStatus({ testPassFresh: true, treeHash: first.hash }, dir).fresh !== false) stale = false;
    rmSync(dir, { recursive: true, force: true });
  }
  check('H9 seeded property: fingerprint deterministic, content-sensitive, ignores .trust',
    deterministic && sensitive && ignored && stale,
    JSON.stringify({ deterministic, sensitive, ignored, stale }));
}

process.exit(failures ? 1 : 0);
