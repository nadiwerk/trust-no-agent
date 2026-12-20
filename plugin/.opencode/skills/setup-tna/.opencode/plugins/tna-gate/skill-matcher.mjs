#!/usr/bin/env node
/**
 * skill-matcher — registry-driven multilingual skill trigger matching plus the
 * shared prompt-text matching primitives used by mandatory-gate. Pure module:
 * no disk, process, or environment access.
 *
 * Attribution: original implementation, extracted from mandatory-gate.mjs in
 * v1.1.0 ticket 2 so each source file stays under the repository token budget.
 */

export const SAFE_SKILL_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export function isSafeSkillName(name) {
  return typeof name === 'string' && SAFE_SKILL_NAME_RE.test(name);
}

/**
 * Negation markers, EN + ID. A keyword preceded by one of these (within the
 * token window below) is a DECLINED mention, not a domain match: "no commit
 * yet", "jangan tulis test dulu", "tanpa commit", "dont ship it yet".
 *
 * This table encodes the relation the gate actually means — the user asking
 * FOR the gated work — instead of matching the bare vocabulary. Same lesson as
 * ledger-audit M3 (.trust/lessons.md 2026-09-19): a trigger that matches a WORD
 * rather than the RELATION it means fires on the inverse of its own signal.
 *
 * Deliberately absent: bare "no" as a standalone token, because it is the
 * commonest EN denial-answer AND the commonest ID sentence starter ("no, the
 * tests are failing"). A complaint is a positive signal, and losing it would
 * blind the gate exactly where it is needed.
 *
 * Present instead: the attached-particle forms. "no commit", "no tests",
 * "no bug" and ID "jangan"/"tanpa"/"belum" all name the thing being withheld,
 * so they are precise (they cannot fire on a bare "no,") while still covering
 * the everyday phrasings. The list is checked both as a phrase inside the word
 * window and as a particle directly attached to the keyword.
 */
const NEGATION_MARKERS = [
  'no need', 'no commit', 'no commits', 'no test', 'no tests', 'no spec', 'no bug', 'no bugs', 'no error',
  'no errors', 'no fix', 'no fixes',
  'not', 'dont', "don't", 'do not', 'without', 'never', 'nothing to',
  'jangan', 'tanpa', 'belum', 'tidak perlu', 'ga perlu', 'gak perlu', 'nggak perlu',
];

/**
 * How many word tokens a negation marker can reach forward to suppress. Six is
 * set by the longest real phrasing in the suite — "no need to write a test"
 * puts five tokens between the denier and the keyword — and stays inside one
 * clause, which is what keeps it from reaching past a comma into a new request.
 */
const NEGATION_WINDOW_WORDS = 6;

/**
 * Clause boundaries. A negation does not reach past one, so "not sure, but
 * there is a bug" stays a root-cause signal. Commas are included because both
 * natural disclaimers ("not sure, but …") and ID "tidak apa-apa, tapi …" rely
 * on them.
 */
const CLAUSE_BOUNDARY = /[.,;:!?()\n]|\s(?:but|tapi|however|namun|though|meskipun)\s/;

/** Split text into clause spans, so a negation cannot suppress across one. */
export function clauseSpans(text) {
  const spans = [];
  let start = 0;
  // Walk boundaries in order; each boundary ends the span before it and the
  // next span begins after it.
  const re = new RegExp(CLAUSE_BOUNDARY.source, 'gi');
  let m;
  while ((m = re.exec(text)) !== null) {
    spans.push([start, m.index]);
    start = m.index + m[0].length;
  }
  spans.push([start, text.length]);
  return spans;
}

export function matchIndex(text, kw) {
  const esc = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`\\b${esc}\\b`, 'i').exec(text);
  return m ? m.index : -1;
}

/** True when a negation marker suppresses the match at `at` inside its clause. */
export function isNegated(text, at, kw, spans) {
  const span = spans.find(([s, e]) => at >= s && at < e);
  if (!span) return false;
  const [s] = span;
  // The window is the text from the clause start THROUGH the keyword, because a
  // marker may end with the keyword itself: "no commit" is a denier whose last
  // word IS the thing being gated. Testing the prefix alone ("no ") can never
  // match it, which is how the first version of this rule passed every case
  // except the ones it existed for.
  const through = text.slice(s, at + kw.length);
  const words = through.split(/\s+/).filter(Boolean);
  const tail = words.slice(-NEGATION_WINDOW_WORDS).join(' ');
  return NEGATION_MARKERS.some((marker) => {
    const esc = marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // Inside the word window ("not sure about the bug"), or directly attached to
    // the keyword ("no bug", "jangan tulis", "no commit") — the attached form is
    // checked on the raw text up to and including the keyword, so intervening
    // punctuation ("no, commit") does not count as attachment.
    if (new RegExp(`(^|\\s)${esc}(\\s|$)`, 'i').test(tail)) return true;
    return new RegExp(`(^|\\s)${esc}$`, 'i').test(through);
  });
}

const MATCH_STOPWORDS = new Set((
  'use when user uses used using for the and or with this that these those from into your you ' +
  'are was were will would should could have has had been being does do done make makes made ' +
  'them they their there here what which while whose how why who whom where each every ' +
  'yang untuk ini itu dan atau dengan pada dari adalah dalam juga akan bisa sudah ' +
  'karena jika saat ketika bagi para oleh lebih tidak ada saya kami kita mereka dia kepada ' +
  'before after during about against between through across under over again then once only just even also ' +
  'very most more much many some such same other another skill skills work working task tasks file files ' +
  'code project projects repo repos repository repositories implementation implement implements implemented ' +
  'first second thing things something anything nothing really plainly actually please want wants need needs ' +
  'ask asks asked say says said tell tells told one two three it its itself he she we i me my mine ours ' +
  'tolong silakan coba sedang sudah belum jangan tanpa untukmu kepadaku apa apakah bagaimana gimana kenapa ' +
  'kapan mana ya dong nah kan lah pun nya ku mu'
).split(/\s+/));

const MATCH_SYNONYM_GROUPS = [
  ['write', 'writing', 'create', 'creating', 'tulis', 'menulis', 'buat', 'membuat'],
  ['test', 'spec', 'specification', 'uji'],
  ['verify', 'verification', 'validate', 'validation', 'check', 'checking', 'memastikan', 'pastikan', 'verifikasi', 'memverifikasi', 'cek', 'mengecek'],
  ['behavior', 'behaviour', 'perilaku'],
  ['prove', 'membuktikan', 'buktikan'],
  ['correct', 'correctness', 'benar'],
  ['evaluate', 'evaluating', 'evaluation', 'assess', 'assessing', 'evaluasi', 'mengevaluasi', 'menilai'],
  ['dependency', 'dependensi'],
  ['package', 'paket'],
  ['library', 'pustaka'],
  ['choose', 'select', 'memilih', 'pilih'],
  ['split', 'splitting', 'slice', 'slicing', 'pecah', 'memecah', 'bagi', 'membagi'],
  ['ticket', 'tiket'],
  ['branch', 'cabang'],
];

const MATCH_SYNONYMS = new Map();
for (const group of MATCH_SYNONYM_GROUPS) {
  for (const form of group) MATCH_SYNONYMS.set(form, group[0]);
}

function stemMatchToken(raw) {
  let x = String(raw ?? '').toLowerCase();
  if (x.length > 4 && x.endsWith('ies')) x = x.slice(0, -3) + 'y';
  else if (x.length > 3 && x.endsWith('s') && !x.endsWith('ss')) x = x.slice(0, -1);
  if (x.length > 5 && x.endsWith('kan')) x = x.slice(0, -3);
  return x;
}

function conceptMatchToken(raw) {
  const x = String(raw ?? '').toLowerCase();
  // Prefer exact synonyms: English plural stripping turns “tulis” (write)
  // into “tuli” (deaf) in Indonesian.
  if (MATCH_SYNONYMS.has(x)) return MATCH_SYNONYMS.get(x);
  const stem = stemMatchToken(x);
  return MATCH_SYNONYMS.get(stem) ?? stem;
}

function tokenizeForMatch(text) {
  const out = [];
  const re = /[\p{L}\p{N}]+/gu;
  let m;
  while ((m = re.exec(text)) !== null) {
    const raw = m[0].toLowerCase();
    out.push({ raw, start: m.index, end: m.index + m[0].length, concept: conceptMatchToken(raw) });
  }
  return out;
}

function significantMatchTokens(tokens) {
  return tokens.filter((t) => !MATCH_STOPWORDS.has(t.raw) && !MATCH_STOPWORDS.has(t.concept));
}

function conceptsForMatchText(text) {
  return [...new Set(significantMatchTokens(tokenizeForMatch(text)).map((t) => t.concept))];
}

function surfaceTokensForMatchText(text) {
  return tokenizeForMatch(text).map((t) => stemMatchToken(t.raw));
}

function triggerVariants(trigger) {
  const raw = String(trigger ?? '');
  const variants = new Map();
  const add = (value, strong = false) => {
    const v = String(value ?? '').trim();
    if (v.length < 3) return;
    const prior = variants.get(v);
    variants.set(v, { text: v, strong: strong || prior?.strong === true });
  };
  add(raw, /^["']/.test(raw));
  add(raw.replace(/\/[a-z][a-z0-9-]+/gi, ' '));
  add(raw.split('\u2014')[0]);
  for (const m of raw.matchAll(/"([^"]{3,80})"|'([^']{3,80})'/g)) add(m[1] ?? m[2], true);
  return [...variants.values()];
}

function slashTriggersOf(text) {
  return new Set((String(text ?? '').toLowerCase().match(/\/[a-z][a-z0-9-]+/g) ?? []));
}

function containsConceptSequence(haystack, needle) {
  if (!needle.length || needle.length > haystack.length) return false;
  outer: for (let i = 0; i <= haystack.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return true;
  }
  return false;
}

function matchIsNegated(lower, promptTokens, matchedConcepts) {
  const wanted = new Set(matchedConcepts);
  const first = promptTokens.filter((t) => wanted.has(t.concept)).sort((a, b) => a.start - b.start)[0];
  return first ? isNegated(lower, first.start, first.raw, clauseSpans(lower)) : false;
}

function slashIsNegated(lower, slash) {
  const at = lower.indexOf(slash);
  return at >= 0 && isNegated(lower, at, slash, clauseSpans(lower));
}

function prepareRegistry(skills) {
  return (Array.isArray(skills) ? skills : [])
    .filter((s) => isSafeSkillName(s?.name))
    .map((skill) => ({
      name: skill.name,
      triggers: (Array.isArray(skill.triggers) ? skill.triggers : []).map((original) => ({
        original: String(original ?? ''),
        slashes: slashTriggersOf(original),
        variants: triggerVariants(original)
          .map((variant) => ({
            text: variant.text,
            strong: variant.strong,
            surface: surfaceTokensForMatchText(variant.text),
            concepts: conceptsForMatchText(variant.text),
          }))
          .filter((variant) => variant.concepts.length > 0),
      })).filter((trigger) => trigger.original),
    }));
}

function inverseDocumentWeights(prepared) {
  const df = new Map();
  for (const skill of prepared) {
    const concepts = new Set();
    for (const trigger of skill.triggers) {
      for (const variant of trigger.variants) {
        for (const concept of variant.concepts) concepts.add(concept);
      }
    }
    for (const concept of concepts) df.set(concept, (df.get(concept) ?? 0) + 1);
  }
  const n = Math.max(prepared.length, 1);
  return new Map([...df.entries()].map(([concept, count]) => [concept, Math.log(n / count) + 1]));
}

function scoreVariant(promptSet, promptSequence, promptSurface, variant, weights) {
  const needed = variant.concepts;
  const matched = needed.filter((concept) => promptSet.has(concept));
  const coverage = matched.length / needed.length;
  const strongExact = variant.strong === true && containsConceptSequence(promptSurface, variant.surface);
  let ok = false;
  if (variant.strong === true) ok = strongExact;
  else if (needed.length === 2) ok = matched.length === 2;
  else if (needed.length > 2) ok = matched.length >= 2 && coverage >= 0.6;
  if (!ok) return null;
  const exact = needed.length > 1 && containsConceptSequence(promptSequence, needed);
  const weight = matched.reduce((sum, concept) => sum + (weights.get(concept) ?? 1), 0);
  return {
    score: weight + coverage * 4 + (exact ? 4 : 0) + (variant.strong === true ? 3 : 0),
    matchedConcepts: matched,
  };
}

/**
 * Match prompt text against registry-extracted skill triggers. Pure over its
 * inputs: the scanner supplies `skills`, this function only ranks them.
 * Returns [{ name, score, matched }] strongest first, where `matched` carries
 * the original trigger strings responsible for the recommendation.
 */
export function matchSkillTriggers(text, skills, { cap = 3 } = {}) {
  const source = String(text ?? '');
  if (!source.trim() || !Array.isArray(skills) || !skills.length) return [];
  const lower = source.toLowerCase();
  const promptTokens = tokenizeForMatch(lower);
  const significant = significantMatchTokens(promptTokens);
  const promptSurface = promptTokens.map((t) => stemMatchToken(t.raw));
  const promptSet = new Set(significant.map((t) => t.concept));
  const promptSequence = significant.map((t) => t.concept);
  const promptSlashes = slashTriggersOf(lower);
  const prepared = prepareRegistry(skills);
  const weights = inverseDocumentWeights(prepared);
  const out = [];

  for (const skill of prepared) {
    let score = 0;
    const matched = [];
    const ownSlash = `/${skill.name.toLowerCase()}`;
    if (promptSlashes.has(ownSlash) && !slashIsNegated(lower, ownSlash)) {
      score += 14;
      matched.push(ownSlash);
    }

    for (const trigger of skill.triggers) {
      // Brand coverage alone cannot distinguish an installation request from an audit.
      if (skill.name === 'setup-tna' && /onboard trust-no-agent/i.test(trigger.original) &&
          !clauseSpans(lower).some(([start, end]) => lower.slice(start, end)
            .split(/\b(?:and|then|dan|lalu|kemudian)\b(?!\s+(?:configure|konfigurasi)\b)/)
            .some(part => /\btrust[-\s]+no[-\s]+agent\b/.test(part) &&
              /\b(?:install(?:ing|ation)?|setup|set up|onboard(?:ing)?|pasang(?:kan)?|memasang|instal(?:asi)?)\b/.test(part) &&
              !/\b(?:audit|review|inspect|evaluate|evaluasi|tinjau|periksa|cek|check)\b/.test(part) &&
              !/\b(?:install|pasang|instal)\s+\S+\s+(?:for|untuk)\s+trust\b/.test(part)))) continue;
      let best = null;
      const triggerSlash = [...trigger.slashes].find((slash) => promptSlashes.has(slash));
      if (triggerSlash && !slashIsNegated(lower, triggerSlash)) best = { score: 12, matchedConcepts: [] };
      if (!best) {
        for (const variant of trigger.variants) {
          const scored = scoreVariant(promptSet, promptSequence, promptSurface, variant, weights);
          if (!scored || matchIsNegated(lower, significant, scored.matchedConcepts)) continue;
          if (!best || scored.score > best.score) best = scored;
        }
      }
      if (best) {
        score += best.score;
        matched.push(trigger.original);
      }
    }

    if (score > 0) out.push({ name: skill.name, score, matched: [...new Set(matched)] });
  }

  out.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  const limit = Number.isFinite(cap) ? Math.max(0, Math.floor(cap)) : 3;
  return out.slice(0, limit).map((hit) => ({
    name: hit.name,
    score: Math.round(hit.score * 100) / 100,
    matched: hit.matched,
  }));
}
