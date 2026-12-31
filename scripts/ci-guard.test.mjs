#!/usr/bin/env node
/**
 * Fail-first test for scripts/ci-guard.mjs.
 *
 * The guard exists because CI went DARK for two releases (v0.1.25, v0.1.26)
 * without a single red X: the step added in v0.1.25 carried TWO `run:` keys in
 * one step item, which is invalid YAML, so GitHub never built the job. Every run
 * failed at 0s with "failed because of a workflow file issue" and `--log-failed`
 * answered "log not found" — no job existed to log. The local gate (pre-commit)
 * stayed green the whole time, so the receipt the owner read (the CI email) was
 * red while every claim I made about the gates was true. That is the
 * "verify the artifact the user reads, never a proxy" rule, repeating.
 *
 * Every case below reproduces a REAL broken shape — starting with the incident
 * verbatim — plus the counter-direction that a sound workflow passes and the
 * counter-direction that INVALID YAML is reported as invalid (a guard that
 * cannot fail on the incident's own shape is a rubber stamp).
 *
 * Run: node scripts/ci-guard.test.mjs   (exit 0 = all expectations hold)
 */
import { checkWorkflow } from './ci-guard.mjs';

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

// Every expectation drives the SAME pure function the CLI drives, and M5's
// script resolution is stubbed: these cases are about workflow SHAPE, so they
// must not fail because a case's fictional step names a script this repo does
// not ship.
const sound = () => checkWorkflow(SOUND, { resolveScript: () => null });
const on = (text) => checkWorkflow(text, { resolveScript: () => null });

// A minimal, structurally sound workflow: two jobs, three steps, standard keys.
// It carries the boundary-gate step M7 requires — a sound workflow that drops
// its gates is exactly what M7 exists to catch, so SOUND includes them.
const SOUND = [
  'name: CI',
  '',
  'on:',
  '  push:',
  '    branches: [master]',
  '',
  'jobs:',
  '  validate:',
  '    name: Structural validation',
  '    runs-on: ubuntu-latest',
  '    steps:',
  '      - uses: actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09 # v5',
  '      - name: Gate',
  '        run: node scripts/eval.mjs && node scripts/action-gate.test.mjs && node scripts/tna-gate.test.mjs && node scripts/tna-gate-v2.test.mjs && node scripts/tna-store.test.mjs && node scripts/tna-portable.test.mjs && node scripts/gate-hook.test.mjs && node scripts/ledger-audit.test.mjs && node scripts/plugin.test.mjs && node scripts/eval-adapter.test.mjs && node scripts/autonomy-ladder.test.mjs && node scripts/stale-probe.test.mjs && node scripts/local-judge.test.mjs && node scripts/overlay-registry.test.mjs && node scripts/spec-scrub.test.mjs && node scripts/floor-composer.test.mjs && node scripts/onboarding.test.mjs && node scripts/receipt-enforcement.test.mjs',
  '      - name: Validate structure',
  '        run: node scripts/validate.mjs',
  '  windows:',
  '    name: Validate on Windows',
  '    runs-on: windows-latest',
  '    steps:',
  '      - name: Validate structure',
  '        run: node scripts/validate.mjs',
  '',
].join('\n');

// A1/A2. Counter-direction: a sound workflow passes, and the guard reports what
// it saw. Without this, "always report" would satisfy every case below.
{
  const { errors, stats } = await sound();
  check('A1 a structurally sound workflow passes', errors.length === 0, JSON.stringify(errors));
  check(
    'A2 it counted the jobs and steps it saw',
    stats.jobs === 2 && stats.steps.length === 4,
    JSON.stringify(stats),
  );
}

// B1. The incident verbatim: one step item carrying `run:` TWICE. That is a
// duplicate key — invalid YAML — and GitHub then never builds the job at all.
{
  const broken = SOUND.replace(
    '      - name: Validate structure\n        run: node scripts/validate.mjs\n  windows:',
    '      - name: Validate structure\n        run: node scripts/validate.mjs\n        run: node scripts/changelog-guard.test.mjs\n  windows:',
  );
  const { errors, valid } = await on(broken);
  check('B1a the duplicated `run:` key is reported as invalid YAML', valid === false, JSON.stringify({ valid, errors }));
  check(
    'B1b the message names the duplicated key and where it is',
    errors.some((e) => /invalid YAML/i.test(e) && /run/.test(e) && /line \d+/.test(e)),
    JSON.stringify(errors),
  );
}

// B2. The other half of the incident's cost: no other local gate read ci.yml, so
// the shape had to be checkable WITHOUT a YAML parser on the machine. The same
// duplicate-key shape must therefore also be reported structurally.
{
  const broken = SOUND.replace(
    '      - name: Validate structure\n        run: node scripts/validate.mjs\n  windows:',
    '      - name: Validate structure\n        run: node scripts/validate.mjs\n        run: node scripts/changelog-guard.test.mjs\n  windows:',
  );
  const { errors } = await on(broken);
  check(
    'B2 the duplicated key is also caught structurally (no parser needed)',
    errors.some((e) => /duplicate/i.test(e) && /run/.test(e)),
    JSON.stringify(errors),
  );
}

// C1. A step that runs nothing: it has a name but neither `uses:` nor `run:`.
// GitHub fails this at build time too, and it is the shape a badly-split step
// leaves behind (the fix for the incident was exactly "split one step in two").
{
  const broken = SOUND.replace(
    '      - name: Validate structure\n        run: node scripts/validate.mjs\n  windows:',
    '      - name: Validate structure\n  windows:',
  );
  const { errors } = await on(broken);
  check(
    'C1 a step with neither `uses:` nor `run:` is reported',
    errors.some((e) => /neither/i.test(e)),
    JSON.stringify(errors),
  );
}

// C2. A step with BOTH `uses:` and `run:` — the mirror-image mistake, also a
// build-time failure.
{
  const broken = SOUND.replace(
    '      - name: Validate structure\n        run: node scripts/validate.mjs\n  windows:',
    '      - uses: actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09 # v5\n        run: node scripts/validate.mjs\n  windows:',
  );
  const { errors } = await on(broken);
  check(
    'C2 a step with both `uses:` and `run:` is reported',
    errors.some((e) => /both/i.test(e)),
    JSON.stringify(errors),
  );
}

// D1. No `jobs:` mapping at all — the file would be a no-op workflow that still
// reports "success" on the commit, which is a silent failure by another route.
{
  const broken = 'name: CI\n\non:\n  push:\n    branches: [master]\n';
  const { errors } = await on(broken);
  check('D1 a workflow with no jobs is reported', errors.some((e) => /no `jobs:`/i.test(e)), JSON.stringify(errors));
}

// D2. A job with no steps — same class: a job that cannot fail anything.
// The replacement ENDS the `validate` job's step block at the first step
// (`steps: []` immediately) and so also deletes the `windows:` job's steps key
// as a side effect; `validate` is what the case is about. The previous version
// of this case could not match its own anchor at all — the `name:`/`run:` pair
// sits one step later in SOUND than the pattern assumed — so it asserted against
// an unchanged string and failed on a guard that was already correct. Fixed in
// the TEST, not by bending the artifact (fifth occurrence of this pattern in
// this ledger: suspect the check before the artifact).
{
  const broken = SOUND.replace('    steps:\n      - uses: actions/checkout', '    steps: []\n      - uses: actions/checkout');
  check('D2 the case actually mutates the sound workflow', broken !== SOUND);
  const { errors } = await on(broken);
  check(
    'D2 a job with an empty step list is reported',
    errors.some((e) => /validate/.test(e) && /empty|no steps/i.test(e)),
    JSON.stringify(errors),
  );
}

// F1/F2. A TAB in indentation. YAML forbids tabs as indentation, so a workflow
// carrying one is not parseable — the same class as the duplicated `run:` key
// (the file does not build and no job log exists to read). It is the one member
// of that class the structural walk does NOT catch by construction, because a
// tab-indented step line still reads as a step line: the walk cannot fail on a
// shape it never examines, so the shape gets its own check. F2 is the
// counter-direction — a tab INSIDE a value is legal and must not be flagged.
{
  const broken = SOUND.replace('      - name: Validate structure', '\t- name: Validate structure');
  check('F1 the case actually inserts a tab', broken !== SOUND);
  const { errors, valid } = await on(broken);
  check(
    'F1a tab indentation is reported',
    errors.some((e) => /tab/i.test(e) && /line 1[0-9]/.test(e)),
    JSON.stringify(errors),
  );
  check('F1b a file with tab indentation is not reported as valid YAML', valid === false, JSON.stringify({ valid, errors }));
}
{
  const legal = SOUND.replace('run: node scripts/validate.mjs', 'run: echo "a\tb"');
  const { errors } = await on(legal);
  check(
    'F2 a tab inside a value is NOT reported (tabs are only illegal as indentation)',
    !errors.some((e) => /tab/i.test(e)),
    JSON.stringify(errors),
  );
}

// E1. The real artifact, dogfooded: the committed .github/workflows/ci.yml must
// pass. This is the case that would have caught the incident on the day it
// landed, and it is the one that keeps the guard honest about this repo.
{
  const { readFileSync } = await import('node:fs');
  const { resolve } = await import('node:path');
  const target = resolve(import.meta.dirname, '..', '.github', 'workflows', 'ci.yml');
  const { errors, stats } = await checkWorkflow(readFileSync(target, 'utf8'));
  check(`E1 the committed ci.yml passes (${stats.jobs} job(s), ${stats.steps.length} step(s))`, errors.length === 0, JSON.stringify(errors));
}

// ---- G. M7: boundary-gate suites must run in CI (full-enforcement 04/AC6) ----
// A CI that silently drops a gate suite stays green while the boundary it
// enforced goes unwatched — the v0.1.25/26 darkness in a new shape (there the
// job never built; here the job builds but checks nothing). SOUND already
// carries the gate step; the stripped variant removes one suite from it.
// SOUND_WITH_GATES: the sound baseline already carrying the boundary-gate
// step M7 requires (see SOUND above). The stripped variant removes one suite.
const SOUND_WITH_GATES = SOUND;
{
  const { errors } = await on(SOUND_WITH_GATES);
  check('G1 a workflow running its gate suites reports no missing gate',
    !errors.some((e) => /never runs/i.test(e)), JSON.stringify(errors));
}
{
  const stripped = SOUND_WITH_GATES.replace(' && node scripts/action-gate.test.mjs', '');
  check('G0 the case actually removes a gate step', stripped !== SOUND_WITH_GATES);
  const { errors } = await on(stripped);
  check('G2 a dropped gate suite is reported by name',
    errors.some((e) => /never runs/i.test(e) && /action-gate/.test(e)), JSON.stringify(errors));
}
{
  // G3 generalizes G2 over every M7 ref: strip each gate suite in turn, expect
  // its name in the error. A list M7 cannot fail is a list that cannot protect.
  const refs = [
    'scripts/eval.mjs', 'scripts/action-gate.test.mjs', 'scripts/tna-gate.test.mjs',
    'scripts/tna-gate-v2.test.mjs', 'scripts/tna-store.test.mjs', 'scripts/tna-portable.test.mjs',
    'scripts/gate-hook.test.mjs', 'scripts/ledger-audit.test.mjs',
    'scripts/plugin.test.mjs', 'scripts/eval-adapter.test.mjs',
    'scripts/autonomy-ladder.test.mjs',
    'scripts/stale-probe.test.mjs',
    'scripts/local-judge.test.mjs',
    'scripts/overlay-registry.test.mjs',
    'scripts/spec-scrub.test.mjs',
    'scripts/floor-composer.test.mjs',
    'scripts/onboarding.test.mjs',
    'scripts/receipt-enforcement.test.mjs',
  ];
  for (const ref of refs) {
    const cut = SOUND_WITH_GATES.split(`node ${ref}`).join('');
    if (cut === SOUND_WITH_GATES) { check(`G3 strip case actually removes ${ref}`, false, 'pattern absent'); continue; }
    const { errors } = await on(cut);
    const base = ref.split('/').pop();
    check(`G3 dropping ${base} is reported by name`,
      errors.some((e) => /never runs/i.test(e) && e.includes(base)), JSON.stringify(errors).slice(0, 200));
  }
}

// ---- H. Real YAML parsing, target-aware M7, executed-only M8, all workflows ----
// CI2: a malformed flow node (`contents: [read`) is invalid YAML even when no
// `jobs:` shape is wrong — the old guard reported `valid: null, errors: []`
// and exited 0. The parser verdict must name a real parser and fail the file.
{
  const broken = SOUND.replace('name: CI', 'name: CI\npermissions: contents: [read');
  check('H0 the malformed-YAML case actually mutates the workflow', broken !== SOUND);
  const { valid, errors, stats } = await on(broken);
  check('H1a malformed YAML reports valid:false', valid === false, JSON.stringify({ valid, errors, stats }));
  check(
    'H1b malformed YAML names a real parser and reports the syntax error',
    stats.parser !== 'no YAML parser reachable' && errors.some((e) => /yaml/i.test(e)),
    JSON.stringify({ parser: stats.parser, errors }),
  );
}

// H2: M7 is CI-target only. A release workflow that runs no gate suite is not
// a CI workflow and must not inherit the CI gate list; the CI target still must.
{
  const stripped = SOUND.replace(/node scripts\/(?:eval\.mjs|[a-z0-9-]+\.test\.mjs)/g, 'true');
  check('H2a the stripped workflow actually removes gate scripts', !stripped.includes('scripts/eval.mjs'));
  const release = await checkWorkflow(stripped, { resolveScript: () => null, target: 'release' });
  check(
    'H2b a release-target workflow is not judged by the CI M7 list',
    !release.errors.some((e) => /never runs/i.test(e)),
    JSON.stringify(release.errors),
  );
  const ci = await checkWorkflow(stripped, { resolveScript: () => null, target: 'ci' });
  check(
    'H2c the same workflow with target ci still reports missing gates',
    ci.errors.some((e) => /never runs/i.test(e) && /eval\.mjs/.test(e)),
    JSON.stringify(ci.errors),
  );
}

// H3: M8 counts only executed `run:` commands. A test file mentioned in a YAML
// comment, a step name, or an echo/argument is NOT wired; only a node invocation
// to the suite file is. Use a synthetic repo root with 40 suite files so the
// M8 discovery threshold is met without touching the checkout.
{
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const root = mkdtempSync(join(tmpdir(), 'ci-guard-m8-'));
  try {
    mkdirSync(join(root, 'scripts'), { recursive: true });
    mkdirSync(join(root, '.github', 'workflows'), { recursive: true });
    const names = Array.from({ length: 40 }, (_, i) => `suite-${String(i).padStart(2, '0')}.test.mjs`);
    for (const n of names) writeFileSync(join(root, 'scripts', n), '');
    const unwired = names[39];
    const wired = names.slice(0, 39).map((n) => `node scripts/${n}`).join(' && ');
    const wf = [
      'name: CI',
      'on:',
      '  push:',
      '    branches: [master]',
      'jobs:',
      '  validate:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      `      - name: node scripts/${unwired} (mention in a name, not executed)`,
      '        run: echo scripts/' + unwired,
      `      # node scripts/${unwired}`,
      `      - run: ${wired}`,
      '',
    ].join('\n');
    writeFileSync(join(root, '.github', 'workflows', 'ci.yml'), wf);
    const { errors } = await checkWorkflow(wf, { root, target: 'ci', resolveScript: () => null });
    check(
      'H3a a suite mentioned only in comments/names/echo is reported unwired',
      errors.some((e) => /never runs 1 suite/.test(e) && e.includes(unwired)),
      JSON.stringify(errors),
    );
    check(
      'H3b executed run steps still count as wired (no false positives)',
      !errors.some((e) => names.slice(0, 39).some((n) => e.includes(n))),
      JSON.stringify(errors),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// H4: Every committed workflow file is validated, with target inferred from its
// name: ci.yml gets M7, release.yml and deploy-pages.yml pass structurally and
// syntactically without inheriting CI-only gate requirements.
{
  const { readFileSync } = await import('node:fs');
  const { resolve } = await import('node:path');
  const workflows = [
    ['ci.yml', 'ci'],
    ['release.yml', 'release'],
    ['deploy-pages.yml', 'pages'],
  ];
  for (const [file, target] of workflows) {
    const full = resolve(import.meta.dirname, '..', '.github', 'workflows', file);
    const { errors, valid, stats } = await checkWorkflow(readFileSync(full, 'utf8'), { target });
    check(
      `H4 ${file} is valid YAML and structurally buildable (${stats.jobs} job(s), ${stats.steps.length} step(s))`,
      errors.length === 0 && valid === true,
      JSON.stringify({ valid, parser: stats.parser, errors }),
    );
  }
}

// ---- W. Windows job scope is honest and explicit (CI4) ----
// The windows job runs a small portable subset, not the full validate job. Its
// name, comment and CONTRIBUTING description must say "smoke" and must not
// claim full validation (the audit and CI proof runs are Linux-only).
{
  const { readFileSync } = await import('node:fs');
  const { resolve } = await import('node:path');
  const ciText = readFileSync(resolve(import.meta.dirname, '..', '.github', 'workflows', 'ci.yml'), 'utf8');
  const block = /\n  windows:\n([\s\S]*?)(?=\n  [a-z][\w-]*:\n|$)/.exec(ciText)?.[1] ?? '';
  check('W0 the windows job block is present', block.length > 0);
  const name = /^\s+name:\s*(.+)$/m.exec(block)?.[1]?.trim() ?? '';
  check(
    'W1 the windows job is named as a smoke subset, not "Validate on Windows"',
    /windows smoke/i.test(name) && !/validate on windows/i.test(name),
    name,
  );
  const runs = [...block.matchAll(/^\s+run:\s*(.+)$/gm)].map((m) => m[1].trim());
  const expected = [
    'node scripts/validate.mjs',
    'node scripts/eval.mjs',
    'node scripts/vacuous-success-guard.test.mjs',
    'node scripts/tickets.test.mjs',
    'node scripts/doctor.test.mjs',
  ];
  check(
    'W2 the windows smoke step list matches its documented scope',
    JSON.stringify(runs) === JSON.stringify(expected),
    JSON.stringify(runs),
  );
  check(
    'W3 the workflow comment states the Linux-only audit/full-validate boundary',
    /Linux-only/i.test(block) && /not verified/i.test(block),
  );
  const contrib = readFileSync(resolve(import.meta.dirname, '..', 'CONTRIBUTING.md'), 'utf8');
  const section = /\*\*`windows`\*\*([\s\S]*?)(?=\n\*\*|\nIf any fails)/.exec(contrib)?.[1] ?? '';
  check(
    'W4 CONTRIBUTING describes the Windows smoke scope honestly',
    /Windows smoke/i.test(section) && /not the full `validate` job/i.test(section) && /Linux-only/i.test(section),
    section.slice(0, 300),
  );
}

// ---- J. CI hygiene and bounds (CI5) ----
// The validate job must not repeat the same run command (file-budget.test was
// listed twice), PR runs must cancel superseded runs, and every job carries a
// timeout so a hung suite cannot burn the default six hours.
{
  const { readFileSync } = await import('node:fs');
  const { resolve } = await import('node:path');
  const { parseSteps } = await import('./tna-ci.mjs');
  const ciText = readFileSync(resolve(import.meta.dirname, '..', '.github', 'workflows', 'ci.yml'), 'utf8');

  const steps = parseSteps(ciText);
  const seen = new Map();
  for (const s of steps) seen.set(s.run, (seen.get(s.run) || 0) + 1);
  const duplicates = [...seen.entries()].filter(([, n]) => n > 1);
  check('J1 the validate job has no duplicate identical run command', duplicates.length === 0, JSON.stringify(duplicates));
  check(
    'J1b the file-budget self-test still runs exactly once after dedupe',
    seen.get('node scripts/file-budget.test.mjs') === 1,
    JSON.stringify([...seen.entries()].filter(([k]) => k.includes('file-budget'))),
  );

  const conc = /\nconcurrency:\n([\s\S]*?)(?=\n[a-z])/.exec(ciText)?.[1] ?? '';
  check('J2 state a concurrency group', /\bconcurrency:/.test(ciText) && /^\s+group:/m.test(conc), conc);
  check(
    'J2b cancel-in-progress applies to pull_request runs',
    /cancel-in-progress:\s*\$\{\{\s*github\.event_name\s*==\s*'pull_request'\s*\}\}/.test(conc),
    conc,
  );

  const scanJobs = (text) => [...(text.split(/(?:^|\n)jobs:\n/)[1] ?? '')
    .matchAll(/^  ([a-z][\w-]*):/gm)].map((m) => m[1]);
  const awkwardCi = 'jobs:\n  validate:\n    name: A\n    runs-on: ubuntu-latest\n    timeout-minutes: 5\n  hidden:\n    # comment\n    timeout-minutes: 5\n    runs-on: ubuntu-latest\n';
  check('J3a the job scan includes comment-first and non-name-first jobs',
    scanJobs(awkwardCi).includes('hidden'), JSON.stringify(scanJobs(awkwardCi)));
  const declaredJobs = scanJobs(ciText);
  check('J3b the CI job set is pinned',
    JSON.stringify(declaredJobs) === JSON.stringify(['validate', 'validate-shard-2', 'hooks', 'windows']),
    JSON.stringify(declaredJobs));
  for (const job of declaredJobs) {
    const block = new RegExp(`\\n  ${job}:\\n([\\s\\S]*?)(?=\\n  [a-z][\\w-]*:\\n|$)`).exec(ciText)?.[1] ?? '';
    const timeout = /^\s+timeout-minutes:\s*([1-9]\d*)\s*$/m.exec(block)?.[1];
    check(`J3 job ${job} has a positive timeout-minutes`, timeout != null, block.slice(0, 120));
  }

  const hooksBlock = /\n  hooks:\n([\s\S]*?)(?=\n  [a-z][\w-]*:\n|$)/.exec(ciText)?.[1] ?? '';
  check(
    'J4 the hooks job avoids re-running the full pre-commit suite for the rejected-message case',
    /msg-only-hooks/.test(hooksBlock) && /commit-msg/.test(hooksBlock),
  );
}

console.log(`\n${failures === 0 ? 'PASS' : 'FAIL'}: ${failures} failing expectation(s)`);
process.exit(failures === 0 ? 0 : 1);
