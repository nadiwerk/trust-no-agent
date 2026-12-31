#!/usr/bin/env node
/**
 * skill-registry — discovers every skill installed on the device and extracts
 * trigger phrases from frontmatter, so prompt classification follows whatever
 * skills exist instead of a static table.
 *
 * Design notes:
 * - Sources of truth are the SKILL.md files themselves — no manual registry
 *   that can go stale. A newly installed skill is picked up on the next scan
 *   with zero edits.
 * - Triggers come from the "Use when…" clause convention shared across
 *   first-party, third-party, and personal skill ecosystems. The clause is split into
 *   phrase-level triggers; matching logic lives in mandatory-gate (ticket 2).
 * - Missing/unreadable roots are skipped silently — a harness the user does
 *   not have installed must never be an error.
 * - Duplicates dedupe by name, first root wins: callers pass roots in
 *   precedence order (project-local before user-level).
 */

import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { isSafeSkillName } from './skill-matcher.mjs';
export { SAFE_SKILL_NAME_RE, isSafeSkillName } from './skill-matcher.mjs';

/** Well-known skill roots on this device class, in precedence order. */
export function defaultSkillRoots({ projectDir, home } = {}) {
  const h = home ?? process.env.USERPROFILE ?? process.env.HOME ?? '';
  const roots = [];
  if (projectDir) {
    roots.push(
      join(projectDir, '.agents', 'skills'),
      join(projectDir, '.claude', 'skills'),
      join(projectDir, '.devin', 'skills'),
      join(projectDir, '.opencode', 'skills'),
    );
  }
  if (h) {
    roots.push(
      join(h, '.agents', 'skills'),
      join(h, '.claude', 'skills'),
      join(h, '.codex', 'skills'),
      join(h, '.omp', 'agent', 'skills'),
      join(h, '.pi', 'agent', 'skills'),
      join(h, '.config', 'opencode', 'skills'),
      join(h, '.config', 'devin', 'skills'),
      join(h, 'AppData', 'Roaming', 'devin', 'skills'),
    );
  }
  return roots;
}

/** Recursively collect SKILL.md paths under root, depth-capped. */
function walk(root, depth = 0, out = []) {
  if (depth > 4) return out;
  let entries;
  try { entries = readdirSync(root); } catch { return out; }
  for (const e of entries) {
    if (e.startsWith('.') && e !== '.skills') continue;
    const p = join(root, e);
    let st;
    try { st = statSync(p); } catch { continue; }
    if (st.isDirectory()) walk(p, depth + 1, out);
    else if (e === 'SKILL.md') out.push(p);
  }
  return out;
}

/** Parse YAML-lite frontmatter: name + description (single-line or folded). */
export function parseFrontmatter(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return null;
  const block = m[1];
  const out = {};
  let key = null;
  for (const line of block.split(/\r?\n/)) {
    const kv = line.match(/^([a-zA-Z_-]+):\s*(.*)$/);
    if (kv) { key = kv[1]; out[key] = kv[2].trim(); }
    else if (key && /^\s+\S/.test(line)) out[key] += ' ' + line.trim();
  }
  return out.name ? out : null;
}

/**
 * Extract phrase-level triggers from a description's Use-when clause.
 * "Use when the user asks to write tests, verify behavior, or prove correctness"
 * yields triggers like "write tests", "verify behavior", "prove correctness".
 * Indonesian conjunctions (atau, ketika, saat) split the same way.
 */
export function extractTriggers(description) {
  if (!description) return [];
  const text = String(description);
  const cue = text.match(/(?:use(?:\s+only)?\s+(?:when|for|if)|apply\s+when)[:\s]+(.+?)(?:\.\s|$)/i)
    ?? text.match(/(?:gunakan|pakai)\s+(?:saat|ketika|untuk)\s+(.+?)(?:\.\s|$)/i);
  const firstSentence = text.split(/(?<=[.!?])\s+/)[0] ?? text;
  // The em-dash convention separates WHEN to use the skill from WHAT it does.
  // Only the condition side is trigger vocabulary; action nouns after the dash
  // are precision noise (setup-tna's "router copy / skill mapping" lesson).
  const clause = (cue ? cue[1] : firstSentence).split('—')[0];
  // Protect quantity idioms before treating "or" as a trigger separator:
  // "two or more fixes" is one condition, not the fragments "two" / "more fixes".
  const protectedClause = clause.replace(/\b(one|two|three|several|many|multiple) or more\b/gi, '$1_OR_MORE');
  return protectedClause
    .split(/,|;|\bor\b|\batau\b|\band\b|\bdan\b/i)
    .map((s) => {
      let x = s.trim().replace(/\b(\w+)_OR_MORE\b/g, '$1 or more');
      for (let i = 0; i < 3; i++) {
        x = x.replace(/^[\s"']*(?:the user|user|they|asks? to|asked to|wants? to|to)\s+/i, '');
      }
      x = x.replace(/^(?:for|if|when)\s+/i, '').trim();
      const balancedQuote = /^["'][^"']+["']$/.test(x);
      x = x.replace(/[.\s]+$/, '');
      if (!balancedQuote) x = x.replace(/["']+$/, '');
      return x.trim();
    })
    .filter((s) => s.length >= 4 && s.length <= 80);
}

/** Scan roots; returns [{ name, dir, description, triggers[] }], deduped. */
export function scanSkillDirs(roots) {
  const seen = new Map();
  for (const root of roots) {
    if (!root || !existsSync(root)) continue;
    for (const p of walk(root)) {
      let text;
      try { text = readFileSync(p, 'utf8'); } catch { continue; }
      const fm = parseFrontmatter(text);
      if (!fm || !isSafeSkillName(fm.name) || seen.has(fm.name)) continue;
      seen.set(fm.name, {
        name: fm.name,
        dir: join(p, '..'),
        description: fm.description ?? '',
        triggers: extractTriggers(fm.description ?? ''),
      });
    }
  }
  return [...seen.values()];
}

if (process.argv[1] && process.argv[1].endsWith('skill-registry.mjs')) {
  const skills = scanSkillDirs(defaultSkillRoots({ projectDir: process.cwd() }));
  process.stdout.write(JSON.stringify(skills, null, 2) + '\n');
}
