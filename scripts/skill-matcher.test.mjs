#!/usr/bin/env node
/**
 * Fail-first tests for the registry-driven multilingual skill matcher
 * (v1.1.0 ticket 2). Run: node scripts/skill-matcher.test.mjs
 */

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

// ---- R. Registry-driven multilingual matcher (v1.1.0 ticket 2) ----
// Seam agreed before implementation: matchSkillTriggers(text, skills) is a
// pure function over a prompt plus scanner entries. It performs no discovery
// itself; hook-time scanning/injection belongs to ticket 3. Expected verdicts
// below are intent-derived literals from the approved ticket table:
// "buatkan test" -> expect-fail, a matching non-tna trigger -> that skill,
// neutral input -> silence.
{
  const direct = await import('./skill-matcher.mjs');
  const mod = await import('./mandatory-gate.mjs');
  const match = mod.matchSkillTriggers;
  const { recommendSkillsForPrompt } = await import('./skill-recommendation.mjs');
  const setup = (prompt) => recommendSkillsForPrompt(prompt, { roots: ['skills/meta'] }).hits.some(h => h.name === 'setup-tna');
  for (const prompt of ['trust no agent', 'audit plugin trust-no-agent', 'evaluasi trust no agent', 'jangan install trust no agent',
    'install node, then audit trust no agent', 'audit trust no agent; install Python', 'pasang node, evaluasi trust no agent',
    'audit trust-no-agent installation', 'review trust-no-agent setup', 'audit instalasi trust no agent',
    'install node and audit trust no agent', 'pasang Node dan evaluasi trust-no-agent',
    'install Node for the trust-no-agent project', 'pasang Node untuk proyek trust-no-agent',
    'audit the trust-no-agent setup', 'review setup for trust-no-agent', 'install Node for trust-no-agent']) {
    check(`no onboarding for ${prompt}`, !setup(prompt));
  }
  for (const prompt of ['/setup-tna', 'install trust no agent', 'pasang trust-no-agent', 'onboard trust-no-agent here',
    'fresh-install signature', 'audit Node, then install trust-no-agent', 'install the trust-no-agent plugin',
    'tolong pasangkan plugin trust no agent', 'setup trust-no-agent', 'set up trust no agent',
    'audit Node and install trust-no-agent', 'tolong lakukan instalasi trust-no-agent',
    'install trust-no-agent for code review', 'install trust-no-agent after the audit',
    'pasang trust-no-agent setelah audit', 'install and configure trust-no-agent', 'pasang dan konfigurasi trust no agent']) {
    check(`preserve onboarding for ${prompt}`, setup(prompt));
  }
  check('R0 matchSkillTriggers is exported as a function', typeof match === 'function');
  check('R0b mandatory-gate re-exports the skill-matcher seam', match === direct.matchSkillTriggers);

  if (typeof match === 'function') {
    const registry = [
      {
        name: 'expect-fail',
        description: 'Test-driven development. Use when the user asks to write tests, verify behavior, or prove something is correct.',
        triggers: ['write tests', 'verify behavior', 'prove something is correct'],
      },
      {
        name: 'dep-scout',
        description: 'Scout packages before adopting. Use when evaluating dependencies or memilih library.',
        triggers: ['evaluating dependencies', 'memilih library'],
      },
      {
        name: 'release-notes',
        description: 'Draft release notes. Use when drafting release notes.',
        triggers: ['drafting release notes'],
      },
      {
        name: 'parser-noise',
        description: 'Noise fixture for one-word scanner artifacts.',
        triggers: ['parsers'],
      },
      {
        name: 'writing-noise',
        description: 'Noise fixture for synonymous one-word scanner artifacts.',
        triggers: ['creating', 'when writing'],
      },
      {
        name: 'swarm',
        description: 'Fan out workers. Use for /swarm, \'swarm this\', or parallel coverage.',
        triggers: ["'swarm this", 'parallel coverage'],
      },
      {
        name: 'breakpoint',
        description: 'Interview before large features. Use when the user says "interview me".',
        triggers: ['says "interview me" — interview them until shared understanding is reached'],
      },
    ];
    const namesFor = (prompt) => match(prompt, registry).map((hit) => hit.name);

    {
      const hits = match('buatkan test untuk parser ini', registry);
      check('R1 Indonesian affix+s synonym prompt recommends expect-fail',
        hits.length > 0 && hits[0].name === 'expect-fail', JSON.stringify(hits));
      check('R1b hit carries the matched trigger as evidence',
        hits.length > 0 && Array.isArray(hits[0].matched) && hits[0].matched.includes('write tests'),
        JSON.stringify(hits));
    }

    check('R2 Indonesian synonym prompt matches an English non-tna trigger',
      namesFor('tolong evaluasi dependensi paket ini').includes('dep-scout'),
      JSON.stringify(namesFor('tolong evaluasi dependensi paket ini')));
    check('R3 Indonesian trigger text matches directly',
      namesFor('saya sedang memilih library untuk parser').includes('dep-scout'),
      JSON.stringify(namesFor('saya sedang memilih library untuk parser')));
    check('R4 neutral prompt stays silent',
      match('what time is it in Jakarta?', registry).length === 0,
      JSON.stringify(match('what time is it in Jakarta?', registry)));
    check('R5 Indonesian negation suppresses the declined skill',
      !namesFor('jangan buatkan test untuk parser ini').includes('expect-fail'),
      JSON.stringify(namesFor('jangan buatkan test untuk parser ini')));
    check('R5b English negation suppresses the declined skill',
      !namesFor('no need to write tests for this').includes('expect-fail'),
      JSON.stringify(namesFor('no need to write tests for this')));
    check('R6 one shared common word is not enough',
      !namesFor('write documentation for the parser').includes('expect-fail'),
      JSON.stringify(namesFor('write documentation for the parser')));
    check('R7 plural and punctuation variation still match',
      namesFor('Write unit tests, please.').includes('expect-fail'),
      JSON.stringify(namesFor('Write unit tests, please.')));
    check('R8 unrelated multiword prompt does not reach half of a trigger',
      !namesFor('release the build artifacts').includes('release-notes'),
      JSON.stringify(namesFor('release the build artifacts')));
    check('R9 one-word scanner artifacts do not recommend on incidental nouns',
      !namesFor('buatkan test untuk parser ini').includes('parser-noise'),
      JSON.stringify(namesFor('buatkan test untuk parser ini')));
    check('R9b synonymous one-word scanner artifacts do not recommend on shared verbs',
      !namesFor('buatkan test untuk parser ini').includes('writing-noise'),
      JSON.stringify(namesFor('buatkan test untuk parser ini')));
    check('R10 author-quoted trigger shorthand remains a strong match',
      namesFor('swarm this refactor across 6 workers').includes('swarm'),
      JSON.stringify(namesFor('swarm this refactor across 6 workers')));
    check('R10b closed quoted trigger inside noisy scanner text remains a strong match',
      namesFor('interview me before we build this').includes('breakpoint'),
      JSON.stringify(namesFor('interview me before we build this')));
    check('R11 a significant word inside a quoted trigger is not enough by itself',
      !namesFor('i have a job interview tomorrow').includes('breakpoint'),
      JSON.stringify(namesFor('i have a job interview tomorrow')));
    check('R11b swarm as an ordinary noun is not the quoted swarm command',
      !namesFor('the swarm of bees moved').includes('swarm'),
      JSON.stringify(namesFor('the swarm of bees moved')));
    check('R12 Indonesian base-form synonym tulis matches an English trigger',
      namesFor('tulis test untuk parser ini').includes('expect-fail'),
      JSON.stringify(namesFor('tulis test untuk parser ini')));
    check('R12b Indonesian me- synonym menulis matches an English trigger',
      namesFor('menulis test untuk parser ini').includes('expect-fail'),
      JSON.stringify(namesFor('menulis test untuk parser ini')));
    check('R13 Indonesian kan-form synonyms still match after the raw-first lookup',
      namesFor('tuliskan test untuk parser ini').includes('expect-fail'),
      JSON.stringify(namesFor('tuliskan test untuk parser ini')));
  }
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
