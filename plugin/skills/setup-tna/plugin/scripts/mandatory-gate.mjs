#!/usr/bin/env node
/**
 * mandatory-gate — mechanical pre-gate classifier for MANDATORY skill routing.
 * Spec: docs/specs/mandatory-gate.md (ticket 01-classifier-core).
 *
 * Seam: classifyTask(text) — a PURE function over a task's text. Returns one
 * boolean verdict per MANDATORY skill domain: does this text touch the
 * domain that obligates loading that skill? No I/O, no probabilities
 * (variant B, deferred — the interface is already the pure seam it needs).
 *
 * Consumers (tickets 02/03): ledger-audit.mjs adds a warn-level "flagged
 * without Loaded:" finding; doctor verifies this script exists and passes.
 * The gate never mutates anything and never fails an audit by itself —
 * a keyword matcher is a signal to verify, not evidence (spec §Constraints).
 *
 * Attribution: original implementation. Principle (mechanical enforcement
 * over model initiative) is the framework's own — docs/design.md §Self-trigger
 * is unreliable; internal evaluation origin, ledger 2026-09-20. No external
 * code or assets used.
 */

import { clauseSpans, isNegated, matchIndex } from './skill-matcher.mjs';
export { matchSkillTriggers } from './skill-matcher.mjs';

export const MANDATORY_DOMAINS = ['expect-fail', 'root-cause', 'receipts'];

/**
 * RECOMMENDED domains — mechanically recommended, not Iron-Law gates. The
 * three MANDATORY skills obligate a load on their domain; a recommended
 * skill is the same keyword signal producing the same LOAD directive, but
 * the domain is "this work is the skill's contract" rather than "a claim
 * without it is a discipline violation". Kept out of MANDATORY_DOMAINS so
 * every consumer iterating that list keeps the Iron-Law semantics.
 */
export const RECOMMENDED_DOMAINS = ['pr-flow', 'roast-my-code'];

/** Canonical injection order for prompt-time consumers. */
export const DOMAIN_ORDER = [...MANDATORY_DOMAINS, ...RECOMMENDED_DOMAINS];

/**
 * One instruction table for every prompt-time consumer (OpenCode prompt-gate
 * and Claude gate-prompt). Kept short because the flag rides every hit prompt;
 * a second copy in an adapter drifts and makes the two harnesses disagree.
 */
export const DOMAIN_INSTRUCTION = {
  'expect-fail': 'no production code or test without a failing test first',
  'root-cause': 'find the root cause before proposing a fix',
  receipts: 'no done-claim, commit, or PR without fresh in-session verification',
  'pr-flow': 'PR lifecycle discipline (recommended domain, not an Iron-Law gate)',
  'roast-my-code': 'broad improvement pass: audit read-only with baseline→after proof before changing existing code',
};

/**
 * Keyword tables, EN + ID (owner decision: bilingual — real sessions mix
 * both). Word-boundary matched, case-insensitive. Keywords are chosen to
 * separate true domain work from incidental mentions: 'test' alone would
 * match "the test runner documentation", so test-writing words are verb-y
 * (write/build/add/tulis/buat + test); 'fix/perbaiki' alone would match
 * "perbaiki ejaan", so bug words pair fix/perbaiki with bug context or use
 * unambiguous failure words (bug, error, failing, regression).
 *
 * A deliberate false negative lives in the root-cause table: "the tests are
 * red" is a genuine bug report and is NOT matched, because "red" is ordinary
 * English outside CI ("red shirt", "the red button"). The gate is a signal to
 * verify, never proof, so a miss here costs one un-flagged prompt; a false
 * positive on the word "red" would fire on every UI prompt in the project.
 * Closing it properly needs a context-aware rule, not another keyword.
 */
// Explicit slash-invocations that discharge a domain's load obligation —
// canonical or foreign skill names both count (xwf-10): /tdd already IS the
// red-green discipline being invoked, so flagging expect-fail again is noise.
export const INVOCATION_SUPPRESSION = {
  'expect-fail': ['tdd', 'expect-fail'],
  'root-cause': ['root-cause', 'diagnosing-bugs'],
  receipts: ['receipts', 'verification-before-completion'],
};

// One source for PR-lifecycle routing vocabulary: the mechanical keyword
// table below and trigger-eval's description floor both read it. The skill's
// own frontmatter contributes registry triggers; the parity test pins all
// three surfaces to the same lifecycle language.
export const PR_FLOW_RULES = Object.freeze({
  vocabulary: Object.freeze(['pull request', 'pr', 'merge', 'review']),
  // pr-flow is RECOMMENDED, not MANDATORY — the words are PR-lifecycle-
  // specific by design. Bare 'pr' is left to receipts deliberately: it fires
  // on "pr kg" and "pr numbers" as readily as on pull requests, and a
  // recommended domain that false-fires teaches the user to ignore flags.
  keywords: Object.freeze([
    'pull request', 'gh pr', 'pr create', 'open a pr', 'open pr', 'buat pr', 'buka pr',
    'merge pr', 'merge the pr', 'merged pr', 'review comment', 'pr comment', 'pr review',
    'review pr', 'stacked pr', 'babysit', 'tinjau pr',
  ]),
});

export const KEYWORD_TABLES = {
  'expect-fail': ['write a test', 'write tests', 'unit test', 'write a spec', 'tulis test', 'buat test', 'add unit tests', 'test-first', 'tdd', 'red-green', 'watch it fail'],
  'root-cause': ['bug', 'error', 'error 500', '500 error', 'internal server error', 'failing', 'failure', 'regression', 'gagal', 'gagal deploy', 'kenapa gagal', 'perbaiki bug', 'debug', 'crash', 'why does', 'broke', 'broken', 'why is this'],
  receipts: ['commit', 'push', 'shipped', 'ship', 'merge', 'merged', 'pr', 'release', 'done', 'selesai', 'beres', 'catat', 'log it', 'deploy'],
  'pr-flow': PR_FLOW_RULES.keywords,
  'roast-my-code': [
    'improve', 'improvement', 'faster', 'cost', 'slop', 'slow', 'flaky', 'optimize',
    'audit', 'percepat', 'lebih cepat', 'lebih murah', 'biaya', 'optimalkan',
  ],
};

/**
 * Referential markers, EN + ID (lightweight-tna L1, 2026-12-05). Evidence: the
 * receipts domain false-fired on every DISCUSSION mention of commit-family
 * nouns — "hanya dapat 7 commit ya?", "pada commit tadi", "tahan dulu 7
 * commit" — because a bare activity noun cannot distinguish an action request
 * from a referential mention, and the negation machinery only handles denials.
 *
 * The relation being encoded: referential use carries a determiner, quantifier,
 * preposition, or question-word BEFORE the noun ("the commit", "7 commit",
 * "berapa commit", "bagaimana cara commit") or a referential clitic AFTER it
 * (ID: "commit tadi", "commit itu", "commit kemarin"). Action imperatives in
 * both languages run bare or with request particles ("oke commit", "commit
 * dong", "please commit this") — never with those markers in those positions.
 *
 * Deliberately absent:
 *  - 'a'/'an' — "make a commit" sits on both sides of the line; too ambiguous.
 *  - 'dulu' — "commit dulu" is an ACTION ("commit first"), not a reference.
 *  - 'yang' — "tolong commit yang benar" is an action; the clitic is noise here.
 *  - English objects after the verb ("commit this") — imperatives take objects;
 *    only markers BEFORE the noun are referential in EN.
 * A miss here costs one un-flagged prompt (the downstream mechanical gates
 * still hold); a false positive costs the user's trust in every flag.
 */
const REFERENTIAL_BEFORE = [
  'the', 'this', 'that', 'these', 'those', 'each', 'every',
  'dari', 'pada', 'dalam', 'di', 'isi', 'nama', 'semua',
  'berapa', 'beberapa', 'jumlah', 'daftar',
  'how', 'why', 'what', 'which', 'when',
  'cara', 'bagaimana', 'gimana', 'kenapa', 'apa', 'kapan',
];
const REFERENTIAL_AFTER = ['tadi', 'itu', 'ini', 'tersebut', 'kemarin', 'terakhir'];
/** Referential clitics attach to the noun itself, so adjacency is the test — a marker two tokens out belongs to the object ("commit pekerjaan ini" is an action on this work, not a reference). Tighter than the negation window. */
const REFERENTIAL_BEFORE_WINDOW = 3;
const REFERENTIAL_AFTER_WINDOW = 1;

/** Strip edge punctuation so "commit," and "diff." compare as words. */
function wordToken(tok) {
  return String(tok).replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
}

/**
 * True when the match at `at` is a referential/discussion mention rather than
 * an action request: a numeral or referential marker within a few tokens
 * before it, or a referential clitic just after it — inside the same clause.
 */
function isReferential(text, at, kw, spans) {
  const span = spans.find(([s, e]) => at >= s && at < e);
  if (!span) return false;
  const [s, e] = span;
  // A non-whitespace run glued to the keyword's left edge is part of the same
  // whitespace-token — the ID passive imperative "di-commit" is the case that
  // matters: its "di-" is a verb prefix, never the referential preposition
  // "di". Strip the fragment before tokenizing or wordToken's punctuation
  // strip would resurrect it as a marker.
  const beforeText = text.slice(s, at).replace(/\S+$/, '');
  const beforeTokens = beforeText.split(/\s+/).filter(Boolean).map(wordToken);
  const afterTokens = text.slice(at + kw.length, e).split(/\s+/).filter(Boolean).map(wordToken);
  const nearBefore = beforeTokens.slice(-REFERENTIAL_BEFORE_WINDOW);
  if (nearBefore.some((tok) => /\d/.test(tok))) return true;
  if (nearBefore.some((tok) => REFERENTIAL_BEFORE.includes(tok))) return true;
  const nearAfter = afterTokens.slice(0, REFERENTIAL_AFTER_WINDOW);
  if (nearAfter.some((tok) => REFERENTIAL_AFTER.includes(tok))) return true;
  return false;
}

function matchesAny(text, keywords, suppressReferential = false) {
  const spans = clauseSpans(text);
  return keywords.some((kw) => {
    // Plain words match on word boundaries; multi-word phrases match as-is.
    // A keyword counts only when at least one un-negated occurrence exists —
    // "no commit yet, but here is the commit message" is still a commit task.
    // Same shape for reference: "commit tadi bagus, tapi sekarang commit
    // ulang" is still a commit task — the second occurrence carries it.
    let from = 0;
    for (;;) {
      const idx = matchIndex(text.slice(from), kw);
      if (idx === -1) return false;
      const at = from + idx;
      const suppressed = isNegated(text, at, kw, spans)
        || (suppressReferential && isReferential(text, at, kw, spans));
      if (!suppressed) return true;
      from = at + kw.length;
    }
  });
}

function classify(text, { referentialSuppression = false } = {}) {
  const t = String(text ?? '').toLowerCase();
  const v = {};
  for (const skill of [...MANDATORY_DOMAINS, ...RECOMMENDED_DOMAINS]) {
    // Suppression is receipts-only: its nouns are ACTIONS — requested or
    // discussed, two different things. root-cause nouns are PROBLEMS, and
    // discussing a problem IS the domain ("the bug is back" must keep firing).
    const suppress = referentialSuppression && skill === 'receipts';
    v[skill] = matchesAny(t, KEYWORD_TABLES[skill], suppress);
  }
  // Invocation suppression (xwf-10): an explicitly invoked discipline skill
  // already carries the domain's load obligation; flagging it again
  // double-counts the prompt. Slash-mentions only — a bare name in prose is
  // a mention, not an invocation.
  for (const [domain, invocations] of Object.entries(INVOCATION_SUPPRESSION)) {
    if (v[domain] && invocations.some((n) => new RegExp('/' + n + '([^a-z0-9]|$)').test(t))) v[domain] = false;
  }
  return v;
}

/**
 * Classify a task's text against the MANDATORY and RECOMMENDED domains.
 * Recall-oriented: every mention counts, referential or not. This is the
 * right seam for ledger-audit, because ledger entries are past-tense records
 * of completed work — there the referential forms ARE the signal, and
 * suppression would be pure recall loss with zero precision gain.
 * @param {string} text - the task/ledger-entry text to inspect
 * @returns {Record<string, boolean>} one boolean per domain in
 *   MANDATORY_DOMAINS and RECOMMENDED_DOMAINS
 */
export function classifyTask(text) {
  return classify(text);
}

/**
 * Precision-oriented variant for prompt-time consumers (prompt-gate,
 * gate-hook's UserPromptSubmit half). A user prompt discusses work as often
 * as it requests it; firing the gate on referential mentions trains the user
 * to ignore flags (lightweight-tna L1). Referential suppression applies to
 * the receipts domain only — see REFERENTIAL_BEFORE for the linguistics and
 * the deliberately-absent list. Everything else is identical to classifyTask.
 * @param {string} text - the user prompt text to inspect
 * @returns {Record<string, boolean>} same shape as classifyTask
 */
export function classifyPrompt(text) {
  return classify(text, { referentialSuppression: true });
}

