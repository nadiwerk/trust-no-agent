#!/usr/bin/env node
/**
 * Fail-first test for proof-instruction honesty (v1.1.3 hardening T04,
 * upstream report 2026-12-14 — three P1 items).
 *
 * W — evidence instructions name a real executable path and no approval cue:
 *   the denial and runbook must point at record-test-evidence.mjs, never at
 *   the removed approval/release modules.
 *
 * C — codex runbook honesty:
 *   proofRunbook('codex') claims automatic PostToolUse evidence recording,
 *   but the measured capability matrix says codex 0.163.0 announces
 *   PostToolUse yet never spawns it — the explicit door
 *   (record-test-evidence.mjs --run) is the evidence path until
 *   reproven, and codex-reprobe.mjs exists precisely for that reproof.
 *
 * H — live-host-proof-runbook.test.mjs hermeticity:
 *   the test reads .trust/tna-version from the source checkout — absent in a
 *   fresh clone (gitignored), so the test crashes with ENOENT. Fixture inputs
 *   must derive from version-controlled source data.
 *
 * Zero dependencies. Run: node scripts/proof-instruction-honesty.test.mjs
 */
import { spawnSync, execSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

// ---- W-series: evidence instructions resolve to a real executable ----
{
  const { decideBefore } = await import('./tna-gate.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'tna-t04w-'));
  mkdirSync(join(dir, '.trust'), { recursive: true });
  writeFileSync(join(dir, 'AGENTS.md'), '# fixture adopter — no scripts/ directory\n');
  const verdict = decideBefore({ dir, tool: 'exec', args: { command: 'git commit -m x' } });
  check('W0 fixture control: the action is denied', verdict.allow === false, JSON.stringify(verdict));
  check('W1a the denial names record-test-evidence.mjs with --run',
    /record-test-evidence\.mjs/.test(verdict.reason ?? '') && /--run/.test(verdict.reason ?? ''), verdict.reason);
  check('W1b the denial carries no removed approval or consent cue',
    !/would-deny|prepare-approval|record-approval|approve-release|sign-off|owner consent|PENDING APPROVAL/i.test(verdict.reason ?? ''),
    verdict.reason);

  // A project-local shim must never be named, even when present.
  mkdirSync(join(dir, 'scripts'), { recursive: true });
  writeFileSync(join(dir, 'scripts', 'would-deny.mjs'), '// stale shim\n');
  const verdict2 = decideBefore({ dir, tool: 'exec', args: { command: 'git push origin master' } });
  check('W2 a stale project-local shim is never named',
    /record-test-evidence\.mjs/.test(verdict2.reason ?? '') && !/would-deny/.test(verdict2.reason ?? ''), verdict2.reason);
  rmSync(dir, { recursive: true, force: true });
}
{
  check('W3 the removed would-deny module does not exist in scripts/',
    !existsSync(join(HERE, 'would-deny.mjs')));
}
{
  const { proofRunbook } = await import('./live-host-proof.mjs');
  for (const h of ['devin', 'opencode', 'codex']) {
    const rb = proofRunbook(h);
    const text = rb.steps.join('\n');
    const hasEvidencePath = h === 'codex' ? /record-test-evidence\.mjs/.test(text) : /evidence|recorder/.test(text);
    check(`W4-${h} the proof runbook teaches evidence-only and names no removed approval path`,
      hasEvidencePath
        && !/would-deny|prepare-approval|record-approval|approve-release|PENDING APPROVAL|owner consent|sign-off/i.test(text),
      text.slice(0, 400));
  }
}

// ---- C-series: codex runbook honesty ----
{
  const { proofRunbook } = await import('./live-host-proof.mjs');
  const rb = proofRunbook('codex');
  const text = [...rb.steps, rb.attestCommand].join('\n');
  check('C1 codex runbook names the explicit evidence door (record-test-evidence.mjs)',
    /record-test-evidence\.mjs/.test(text), text.slice(0, 400));
  check('C2 codex runbook does NOT unconditionally claim automatic PostToolUse recording',
    !/records exact test-runner invocations automatically/.test(text), text.slice(0, 400));
  check('C3 codex runbook names the reprobe command (the conditional path to re-proof)',
    /codex-reprobe\.mjs/.test(text), text.slice(0, 400));
  check('C4 the explicit door carries --run and no pasted-log flag', /--run/.test(text) && !/--from-log/.test(text), text.slice(0, 400));
  // C5: the capability matrix distinction — harnesses with measured-working
  // recorders keep automatic language; codex differs in KIND, not just string.
  const claude = proofRunbook('claude');
  const claudeText = claude.steps.join('\n');
  check('C5 the explicit-door shape is codex-specific (claude keeps its measured recorder path)',
    /record-test-evidence\.mjs/.test(text) !== /record-test-evidence\.mjs\s--run/.test(claudeText) || /automatically/.test(claudeText),
    'no capability distinction visible');
}

// ---- H-series: runbook test hermeticity in a fresh clone ----
{
  // The honest fixture: git archive HEAD is byte-for-byte a fresh clone —
  // no .trust/, no install state. The runbook test must pass there.
  const tmp = mkdtempSync(join(tmpdir(), 'tna-t04h-'));
  let archived = true;
  try {
    execSync(`git archive HEAD | tar -x -C ${tmp}`, { cwd: ROOT, stdio: 'pipe' });
  } catch { archived = false; }
  check('H0 fixture control: git archive extraction works', archived, '');
  if (archived) {
    // HEAD does not yet carry this branch's fix — overlay the working-tree
    // test file so the fixture represents the post-merge fresh clone. The
    // overlay set must cover every file the test's behavior depends on that
    // HEAD does not yet carry: the test file itself, and since v1.1.4 the
    // live-host-proof module too — the multi-harness schema-2 witnesses
    // (M1-M5) exercise the module's write/read paths directly, so a fixture
    // overlaying only the test would run new witnesses against the pre-fix
    // module and fail for the wrong reason.
    writeFileSync(join(tmp, 'scripts', 'live-host-proof-runbook.test.mjs'), readFileSync(join(HERE, 'live-host-proof-runbook.test.mjs')));
    writeFileSync(join(tmp, 'scripts', 'live-host-proof.mjs'), readFileSync(join(HERE, 'live-host-proof.mjs')));
    check('H0b the fresh clone really has no .trust/tna-version', !existsSync(join(tmp, '.trust', 'tna-version')), 'fixture is not fresh — witness vacuous');
    const r = spawnSync(process.execPath, [join(tmp, 'scripts', 'live-host-proof-runbook.test.mjs')], {
      cwd: tmp, encoding: 'utf8', timeout: 240000,
      env: { ...process.env, HOME: join(tmp, 'home'), USERPROFILE: join(tmp, 'home') },
    });
    const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
    check('H1 live-host-proof-runbook.test.mjs passes in a fresh clone with no .trust/',
      r.status === 0, `status=${r.status} :: ${out.split('\n').filter((l) => /FAIL|Error|ENOENT/.test(l)).join(' | ').slice(0, 400)}`);
  }
  rmSync(tmp, { recursive: true, force: true });
}

if (failures) { console.log(`\nFAIL: ${failures} expectation(s)`); process.exit(1); }
console.log('\nAll proof-instruction-honesty expectations hold.');
