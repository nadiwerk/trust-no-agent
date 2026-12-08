#!/usr/bin/env node
/**
 * skill-index — registry-driven recall layer for skill recommendation.
 *
 * stack-select's fixed RULES table is the precision layer: curated, exact,
 * and blind to anything nobody wrote a regex for. This module is the recall
 * layer: it reads every installed skill's frontmatter description — the
 * trigger vocabulary skill authors already write — and builds an inverted
 * index so a prompt-time hook can score any prompt against the full registry
 * with zero curation. New skills are covered the moment they exist on disk.
 *
 * Extraction: slash-commands (/swarm) and quoted phrases ('interview me')
 * are strong triggers; significant terms (len>=4, stoplisted) are weak
 * triggers weighted by IDF across the corpus. Matching: strong triggers
 * dominate, terms only corroborate — a single common word never recommends
 * anything. Pure functions throughout; the hook decides what to inject.
 *
 * Zero dependencies. Tested fail-first by scripts/skill-index.test.mjs.
 */
import { readdirSync, readFileSync, writeFileSync, mkdirSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

const STOPWORDS = new Set((
  'use when user uses used using for the and or with this that these those from into your you ' +
  'are was were will would should could have has had been being does do done make makes made ' +
  'them they their there here what which while whose how why who whom where each every ' +
  'yang untuk ini itu dan atau dengan pada dari adalah dalam juga akan bisa sudah ' +
  'karena jika saat ketika bagi para oleh lebih tidak ada saya kami kita mereka dia kepada ' +
  'before after while during about against between through across under over again ' +
  'then once only just even also very most more much many some such same other another ' +
  'skill skills work working task tasks file files code project projects repo repos'
).split(/\s+/));

function parseFrontmatter(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return null;
  const fm = m[1];
  const name = (fm.match(/^name:\s*(.+)$/m) || [])[1]?.trim().replace(/^['"]|['"]$/g, '');
  const desc = (fm.match(/^description:\s*(.+)$/m) || [])[1]?.trim().replace(/^['"]|['"]$/g, '');
  if (!name || !desc) return null;
  return { name, description: desc };
}

/**
 * Scan roots for one-level-deep `<skill>/SKILL.md` entries. Dedupe by name —
 * first root wins (pass project-local roots before user-level ones).
 * Unreadable or frontmatter-less entries are skipped, never fatal.
 * @returns {{name: string, description: string, path: string}[]}
 */
export function discoverSkills(roots) {
  const seen = new Map();
  for (const root of roots ?? []) {
    let entries;
    try { entries = readdirSync(root, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      // Mirror trees are symlinked/junctioned (L3 lesson) — a dirent's own type
      // says 'symlink', never 'directory'. statSync follows the link; entries
      // that fail to stat are skipped, never fatal.
      const dirPath = join(root, e.name);
      try { if (!statSync(dirPath).isDirectory()) continue; } catch { continue; }
      const p = join(dirPath, 'SKILL.md');
      if (!existsSync(p)) continue;
      let parsed = null;
      try { parsed = parseFrontmatter(readFileSync(p, 'utf8')); } catch { continue; }
      if (!parsed) continue;
      const key = parsed.name;
      if (seen.has(key)) continue;
      seen.set(key, { ...parsed, path: p });
    }
  }
  return [...seen.values()];
}

/**
 * Pull the trigger vocabulary out of a description: slash commands,
 * quoted phrases (either quote style, 4-60 chars), and significant terms.
 */
export function extractTriggers(description) {
  const d = String(description ?? '');
  const slash = [...new Set((d.match(/\/[a-z][a-z0-9-]+/gi) || []).map((s) => s.toLowerCase()))];
  const phrases = [];
  for (const m of d.matchAll(/['"]([^'"]{4,60})['"]/g)) {
    const ph = m[1].toLowerCase().trim();
    if (ph && !phrases.includes(ph) && !/^https?:/.test(ph)) phrases.push(ph);
  }
  // Use-clause items are the author's own trigger vocabulary even when unquoted:
  // "Use for X, Y, or Z" / "Use when A, B" — each comma/or-separated item is a
  // phrase the author expects to match a prompt. Filler lead-ins are stripped.
  for (const m of d.matchAll(/use(?:\s+only)?(?:\s+when|\s+for)\s+([^.]+)/gi)) {
    // The em-dash is the boundary between when-to-use and what-it-does:
    // "Use when X — runs A, B, C" makes A/B/C action descriptions, never
    // user trigger phrases (live evidence: setup-tna's "— runs consent,
    // router copy, skill mapping" recommended setup-tna on a prompt that
    // merely discussed skill mapping). Truncate before splitting.
    const clause = m[1].split('\u2014')[0];
    for (let item of clause.split(/,|\s+or\s+|\s+and\s+/i)) {
      item = item.toLowerCase().trim()
        .replace(/^['"]|['"]$/g, '')
        .replace(/^(the\s+user\s+(says|asks|wants|is)|you\s+(say|ask|want)|for|when)\s+/, '')
        .trim();
      if (item.length >= 4 && item.length <= 60 && !phrases.includes(item) && !/\.(md|mjs|js|ts)$/.test(item)) {
        phrases.push(item);
      }
    }
  }
  const terms = [...new Set(
    (d.toLowerCase().match(/[a-z]{4,}/g) || []).filter((w) => !STOPWORDS.has(w))
  )];
  return { slash, phrases, terms };
}

/**
 * Build the inverted index: per skill, its strong triggers plus IDF-weighted
 * terms. df counts skills carrying the term; idf = ln(N/df) + 1, so a term
 * every skill carries is worth ~1 and a rare term up to ~ln(N)+1.
 */
export function buildIndex(skills) {
  const extracted = skills.map((s) => ({ name: s.name, ...extractTriggers(s.description) }));
  const df = new Map();
  for (const ex of extracted) {
    for (const t of ex.terms) df.set(t, (df.get(t) ?? 0) + 1);
  }
  const N = Math.max(extracted.length, 1);
  return {
    size: N,
    skills: extracted.map((ex) => {
      const termWeights = {};
      for (const t of ex.terms) termWeights[t] = Math.log(N / (df.get(t) ?? 1)) + 1;
      return { name: ex.name, slash: ex.slash, phrases: ex.phrases, termWeights };
    }),
  };
}

const STRONG_HIT = 5;   // phrase or slash match — instant recommendation
const THRESHOLD = 5;    // below this, silence — noise is costlier than a miss
const TERM_FLOOR = 4;   // corroborating terms must reach this without a strong hit
const MIN_TERMS = 2;    // one shared word is noise; two+ distinctive ones corroborate

/** Word-boundary phrase match — 'races' must not fire inside 'embraces'. */
export function phraseHit(promptLower, phrase) {
  const esc = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp('\\b' + esc.replace(/\s+/g, '\\s+') + '\\b').test(promptLower);
}

/**
 * Score a prompt against the index. Returns up to `cap` skill names,
 * strongest first. Terms alone can never cross the threshold — a prompt
 * needs at least one strong trigger (slash command or quoted phrase from
 * the skill's own description) to recommend anything. Recall is the goal,
 * noise is the cost.
 */
// Gate-managed skills carry their own mechanical coverage (mandatory-gate
// flags them at prompt time) — the advisory tier recommending them too is
// duplication noise: two systems, one prompt, the same name twice.
const GATE_MANAGED = new Set(['expect-fail', 'root-cause', 'receipts', 'pr-flow']);

// Meta-discussion: the prompt talks ABOUT the skill system rather than
// needing any skill (referential noise — the same class mandatory-gate's
// classifyPrompt suppresses). Weak corroboration is silenced; strong
// triggers still fire because naming a skill's own trigger is deliberate.
const META_TOPIC = /\bskills?\b/;
const META_DISCUSS = /(apa|apakah|bagaimana|tentang|bertabrakan|tabrakan|how|what|why|about|collision|redundan)/;

export function indexSkillsForPrompt(text, index, { cap = 3 } = {}) {
  const s = String(text ?? '').toLowerCase();
  if (!s || !index?.skills?.length) return [];
  const meta = META_TOPIC.test(s) && META_DISCUSS.test(s);
  const words = new Set(s.match(/[a-z]{4,}/g) ?? []);
  const scored = [];
  for (const sk of index.skills) {
    let score = 0;
    let strong = false;
    for (const sl of sk.slash) {
      if (s.includes(sl)) { score += STRONG_HIT + 1; strong = true; }
    }
    for (const ph of sk.phrases) {
      if (phraseHit(s, ph)) { score += STRONG_HIT + Math.min(ph.split(/\s+/).length, 3); strong = true; }
    }
    let termScore = 0;
    let termHits = 0;
    for (const [term, w] of Object.entries(sk.termWeights)) {
      if (words.has(term)) { termScore += w; termHits++; }
    }
    // Without a strong hit, corroboration decides: at least MIN_TERMS distinct
    // significant terms whose IDF weights sum past TERM_FLOOR — one shared word
    // is noise, several distinctive ones are the author's trigger vocabulary
    // echoed in the user's own phrasing.
    if (strong) score += termScore;
    else if (!meta && termHits >= MIN_TERMS && termScore >= TERM_FLOOR) score = termScore;
    if (score >= THRESHOLD || (!strong && !meta && termHits >= MIN_TERMS && termScore >= TERM_FLOOR)) scored.push([sk.name, score]);
  }
  scored.sort((a, b) => b[1] - a[1]);
  const top = scored.length ? scored[0][1] : 0;
  return scored.filter(([, sc]) => sc >= top * 0.4).slice(0, cap).map(([n]) => n)
    .filter((n) => !GATE_MANAGED.has(n));
}

/**
 * Standard skill roots for this device — project-local first (they win the
 * dedupe), then the user-level trees every harness scans. Missing roots are
 * skipped by discoverSkills, so the list is safe on any machine.
 */
export function defaultSkillRoots(projectDir) {
  const home = homedir();
  const roots = [];
  if (projectDir) {
    for (const sub of ['.agents/skills', '.claude/skills', '.devin/skills', '.opencode/skills'])
      roots.push(join(projectDir, sub));
  }
  roots.push(
    join(home, '.agents', 'skills'),
    join(home, '.claude', 'skills'),
    join(home, '.codex', 'skills'),
    join(home, 'AppData', 'Roaming', 'devin', 'skills'),
  );
  return roots;
}

/**
 * Cached-index seam for prompt-time hooks. A full scan costs ~50ms per
 * hundred skills — fine at install time, wasteful at every keystroke. The
 * artifact is rebuilt only when missing, unreadable, or any root directory's
 * mtime is newer than the build (entries added/removed); content edits inside
 * an existing SKILL.md are accepted staleness — rebuild by deleting the
 * artifact. Fail-open everywhere: any error means a fresh build attempt,
 * and a failed build returns an empty index rather than throwing.
 */
export function loadOrBuildIndex(roots, cachePath) {
  const empty = { size: 0, skills: [] };
  try {
    const art = JSON.parse(readFileSync(cachePath, 'utf8'));
    const builtAt = art.builtAt ?? 0;
    let stale = false;
    for (const r of roots) {
      try { if (statSync(r).mtimeMs > builtAt) { stale = true; break; } } catch { /* missing root is fine */ }
    }
    if (!stale && art.index?.skills?.length) return art.index;
  } catch { /* no artifact — build below */ }
  try {
    const index = buildIndex(discoverSkills(roots));
    try {
      mkdirSync(join(cachePath, '..'), { recursive: true });
      writeFileSync(cachePath, JSON.stringify({ builtAt: Date.now(), roots, index }));
    } catch { /* cache write failing never blocks the answer */ }
    return index;
  } catch {
    return empty;
  }
}
