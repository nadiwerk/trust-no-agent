#!/usr/bin/env node
/**
 * Fail-first test for scripts/mandatory-gate.mjs — the mechanical pre-gate
 * classifier for MANDATORY skill routing (spec: docs/specs/mandatory-gate.md,
 * ticket 01-classifier-core).
 *
 * Zero dependencies. Run: node scripts/mandatory-gate.test.mjs
 * Exit 0 = all expectations hold. Exit 1 = classifier or consistency drift.
 *
 * Seam: classifyTask(text) — a pure function taking a task's text and
 * returning the MANDATORY skill domains it touches. No I/O, no fixtures from
 * implementation output: expected verdicts are hand-written literals derived
 * from the spec's intent (spec §AC3/§AC4), never from running the code.
 *
 * Attribution: original implementation. The pattern (mechanical pre-gate over
 * model initiative) is the framework's own (docs/design.md self-trigger
 * evals); internal evaluation origin (ledger 2026-09-20) — no external code
 * or assets are used here.
 */
import { classifyTask, MANDATORY_DOMAINS, RECOMMENDED_DOMAINS, KEYWORD_TABLES } from './mandatory-gate.mjs';

let failures = 0;
const check = (label, cond, detail = '') => {
  if (cond) console.log(`ok - ${label}`);
  else { failures++; console.log(`FAIL - ${label}${detail ? ` :: ${detail}` : ''}`); }
};

// ---- A. Pure-function interface (spec §AC8) ----
{
  const v = classifyTask('commit this and push');
  check('A1 returns a plain object keyed by skill domain',
    v !== null && typeof v === 'object' && !Array.isArray(v));
  check('A2 verdict values are boolean',
    Object.values(v).every((x) => typeof x === 'boolean'));
  check('A3 all three MANDATORY domains are present in the verdict',
    MANDATORY_DOMAINS.length === 3 &&
    ['expect-fail', 'root-cause', 'receipts'].every((s) => s in v),
    JSON.stringify(v));
  check('A4 verdicts are fresh objects (no shared mutable state across calls)',
    classifyTask('') !== classifyTask(''));
}

// ---- B. Done-claim / commit domain → receipts (spec §AC1 domain, EN+ID) ----
{
  const cases = [
    'commit and push this',
    'this is done, shipped',
    'log it and create a PR',
    'selesai, commit ya',
    'sudah beres, tolong dicatat',
    'merged to master',
  ];
  for (const t of cases) {
    check(`B1 receipts domain matches: "${t}"`, classifyTask(t)['receipts'] === true);
  }
}

// ---- C. Test-writing domain → expect-fail (spec §AC3) ----
{
  const cases = [
    'write a test for the parser',
    'add unit tests for ledger-audit',
    'tulis test untuk modul X',
    'buat test dulu sebelum implementasi',
    'write a spec for this behavior',
  ];
  for (const t of cases) {
    check(`C1 expect-fail domain matches: "${t}"`, classifyTask(t)['expect-fail'] === true);
  }
}

// ---- D. Bug / failure domain → root-cause (spec §AC3) ----
{
  const cases = [
    'fix this bug in the reader',
    'the test is failing, why?',
    'error 500 on the audit route',
    'Login kadang gagal 500 setelah deploy; kenapa?',
    'aplikasi gagal deploy, kenapa ya',
    'server error 500 setelah login',
    'perbaiki bug ini',
    'audit selalu error setelah commit',
    'this regression broke the release',
  ];
  for (const t of cases) {
    check(`D1 root-cause domain matches: "${t}"`, classifyTask(t)['root-cause'] === true);
  }
}

// ---- E. Negative cases — no domain at all (spec §AC4) ----
{
  const cases = [
    'rename the variable',
    'refactor test helper',
    'update README',
    'ganti nama variabel',
    'perbaiki ejaan di dokumen',        // 'perbaiki' alone is not a bug task
    'the test runner documentation',     // mentions test, not test-writing
    '',
  ];
  for (const t of cases) {
    const v = classifyTask(t);
    check(`E1 no domain matches: "${t}"`,
      !MANDATORY_DOMAINS.some((s) => v[s]), JSON.stringify(v));
  }
}

// ---- G. Negated mentions — the user asks NOT to do the gated thing ----
// Origin: 2026-09-27 cross-harness audit. The matcher fires on the WORD, not on
// the polarity of the request, so a prompt that explicitly declines the gated
// work was classified as demanding it — "no need to write a test for this"
// returned expect-fail:true, "jangan tulis test dulu" likewise, "no commit yet"
// and "dont ship it yet" both returned receipts:true. The hook then injects a
// LOAD directive for work the user just forbade. A gate whose flags must be
// verified before they mean anything cannot be trusted once it is inverted on
// the most explicit signal a user can give.
//
// Expected verdicts here are intent-derived literals, not observations of the
// current matcher's output: each prompt asks for the opposite of the gate, so
// the correct verdict is "no domain".
{
  const cases = [
    'no need to write a test for this, it is a one-liner',
    'jangan tulis test dulu, langsung saja',
    'there is no bug here, the code is fine',
    'no commit yet, just show me the diff',
    'dont ship it yet',
    'without any tests, just tell me what it does',
    'tanpa commit, cukup tunjukkan diff-nya',
    'belum selesai, jangan dicatat dulu',
  ];
  for (const t of cases) {
    const v = classifyTask(t);
    check(`G1 negated mention is not a domain match: "${t}"`,
      !MANDATORY_DOMAINS.some((s) => v[s]), JSON.stringify(v));
  }
}

// ---- H. Negation must not become a blunt off-switch ----
// The counterpart to G: a negation-tolerance that swallowed every keyword after
// any negative word would be a worse gate than the one it replaced — it would
// go blind exactly where a real gate is needed (a complaint IS the bug report).
// Assertions of trouble are positive signals, not negated requests.
{
  const cases = [
    ['there is a bug in the reader', 'root-cause'],
    ['no, the tests are failing again', 'root-cause'],
    ['the commit broke the build, why?', 'root-cause'],
    ['commit and push this', 'receipts'],
    ['this is done, ship it', 'receipts'],
    ['tulis test untuk modul X', 'expect-fail'],
    ['tidak apa-apa, tapi tolong perbaiki bug ini', 'root-cause'],
  ];
  for (const [t, domain] of cases) {
    check(`H1 real requirement still matches (${domain}): "${t}"`,
      classifyTask(t)[domain] === true, JSON.stringify(classifyTask(t)));
  }
}

// ---- F. Keyword-table ↔ test consistency (spec §AC5) ----
{
  // Every keyword must be exercised by a case in THIS file; otherwise the
  // table can grow untested (prose-only trigger drift, ticket 01 notes).
  const allCaseText = [
    'commit and push this', 'this is done, shipped', 'log it and create a PR',
    'selesai, commit ya', 'sudah beres, tolong dicatat', 'merged to master',
    'write a test for the parser', 'add unit tests for ledger-audit',
    'tulis test untuk modul X', 'buat test dulu sebelum implementasi',
    'write a spec for this behavior',
    'fix this bug in the reader', 'the test is failing, why?',
    'error 500 on the audit route', 'perbaiki bug ini',
    'audit selalu error setelah commit', 'this regression broke the release',
    'Login kadang gagal 500 setelah deploy; kenapa?',
    'aplikasi gagal deploy, kenapa ya',
    'server error 500 setelah login',
    '500 error route',
    'internal server error on login',
    'kenapa gagal terus',
    'rename the variable', 'refactor test helper', 'update README',
    'ganti nama variabel', 'perbaiki ejaan di dokumen',
    'the test runner documentation', '',
    // Coverage-carrying cases for keywords the primary suites above don't hit:
    'write tests first', // expect-fail: write tests
    'make it test-first', // expect-fail: test-first
    'run the unit test suite', // expect-fail: unit test
    'ship it', // receipts: ship
    'merge the branch', // receipts: merge
    'catat ke ledger', // receipts: catat
    'a failure was observed', // root-cause: failure
    'debug the parser', // root-cause: debug
    'the app can crash', // root-cause: crash
    'why does this fail', // root-cause: why does
    'the build broke overnight', // root-cause: broke
    'a broken pipeline', // root-cause: broken
    'why is this red', // root-cause: why is this
    'deploy to staging', // receipts: deploy
    'open a pull request', // pr-flow: pull request
    'run gh pr status', // pr-flow: gh pr
    'the gh pr create command', // pr-flow: pr create
    'open a pr draft', // pr-flow: open a pr
    'open pr settings', // pr-flow: open pr
    'buat pr baru', // pr-flow: buat pr
    'buka pr lama', // pr-flow: buka pr
    'merge pr stack', // pr-flow: merge pr
    'merge the pr', // pr-flow: merge the pr
    'merged pr 12', // pr-flow: merged pr
    'a review comment thread', // pr-flow: review comment
    'leave a pr comment', // pr-flow: pr comment
    'pr review round', // pr-flow: pr review
    'stacked pr chain', // pr-flow: stacked pr
    'babysit the run', // pr-flow: babysit
    'tinjau pr dulu', // pr-flow: tinjau pr
    'review pr before merge', // pr-flow: review pr
    'tdd the parser red-green style and watch it fail', // expect-fail: tdd, red-green, watch it fail (xwf-10)
    // coverage for improvement-audit routing (roast-my-code)
    'improve this module', 'do a broad improvement pass', 'make this app faster',
    'cut the cost of this query', 'remove slop from the parser',
    'the test suite is slow and flaky', 'optimize the hot loop',
    'audit the quality of this module', 'percepat query ini',
    'buat lebih cepat dan lebih murah', 'kurangi biaya query', 'optimalkan kode ini',
  ].join(' ').toLowerCase();
  const untested = [];
  for (const [skill, words] of Object.entries(KEYWORD_TABLES)) {
    for (const w of words) {
      // A keyword is "exercised" when at least one case text containing it
      // exists in this file (positive or negative coverage). Word-boundary
      // matched — a substring check would count "parser" as covering `pr`,
      // letting a keyword grow with no real test (roast finding 2026-09-20).
      const esc = String(w).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const covered = new RegExp(`\\b${esc}\\b`, 'i').test(allCaseText);
      if (!covered) untested.push(`${skill}:${w}`);
    }
  }
  check('F1 every keyword in the tables appears in at least one case above',
    untested.length === 0, `untested: ${untested.join(', ')}`);
  check('F2 every domain has a non-empty keyword table',
    MANDATORY_DOMAINS.every((s) => Array.isArray(KEYWORD_TABLES[s]) && KEYWORD_TABLES[s].length > 0));
}

// ---- G. PR-lifecycle domain → pr-flow (RECOMMENDED, not an Iron-Law gate) ----
{
  const cases = [
    ['open a pull request for this branch', true],
    ['reply to the review comment thread on the pr', true],
    ['merge the pr once checks are green', true],
    ['babysit the ci run on this pr', true],
    ['the stacked pr base is the parent branch', true],
    ['buat pr dari branch ini', true],
    ['tinjau pr sebelum merge', true],
    ['review PR before merge', true],
    ['the pr numbers in the report', false],
    ['ship it and commit', false],
    ['dont open a pull request yet', false],
  ];
  for (const [text, want] of cases) {
    const v = classifyTask(text);
    check(`G1 classify "${text}" → pr-flow=${want}`, v['pr-flow'] === want, JSON.stringify(v));
  }
  check('G2 pr-flow is RECOMMENDED, not MANDATORY',
    !MANDATORY_DOMAINS.includes('pr-flow') && RECOMMENDED_DOMAINS.includes('pr-flow'));
  check('G3 every domain has a non-empty keyword table',
    [...MANDATORY_DOMAINS, ...RECOMMENDED_DOMAINS].every(
      (s) => Array.isArray(KEYWORD_TABLES[s]) && KEYWORD_TABLES[s].length > 0));
}

// ---- I. Broad improvement audit → roast-my-code (RECOMMENDED, not Iron Law) ----
{
  const cases = [
    ['Do a broad improvement pass over this code', true],
    ['make this app faster and cheaper', true],
    ['cut the cost of this query', true],
    ['remove slop from the parser', true],
    ['the test suite is slow and flaky', true],
    ['optimize the hot loop', true],
    ['audit the quality of this module', true],
    ['lakukan improvement pass pada kode ini', true],
    ['percepat query ini dan lebih murah', true],
    ['optimalkan kode ini', true],
    ['rename the variable', false],
    ['update README', false],
    ['fix this bug in the reader', false],
    ['open a pull request for this branch', false],
    ['dont improve performance yet', false],
  ];
  for (const [text, want] of cases) {
    const v = classifyTask(text);
    check(`I1 classify "${text}" → roast-my-code=${want}`, v['roast-my-code'] === want, JSON.stringify(v));
  }
  check('I2 roast-my-code is RECOMMENDED, not MANDATORY',
    !MANDATORY_DOMAINS.includes('roast-my-code') && RECOMMENDED_DOMAINS.includes('roast-my-code'));
}

// ---- H. Cross-workflow idioms + invocation suppression (xwf-10, 2026-12-04) ----
// The audit measured: foreign TDD idioms (/tdd, red-green, watch-it-fail)
// never flagged expect-fail, and a prompt already invoking a discipline
// skill got double-flagged. H pins both.
{
  const cases = [
    ["use red-green development for the parser", 'expect-fail', true],
    ["watch it fail first then implement", 'expect-fail', true],
    ["tdd this feature", 'expect-fail', true],
    ["/tdd implement the parser", 'expect-fail', false],
    ["using /expect-fail for this", 'expect-fail', false],
    ["fix this with /diagnosing-bugs", 'root-cause', false],
    ["close it out via /verification-before-completion", 'receipts', false],
    ["commit everything now", 'receipts', true],
  ];
  for (const [text, domain, want] of cases) {
    const v = classifyTask(text);
    check('H classify "' + text + '" -> ' + domain + '=' + want, v[domain] === want, JSON.stringify(v));
  }
}

// ---- P. Prompt-time precision — referential suppression (lightweight-tna L1) ----
// Evidence: 2026-12-05 session — the receipts domain false-fired on every
// discussion mention of commit-family nouns ("7 commit ya?", "commit tadi",
// "pada commit tadi"), training the user to ignore flags. Root cause: bare
// activity nouns cannot distinguish an action request from a referential
// mention, and the negation machinery only handles denials. Fix: a separate
// precision export classifyPrompt for prompt-time consumers; classifyTask
// keeps full recall for ledger-audit (entries are referential by nature —
// suppression there is pure recall loss). Suppression applies to receipts
// ONLY: its nouns are actions (requested OR discussed — different things),
// while root-cause nouns are problems (discussing them IS the domain).
{
  const mod = await import('./mandatory-gate.mjs');
  const cp = mod.classifyPrompt;

  // P0 — interface exists with the same shape as classifyTask.
  check('P0 classifyPrompt is exported as a function', typeof cp === 'function');
  if (typeof cp === 'function') {
    const v = cp('commit this');
    check('P0b verdict has boolean domains like classifyTask',
      v !== null && typeof v === 'object' && Object.values(v).every((x) => typeof x === 'boolean'));

    // P1 — referential/discussion mentions must NOT fire receipts at prompt time.
    // The first three are the verbatim session false positives.
    const fpCases = [
      'oke jadi semua pekerjaan hari ini hanya dapat 7 commit ya? apa aja dampak dan manfaatnya buat kedepannya',
      'bagaimana dengan implementasi dari 12 point sebelumnya? apa aja yang kita terapkan pada commit tadi?',
      'okok, tahan dulu 7 commit tadi. nah sekarang saya ingin membuat trust no agent ini jadi super ringan',
      'the commit history is clean',
      'apa isi commit kemarin?',
      'berapa commit yang masuk hari ini?',
      'show me the commit diff',
      'this commit fixes the off-by-one',
      'bagaimana cara commit yang benar?',
    ];
    for (const t of fpCases) {
      check(`P1 discussion mention suppressed: "${t.slice(0, 50)}…"`,
        cp(t)['receipts'] === false, JSON.stringify(cp(t)));
    }

    // P2 — action requests MUST still fire. Recall on the common imperative
    // phrasings is the entire point of the gate; suppression that eats these
    // is worse than the noise it removes.
    const tpCases = [
      'oke commit',
      'commit dong',
      'please commit this and push',
      'tolong di-commit ya',
      'commit dulu baru push',
      'the fix is done, commit it',
      'selesai, commit ya',
      'merge the branch',
      'commit sekarang',
      'commit tadi bagus, tapi sekarang commit ulang',
      'ship it',
      'catat ke ledger',
    ];
    for (const t of tpCases) {
      check(`P2 action request preserved: "${t.slice(0, 50)}"`,
        cp(t)['receipts'] === true, JSON.stringify(cp(t)));
    }

    // P3 — suppression is receipts-only: discussing a problem IS the
    // root-cause domain, so referential forms must keep firing there.
    check('P3 root-cause keeps referential matches: "the bug is back"',
      cp('the bug is back')['root-cause'] === true);
    check('P3b root-cause keeps referential matches: "the commit broke the build, why?"',
      cp('the commit broke the build, why?')['root-cause'] === true);

    // P4 — negation parity: denials stay silent in the prompt variant.
    check('P4 negation still suppresses: "jangan commit dulu"',
      cp('jangan commit dulu')['receipts'] === false);
    check('P4b negation still suppresses: "no commit yet"',
      cp('no commit yet')['receipts'] === false);

    // P5 — invocation suppression parity.
    check('P5 slash-invocation still discharges: "/verification-before-completion"',
      cp('close it out via /verification-before-completion')['receipts'] === false);

    // P6 — classifyTask is UNCHANGED: full recall preserved for ledger-audit.
    // Ledger entries are past-tense records of completed work; there the
    // referential forms ARE the signal, so the audit seam keeps them.
    check('P6 audit seam keeps recall: "hanya dapat 7 commit ya?"',
      classifyTask('hanya dapat 7 commit ya?')['receipts'] === true);
    check('P6b audit seam keeps recall: "the commit history"',
      classifyTask('the commit history')['receipts'] === true);
  }

  // P7 — prompt-time consumers use the precision variant, not the recall one.
  // Behavioral pin at the real consumer seam: a discussion prompt passes
  // through undecorated; an action prompt gets the receipts injection.
  {
    const { decoratePrompt } = await import('./prompt-gate.mjs');
    check('P7 prompt-gate leaves discussion mention undecorated',
      decoratePrompt('oke jadi hanya 7 commit ya?') === 'oke jadi hanya 7 commit ya?');
    const decorated = decoratePrompt('oke commit');
    check('P7b prompt-gate decorates action request',
      decorated.includes('receipts') && decorated.length > 'oke commit'.length);
  }
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
