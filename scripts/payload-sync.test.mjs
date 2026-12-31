#!/usr/bin/env node
/**
 * Fail-first test for scripts/sync-payloads.mjs — the payload generator.
 *
 * Origin: install-path audit 2026-10-19. Three of nine setup-tna payload
 * roots carried PRE-0.1.39 veto adapters (the gate-opens-on-stale-cwd bug a
 * real user reported) and plugin/scripts/ shipped two pre-hardening modules —
 * while every pin stayed green, because the pins enumerated a REMEMBERED list
 * of mirrors and the drifted roots were not on it. This test drives the
 * generator's check mode: zero drift anywhere is the contract, and the
 * generator discovers payload roots by walking the tree, so a new payload
 * location is covered by construction, never by updating a list.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, rmSync, mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const GEN = join(HERE, 'sync-payloads.mjs');
const ROOT = join(HERE, '..');

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

const run = (args, cwd = ROOT) => {
  const r = spawnSync(process.execPath, [GEN, ...args], { cwd, encoding: 'utf8', timeout: 60000 });
  return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
};

// ---- D. Discovery is real (guards the generator's core mechanism) ----
{
  // Discovery must find at least the six known DISTRIBUTION roots — walked,
  // not listed. (Root .agents/.claude install dirs are junctions on this
  // machine — local install state, structurally excluded.)
  const r = run(['--list']);
  check('D1 generator runs (--list exits 0)', r.code === 0, r.out.slice(0, 200));
  const count = (r.out.match(/^payload root: /gm) || []).length;
  check('D2 discovery finds >= 6 distribution payload roots', count >= 6, `found ${count}`);
  check('D3 discovery includes the copilot payload root (the one L0c missed)',
    /plugin[/\\]copilot[/\\]\.agents[/\\]skills[/\\]setup-tna/.test(r.out), r.out.slice(0, 400));
  check('D4 discovery never walks .trust (the overlay workspace is user state)',
    !/^payload root: [^\n]*\.trust[^\n]*$/im.test(r.out), r.out.slice(0, 400));
  // D5 is proven structurally in the fixture below (D5-fixture): a junctioned
  // setup-tna root must be skipped by structure. It cannot be asserted against
  // the real tree — on this dev machine .claude/skills/setup-tna is a junction,
  // on a Linux CI checkout it is a real directory (git does not store
  // junctions); both are valid repo states.
  check('D6 router mirrors are discovered by structure (plugin copy + the canonical payload references copy)',
    /^router mirror: plugin[/\\]AGENTS\.md$/im.test(r.out) &&
    /router mirror: skills[/\\]meta[/\\]setup-tna[/\\]references[/\\]AGENTS\.md/im.test(r.out), r.out.slice(0, 600));

  // D8. SKILL mirrors are guarded too (2026-11-03). The drift audit found three
  // skills (`expect-fail`, `fork-it`, `make-it-so`) byte-different in
  // `.agents/skills`, `.claude/skills` and `plugin/copilot/.agents/skills` while
  // every setup-tna payload was clean — the generator's discovery only walked
  // directories named `setup-tna`, so the other eleven skill mirrors had NO
  // guard at all. The check must now name a drifted ordinary skill mirror, not
  // just a setup-tna one.
  {
    const { readdirSync } = await import('node:fs');
    const CATEGORIES = ['discipline', 'engineering', 'meta'];
    const skills = [];
    for (const cat of CATEGORIES) {
      for (const d of readdirSync(join(ROOT, 'skills', cat))) {
        if (existsSync(join(ROOT, 'skills', cat, d, 'SKILL.md'))) skills.push(d);
      }
    }
    // Floor-only bound: the count drifts legitimately when skills merge (lightweight arc
    // took the tree 14 -> 10) — the check's intent is discovery smoke, not a census.
    check('D8a the canonical skill tree is discoverable for mirror guarding', skills.length >= 5, skills.join(','));
    const rl = run(['--list']);
    const named = skills.filter((s) => s !== 'setup-tna' && new RegExp(`^skill mirror: [^\\n]*[/\\\\]${s}[/\\\\]SKILL\\.md$`, 'im').test(rl.out));
    check('D8b --list names ordinary skill mirrors (not only setup-tna payloads)',
      named.length > 0, `named=${named.join(',')} out=${rl.out.slice(0, 400)}`);
  }
  // D9. Prompt-time recommendation closure (v1.1.0 ticket 3): gate-hook
  // imports skill-recommendation, which imports skill-registry + skill-matcher.
  // Omitting either sibling from plugin/scripts makes the installed hook fail
  // open with advisory recall silently absent.
  const normalizedList = r.out.replaceAll(String.fromCharCode(92), '/');
  check('D9 plugin script closure carries the recommendation modules',
    normalizedList.includes('script mirror: plugin/scripts/skill-recommendation.mjs') &&
    normalizedList.includes('script mirror: plugin/scripts/skill-registry.mjs') &&
    normalizedList.includes('script mirror: plugin/scripts/skill-matcher.mjs') &&
    normalizedList.includes('script mirror: .opencode/plugins/tna-gate/skill-recommendation.mjs') &&
    normalizedList.includes('script mirror: .opencode/plugins/tna-gate/skill-registry.mjs') &&
    normalizedList.includes('script mirror: .opencode/plugins/tna-gate/skill-matcher.mjs'),
    r.out.split(String.fromCharCode(10)).filter((l) => l.includes('skill-')).slice(0, 12).join(' | '));

  // D7. Hermeticity (observed 2026-11-03). A payload-sync test run repaired the
  // REAL repo's plugin/scripts and .opencode mirrors as a side effect: the
  // W-series `--write` ran from a sandbox fixture but the repo-level mirror set
  // is resolved from the script's own location, so three tracked files were
  // rewritten and the drift check went green on the NEXT run — a guard that
  // quietly repaired what it was supposed to report. The repo mirror set is
  // scoped to the repo it belongs to: a run from outside must not name it (the
  // --write path shares the same gate).
  {
    const sandbox = mkdtempSync(join(tmpdir(), 'sync-hermetic-'));
    const rl = run(['--list'], sandbox);
    check('D7 a run from outside the repo names no repo router/script mirror',
      !/^(router|script) mirror: /m.test(rl.out), rl.out.slice(0, 400));
    rmSync(sandbox, { recursive: true, force: true });
  }
}

// ---- D5f. Junction skip is structural (portable proof via fixture) ----
{
  // Build a fixture with a REAL root and a JUNCTIONED root; only the real one
  // may be discovered. Junction = dir junction on win32, symlink on POSIX
  // (no privilege needed for either).
  const home = mkdtempSync(join(tmpdir(), 'sync-junc-'));
  const realRoot = join(home, 'real', 'setup-tna');
  const junctionRoot = join(home, 'linkdir', 'setup-tna');
  mkdirSync(realRoot, { recursive: true });
  writeFileSync(join(realRoot, 'SKILL.md'), 'real root\\n');
  mkdirSync(join(home, 'linkdir'), { recursive: true });
  let linkOk = true;
  try {
    if (process.platform === 'win32') {
      const r = spawnSync('cmd', ['/c', 'mklink', '/J', junctionRoot, realRoot], { encoding: 'utf8' });
      linkOk = r.status === 0 && existsSync(junctionRoot);
    } else {
      const { symlinkSync } = await import('node:fs');
      symlinkSync(realRoot, junctionRoot, 'dir');
    }
  } catch { linkOk = false; }
  if (!linkOk) {
    console.log('skip - D5f junction fixture (link creation unavailable)');
  } else {
    const rl = run(['--list'], home);
    const rootsFound = rl.out.split(/\\r?\\n/).filter((l) => l.startsWith('payload root:'));
    check('D5f the real fixture root is discovered', rootsFound.some((l) => l.includes('real')), rl.out.slice(0, 300));
    check('D5f the junctioned root is NEVER a mirror (skip by structure)',
      !rootsFound.some((l) => l.includes('linkdir')), rl.out.slice(0, 300));
  }
  rmSync(home, { recursive: true, force: true });
}

// ---- Z. Zero drift (the contract; RED until --write repairs) ----
{
  const r = run([]);
  check('Z1 check mode reports zero drift across every discovered root', r.code === 0, r.out.slice(-600));
}

// ---- W. Write mode repairs a synthetic drift (the repair seam, sandboxed) ----
{
  // Build a fake payload root with a drifted file, run --write, expect repair.
  const home = mkdtempSync(join(tmpdir(), 'sync-probe-'));
  const fake = join(home, 'fake', 'setup-tna');
  mkdirSync(join(fake, 'scripts'), { recursive: true });
  writeFileSync(join(fake, 'SKILL.md'), 'drifted\n');
  writeFileSync(join(fake, 'scripts', 'onboarding.mjs'), 'drifted\n');
  const r = run(['--write'], home);
  const { readFileSync } = await import('node:fs');
  check('W1 --write repairs a discovered drifted root (exit 0)', r.code === 0, r.out.slice(-300));
  check('W2 the repaired SKILL.md is byte-identical to canonical',
    readFileSync(join(fake, 'SKILL.md'), 'utf8') === (await import('node:fs')).readFileSync(join(ROOT, 'skills', 'meta', 'setup-tna', 'SKILL.md'), 'utf8'));
  check('W3 the repaired onboarding.mjs is byte-identical to canonical',
    readFileSync(join(fake, 'scripts', 'onboarding.mjs')).equals((await import('node:fs')).readFileSync(join(ROOT, 'scripts', 'onboarding.mjs'))));
  check('W4 repair created the missing veto adapter (release-payload contract)',
    existsSync(join(fake, 'veto-hooks', 'omp', 'tna-veto.ts')));
  rmSync(home, { recursive: true, force: true });
}

// ---- X. Single-pass convergence through the chained .opencode mirror ----
// Origin: ticket-followup 2026-12-16. The write loop copied payload roots
// BEFORE repairing the repo-level script mirrors — but `.opencode/plugins/
// tna-gate/<name>.mjs` is both a canonical SOURCE for payload copies and a
// mirror TARGET of `scripts/<name>.mjs`. One edit to scripts/roast-first.mjs
// therefore needed two --write passes to converge: pass one copied stale
// bytes into every payload root, then repaired the source they were copied
// from. Hermetic proof needs the in-repo mirror set, so the fixture is a
// MINI-REPO in tmp: the canonical trees copied wholesale, the sync script
// itself riding along so ROOT resolves inside the fixture.
{
  const { cpSync } = await import('node:fs');
  const mini = mkdtempSync(join(tmpdir(), 'sync-chain-'));
  for (const d of ['scripts', 'skills', '.opencode', 'veto-hooks']) {
    cpSync(join(ROOT, d), join(mini, d), {
      recursive: true,
      // .opencode/node_modules is dev tooling (tens of MB, thousands of files),
      // not a payload mirror — copying it into every mini made this test heavy
      // and left the child walker intermittently stuck (2026-12-22).
      filter: (src) => !/[\\/]node_modules([\\/]|$)/.test(src),
    });
  }
  for (const f of ['AGENTS.md', 'WORKFLOW.md']) {
    cpSync(join(ROOT, f), join(mini, f));
  }
  // Converge once, then edit ONLY the canonical scripts/ copy — the chain
  // scenario: the .opencode mirror and every payload copy now hold stale bytes.
  const runMini = (args) => {
    // The child occasionally wedges on this host (Node v24 futex wait, no CPU);
    // a retry with a shorter timeout keeps the suite from reporting a false X5
    // drift failure. The second attempt re-converges the same mini tree.
    for (let attempt = 0; attempt < 3; attempt++) {
      const r = spawnSync(process.execPath, [join(mini, 'scripts', 'sync-payloads.mjs'), ...args], { cwd: mini, encoding: 'utf8', timeout: 30000 });
      if (r.status !== null) return { code: r.status, out: `${r.stdout || ''}${r.stderr || ''}` };
    }
    return { code: null, out: 'mini sync-payloads child wedged on every attempt' };
  };
  runMini(['--write']);
  const probe = join(mini, 'scripts', 'roast-first.mjs');
  const { readFileSync: readF, appendFileSync } = await import('node:fs');
  appendFileSync(probe, '\n// chain-probe-edit\n');
  const before = runMini([]);
  check('X1 the edit surfaces as drift in check mode', before.code !== 0, before.out.slice(-200));
  const w = runMini(['--write']);
  check('X2 one --write pass exits 0', w.code === 0, w.out.slice(-300));
  const canonicalBytes = readF(probe);
  const opencodeCopy = readF(join(mini, '.opencode', 'plugins', 'tna-gate', 'roast-first.mjs'));
  check('X3 the .opencode mirror converged', opencodeCopy.equals(canonicalBytes));
  const payloadCopy = join(mini, 'skills', 'meta', 'setup-tna', '.opencode', 'plugins', 'tna-gate', 'roast-first.mjs');
  check('X4 the payload-root copy converged IN THE SAME PASS (no second --write needed)',
    existsSync(payloadCopy) && readF(payloadCopy).equals(canonicalBytes),
    existsSync(payloadCopy) ? 'payload copy still holds pre-edit bytes — the two-pass ordering bug' : 'payload copy missing');
  const after = runMini([]);
  check('X5 check mode is clean immediately after the single write pass', after.code === 0, after.out.slice(-300));
  rmSync(mini, { recursive: true, force: true });
}

console.log(failures === 0 ? '\nAll payload-sync expectations hold.' : `\n${failures} failing expectation(s)`);
process.exit(failures === 0 ? 0 : 1);
