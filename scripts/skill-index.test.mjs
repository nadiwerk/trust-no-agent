#!/usr/bin/env node
/**
 * Fail-first test for scripts/skill-index.mjs — the registry-driven skill
 * index that replaces stack-select's fixed RULES table as the recall layer.
 *
 * Zero dependencies. Run: node scripts/skill-index.test.mjs
 * Exit 0 = all expectations hold. Exit 1 = drift.
 *
 * Seam: pure functions over hand-written fixtures — discovery is tested
 * against a temp-dir tree, extraction/scoring against literal descriptions,
 * never against the live device state (which drifts).
 */
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  discoverSkills, extractTriggers, buildIndex, indexSkillsForPrompt,
} from './skill-index.mjs';

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

// ---- A. Discovery finds skills and parses frontmatter ----
{
  const root = mkdtempSync(join(tmpdir(), 'skidx-'));
  mkdirSync(join(root, 'alpha'), { recursive: true });
  mkdirSync(join(root, 'beta'), { recursive: true });
  writeFileSync(join(root, 'alpha', 'SKILL.md'),
    '---\nname: alpha\ndescription: Use when testing alpha things.\n---\nbody\n');
  writeFileSync(join(root, 'beta', 'SKILL.md'),
    '---\nname: beta\ndescription: "Use for /beta, \'beta this\', or parallel coverage."\n---\nbody\n');
  const found = discoverSkills([root]);
  check('A1 both skills discovered', found.length === 2, JSON.stringify(found.map((s) => s.name)));
  const beta = found.find((s) => s.name === 'beta');
  check('A2 quoted description parsed', beta && beta.description.includes('parallel coverage'),
    beta ? beta.description : 'missing');
  check('A3 alpha description parsed', found.find((s) => s.name === 'alpha')?.description.includes('testing alpha'),
    JSON.stringify(found[0]));
  rmSync(root, { recursive: true, force: true });
}

// ---- B. Extraction pulls slash-commands, quoted phrases, and terms ----
{
  const t = extractTriggers("Use for /arena, 'arena this', 'throw it in the arena', or when one attempt at a non-trivial artifact would lock in the wrong shape.");
  check('B1 slash command extracted', t.slash.includes('/arena'), JSON.stringify(t.slash));
  check('B2 quoted phrase extracted', t.phrases.includes('arena this'), JSON.stringify(t.phrases));
  check('B3 second quoted phrase extracted', t.phrases.includes('throw it in the arena'), JSON.stringify(t.phrases));
  check('B4 significant term extracted', t.terms.includes('artifact') || t.terms.includes('candidates') || t.terms.length > 0,
    JSON.stringify(t.terms));
  check('B5 stopwords absent', !t.terms.includes('when') && !t.terms.includes('with') && !t.terms.includes('the'),
    JSON.stringify(t.terms));
}

// ---- C. Matching: phrase hit beats term hit; noise stays silent ----
{
  const skills = [
    { name: 'swarm', description: "Fan out N parallel workers. Use for /swarm, 'swarm this', or parallel coverage, races, gauntlets." },
    { name: 'teach', description: 'Explain a body of work plainly so a person actually understands it. Use for teach me this, help me really understand X.' },
    { name: 'breakpoint', description: 'Use when the user wants a plan stress-tested, is starting a large feature, or says "interview me".' },
  ];
  const idx = buildIndex(skills);
  const v1 = indexSkillsForPrompt('swarm this refactor across 6 workers', idx);
  check('C1 slash/phrase prompt hits swarm', v1.includes('swarm'), JSON.stringify(v1));
  const v2 = indexSkillsForPrompt('interview me before we build this', idx);
  check('C2 quoted-phrase prompt hits breakpoint', v2.includes('breakpoint'), JSON.stringify(v2));
  const v3 = indexSkillsForPrompt('explain how the parser works so I understand it', idx);
  check('C3 understand-prompt hits teach', v3.includes('teach'), JSON.stringify(v3));
  const v4 = indexSkillsForPrompt('what time is it in Jakarta', idx);
  check('C4 unrelated prompt stays silent', v4.length === 0, JSON.stringify(v4));
}

// ---- D. Cap and dedupe ----
{
  const skills = [];
  for (let i = 0; i < 8; i++) {
    skills.push({ name: 'par' + i, description: "Use for parallel coverage of independent work items, fan out workers." });
  }
  const idx = buildIndex(skills);
  const v = indexSkillsForPrompt('fan out parallel workers for this coverage', idx);
  check('D1 cap at 3', v.length <= 3, JSON.stringify(v));
  check('D2 no duplicates', new Set(v).size === v.length, JSON.stringify(v));
}

// ---- E. Dedupe by name across roots: first root wins ----
{
  const r1 = mkdtempSync(join(tmpdir(), 'skidx-a'));
  const r2 = mkdtempSync(join(tmpdir(), 'skidx-b'));
  mkdirSync(join(r1, 'dup'), { recursive: true });
  mkdirSync(join(r2, 'dup'), { recursive: true });
  writeFileSync(join(r1, 'dup', 'SKILL.md'), '---\nname: dup\ndescription: project local copy.\n---\n');
  writeFileSync(join(r2, 'dup', 'SKILL.md'), '---\nname: dup\ndescription: user level copy.\n---\n');
  const found = discoverSkills([r1, r2]);
  check('E1 dedupe to one', found.length === 1, JSON.stringify(found.length));
  check('E2 first root wins', found[0]?.description.includes('project local'), found[0]?.description);
  rmSync(r1, { recursive: true, force: true });
  rmSync(r2, { recursive: true, force: true });
}


// ---- F. Use-clause extraction stops at the em-dash — action lists are not triggers ----
{
  const tr = extractTriggers('Use when the user types /setup-tna, asks to install or onboard trust-no-agent here, or a fresh-install signature appears — runs consent, router copy, skill mapping, and a doctor proof.');
  check('F1 em-dash action list excluded', !tr.phrases.some((p) => p.includes('skill mapping')), JSON.stringify(tr.phrases));
  check('F2 trigger side survives', tr.phrases.some((p) => p.includes('install')) || tr.phrases.some((p) => p.includes('fresh-install')), JSON.stringify(tr.phrases));
}

// ---- G. Meta-discussion suppresses weak-only hits ----
{
  const skills = [
    { name: 'setup-tna', description: 'Use when the user types /setup-tna, asks to install or onboard trust-no-agent here, or a fresh-install signature appears.' },
  ];
  const idx = buildIndex(skills);
  const v = indexSkillsForPrompt('skill mapping itu apa, dan bagaimana install bekerja?', idx);
  check('G1 meta-discussion stays silent', !v.includes('setup-tna'), JSON.stringify(v));
  const direct = indexSkillsForPrompt('please install trust-no-agent here and onboard this repo', idx);
  check('G2 direct request still fires', direct.includes('setup-tna'), JSON.stringify(direct));
}

// ---- H. Gate-managed skills never appear in advisory output ----
{
  const skills = [
    { name: 'root-cause', description: 'Use when the user reports a bug, error, failure: broken, sometimes fails, why is this happening.' },
    { name: 'swarm', description: "Use for /swarm, 'swarm this', or parallel coverage." },
  ];
  const idx = buildIndex(skills);
  const v = indexSkillsForPrompt('the build is broken, why is this happening', idx);
  check('H1 gate-managed excluded from advisory', !v.includes('root-cause'), JSON.stringify(v));
  const v2 = indexSkillsForPrompt('swarm this broken thing', idx);
  check('H2 non-gated skills unaffected', v2.includes('swarm'), JSON.stringify(v2));
}

console.log(failures ? `${failures} FAILURE(S)` : 'PASS: 0 failing expectation(s)');
process.exit(failures ? 1 : 0);
