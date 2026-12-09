#!/usr/bin/env node
/**
 * skill-recommendation — prompt-time registry recommendations with a strict
 * output budget. The scanner owns discovery and the matcher owns ranking; this
 * module owns the admission-facing contract: names only, compact evidence,
 * dedupe against other gates, and fail-open behavior. It never reads or injects
 * skill bodies.
 */
import { defaultSkillRoots, scanSkillDirs } from './skill-registry.mjs';
import { matchSkillTriggers } from './skill-matcher.mjs';

export const RECOMMENDATION_CAP = 3;
export const RECOMMENDATION_BUDGET = 500;

const HEADER = 'trust-no-agent skill recommendations (registry signal — verify, not proof; names only):';
const FOOTER = 'Load only a named skill if it applies; otherwise dismiss it visibly and proceed.';

function clip(text, max) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  return clean.length <= max ? clean : clean.slice(0, Math.max(0, max - 3)).trimEnd() + '...';
}

function renderLines(items) {
  return [
    '<tna-skill-rec>',
    HEADER,
    ...items.map((hit) => `- \`${hit.name}\` — matched "${clip(hit.matched?.[0] ?? 'trigger', 56)}"`),
    FOOTER,
  ].join('\n');
}

/**
 * Format matcher hits inside a hard character budget. Lowest-ranked hits are
 * omitted before evidence is clipped further; if even one compact line cannot
 * fit, silence is safer than a truncated instruction.
 */
export function formatSkillRecommendations(hits, { cap = RECOMMENDATION_CAP, budget = RECOMMENDATION_BUDGET } = {}) {
  const seen = new Set();
  const unique = [];
  for (const hit of Array.isArray(hits) ? hits : []) {
    if (!hit || typeof hit.name !== 'string' || !hit.name || seen.has(hit.name)) continue;
    seen.add(hit.name);
    unique.push(hit);
  }
  const limit = Number.isFinite(cap) ? Math.max(0, Math.floor(cap)) : RECOMMENDATION_CAP;
  const maxChars = Number.isFinite(budget) ? Math.max(0, Math.floor(budget)) : RECOMMENDATION_BUDGET;
  if (!limit || !maxChars) return '';
  const items = unique.slice(0, limit);
  while (items.length > 1 && renderLines(items).length > maxChars) items.pop();
  if (!items.length || renderLines(items).length > maxChars) return '';
  return renderLines(items);
}

const EMPTY = Object.freeze({ hits: [], text: '' });

/**
 * Recommend registry skills for a prompt. Options:
 * - roots: explicit scan roots (tests and adapters with project-local roots)
 * - projectDir/home: inputs to defaultSkillRoots when roots is absent
 * - skills: pre-scanned entries, for pure callers/tests
 * - exclude: names already routed by another gate, preventing duplicate advice
 * - cap/budget: output contract passed to the formatter
 */
export function recommendSkillsForPrompt(prompt, {
  projectDir,
  home,
  roots,
  skills,
  exclude = [],
  cap = RECOMMENDATION_CAP,
  budget = RECOMMENDATION_BUDGET,
} = {}) {
  try {
    const entries = Array.isArray(skills)
      ? skills
      : scanSkillDirs(Array.isArray(roots) ? roots : defaultSkillRoots({ projectDir, home }));
    if (!entries.length || !String(prompt ?? '').trim()) return { ...EMPTY };
    const excluded = new Set((Array.isArray(exclude) ? exclude : []).filter(Boolean));
    const scanCap = Math.max(cap + excluded.size, cap);
    const hits = matchSkillTriggers(prompt, entries, { cap: scanCap })
      .filter((hit) => !excluded.has(hit.name))
      .slice(0, cap);
    if (!hits.length) return { ...EMPTY };
    return { hits, text: formatSkillRecommendations(hits, { cap, budget }) };
  } catch {
    return { ...EMPTY };
  }
}
