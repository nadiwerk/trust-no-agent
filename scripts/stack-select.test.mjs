#!/usr/bin/env node
/**
 * Fail-first test for scripts/stack-select.mjs — the prompt-admission stack
 * selector that attaches skills to matching prompts (spec:
 * docs/specs/slice-it.md, ticket 01-stack-select-signal).
 *
 * Zero dependencies. Run: node scripts/stack-select.test.mjs
 * Exit 0 = all expectations hold. Exit 1 = rule drift.
 *
 * Seam: stackSkillsForPrompt(text) — a pure function taking prompt text and
 * returning the skill names to attach. Expected verdicts are hand-written
 * literals derived from the spec's intent (spec §AC8), never from running
 * the code.
 */
import { stackSkillsForPrompt, mergeStackSkills } from './stack-select.mjs';

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

// ---- A. Split/breakdown prompts emit slice-it (spec §AC8) ----
{
  const cases = [
    'split this work into tickets and branches',
    'pecah pekerjaan ini jadi tiket dan PR',
    'break this down into reviewable chunks',
    'usulkan pemecahan kerja berdasarkan tiket, branch, worktree',
  ];
  for (const prompt of cases) {
    check(`A emits slice-it for: "${prompt.slice(0, 48)}..."`,
      stackSkillsForPrompt(prompt).includes('slice-it'),
      JSON.stringify(stackSkillsForPrompt(prompt)));
  }
}

// ---- B. slice-it attaches alongside the small-PRs stack, never duplicated ----
{
  const v = stackSkillsForPrompt('split this PR into reviewable chunks');
  check('B1 slice-it present with engineering-small-prs',
    v.includes('slice-it') && v.includes('engineering-small-prs'),
    JSON.stringify(v));
  check('B2 no duplicate slice-it entries',
    v.filter((n) => n === 'slice-it').length === 1, JSON.stringify(v));
}

// ---- C. Unrelated prompts do not emit slice-it ----
{
  const negatives = [
    'fix the typo in the README',
    'babysit this PR',
    'write a failing test for the parser',
  ];
  for (const prompt of negatives) {
    check(`C no slice-it for: "${prompt}"`,
      !stackSkillsForPrompt(prompt).includes('slice-it'),
      JSON.stringify(stackSkillsForPrompt(prompt)));
  }
}

// ---- D. The injected mandate carries the cheap-path escape ----
// Feedback (ads-tracker, 2026-11-29): the mandate forced a FULL skill load for
// every keyword hit — pure load cost on clearly-irrelevant matches. A skill's
// description is already in context; when it makes non-applicability obvious,
// declaring "tidak berlaku" must be a legal substitute for loading the body.
{
  const { readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const idx = readFileSync(join(process.cwd(), '.opencode', 'plugins', 'tna-gate', 'index.js'), 'utf8');
  check('D1 injected mandate offers the declared-not-applicable path',
    /tidak berlaku/i.test(idx),
    'index.js <tna-stack> text must let a clearly-irrelevant description stand in for a full load');
}

// ---- E. Local-rules seam — adopters route skills upstream cannot ship ----
// Feedback (ads-tracker, 2026-11-30): RULES is byte-identical across installs,
// so a project-mandated skill (benchmark-checklist, webapp-testing) can never
// be routed without forking the table. The seam: an optional local file
// exporting `stackSkillsLocalForPrompt(text)` — merged, deduped, fail-open.
{
  const { readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  check('E1 mergeStackSkills dedupes overlay names against base',
    JSON.stringify(mergeStackSkills(['a', 'b'], ['b', 'c'])) === JSON.stringify(['a', 'b', 'c']),
    JSON.stringify(mergeStackSkills(['a', 'b'], ['b', 'c'])));
  check('E2 mergeStackSkills tolerates a missing overlay (fail-open)',
    JSON.stringify(mergeStackSkills(['a'], null)) === JSON.stringify(['a']));
  check('E3 overlay contract name is part of the shared module',
    /stackSkillsLocalForPrompt/.test(
      readFileSync(join(process.cwd(), 'scripts', 'stack-select.mjs'), 'utf8')),
    'scripts/stack-select.mjs must document the overlay export name');
  const idx = readFileSync(join(process.cwd(), '.opencode', 'plugins', 'tna-gate', 'index.js'), 'utf8');
  check('E4 opencode port resolves the project-local rules file',
    /\.opencode[^\n]*stack-select\.local\.mjs|stack-select\.local\.mjs/.test(idx),
    'index.js must resolve <project>/.opencode/stack-select.local.mjs');
}

// ---- F. Dismissed state — the cheap-path must be recordable by ports ----
// Feedback (ads-tracker, 2026-11-30): enforcement ports record {suggested,
// loaded} and have no channel for "judged clearly irrelevant" — the only
// escapes are a full load or one blocked tool call counted as failed. The
// shared contract names a third state: the agent emits `Dismissed: <names>`
// inside any tool call input; ports record it and never block on those names.
{
  const { readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  check('F1 shared module documents the Dismissed sentinel + state',
    /Dismissed:/.test(readFileSync(join(process.cwd(), 'scripts', 'stack-select.mjs'), 'utf8')),
    'scripts/stack-select.mjs must name the Dismissed: sentinel and its state');
  const idx = readFileSync(join(process.cwd(), '.opencode', 'plugins', 'tna-gate', 'index.js'), 'utf8');
  check('F2 injected mandate tells the agent how to declare dismissal',
    /Dismissed:/.test(idx),
    'index.js <tna-stack> text must name the Dismissed: declaration');
  check('F3 compat docs carry the convention for enforcement ports',
    /Dismissed:/.test(readFileSync(join(process.cwd(), 'docs', 'compatibility.md'), 'utf8')),
    'docs/compatibility.md must document the dismissed-state contract');
}

// ---- G. The injected mandate is bounded (slim-tna A1) ----
// The <tna-stack> text is appended to EVERY prompt that matches a route — a
// ~460-char injection is a per-turn token tax (measured 2026-11-30). The
// contract that stays: name the skills, the load-or-dismiss choice, and the
// `Dismissed:` declaration. The rest is narration.
{
  const { readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const idx = readFileSync(join(process.cwd(), '.opencode', 'plugins', 'tna-gate', 'index.js'), 'utf8');
  const literal = idx.match(/<tna-stack>[\s\S]*?<\/tna-stack>/)?.[0] ?? '';
  check('G1 the injected <tna-stack> mandate stays inside the context budget',
    literal.length > 0 && literal.length <= 300,
    `len=${literal.length} :: ${literal.slice(0, 120)}`);
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
