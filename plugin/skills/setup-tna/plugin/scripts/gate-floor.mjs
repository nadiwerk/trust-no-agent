/**
 * gate-floor.mjs — the ADMISSION lane's floor half (F29, 2026-12-16).
 *
 * Extracted from gate-hook.mjs in the one deliberate lane-splitting refactor
 * the fixlist scheduled: the hook entrypoint had accumulated orthogonal
 * concerns (floor composition, prompt classification, veto plumbing) and hit
 * the file-budget ratchet on every slice. This module is the session-floor
 * lane: router text extraction, skill-root resolution, overlay scanning, the
 * canonical floor string, and the --self-check report. The entrypoint keeps
 * only event orchestration and reaches this lane through a dynamic import, so
 * a corrupt sibling still degrades into the load-failure path instead of
 * crashing the hook — the resilience contract is unchanged.
 *
 * Consumers that need the floor seam (doctor, floor-composer) import THIS
 * module, not the entrypoint — the entrypoint is a subprocess target, not a
 * library.
 */
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildReinject } from './reinject.mjs';
import { parseSkillOverlays } from './overlay-registry.mjs';
import { composeFloor } from './floor-composer.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = join(HERE, '..');

// The discipline floor spans TWO files and neither carries both halves:
// the four Iron Laws live in WORKFLOW.md, the MANDATORY section in AGENTS.md.
// (Learned the hard way — see the extractFloor note below.) The plugin carries
// copies of both; the framework repo checkout is a fallback for a plugin copy
// that has gone stale. Plugin copies are preferred so the hook keeps working
// when the repo has moved (re-clone, repo deleted, another checkout).
const ROUTER_SOURCE_FILES = ['WORKFLOW.md', 'AGENTS.md'];
const ROUTER_ROOTS = [
  PLUGIN_ROOT,
  join(process.env.HOME || process.env.USERPROFILE || '', 'projects', 'trust-no-agent'),
];

/** The discipline floor: Iron Laws + the MANDATORY section, quoted from AGENTS.md.
 *
 * Extraction is delegated to the framework's own `buildReinject` (reinject.mjs)
 * rather than reimplemented here. First draft of this hook hand-rolled a regex
 * over the router and silently dropped the Iron Laws — the laws live in a
 * fenced block under "## The four Iron Laws", and the hand-rolled matcher
 * neither found that heading nor matched the lines inside it, so the hook
 * injected the MANDATORY section alone and looked like it worked. That is the
 * exact silent-failure mode the framework exists to kill (AGENTS.md §2), and
 * the reason the tested extractor is the one that ships.
 */
export function extractFloor(agentsText) {
  const block = buildReinject(agentsText);
  if (!block) return null;
  // Drop the extractor's header line — this hook supplies its own framing.
  const lines = block.split(/\r?\n/);
  const firstHeading = lines.findIndex((l) => /^#+\s/.test(l));
  const body = (firstHeading === -1 ? lines : lines.slice(firstHeading)).join('\n').trim();
  return body || null;
}

/**
 * Where are the skills, really?
 *
 * Both candidate roots ship with the plugin, and the personal dir is where the
 * documented manual install copies them. The floor used to assert the personal
 * dir unconditionally — an assumption, and the plugin install does not put
 * skills there, so on a machine that installed only through the marketplace the
 * sentence pointed the agent at an empty directory. Check, then say only what
 * exists (2026-09-30, gap found by walking the install paths of a fresh
 * adopter).
 *
 * @returns {{roots: string[], text: string}}
 */
export function resolveSkillRoots() {
  const candidates = [
    join(PLUGIN_ROOT, 'skills'),
    join(process.env.CLAUDE_CONFIG_DIR || join(process.env.HOME || process.env.USERPROFILE || '', '.claude'), 'skills'),
  ];
  const roots = candidates.filter((p) => p && existsSync(p));
  if (roots.length)
    return {
      roots,
      text:
        `Skills are available at: ${roots.join(', ')}. Check the trigger matrix before ` +
        'responding; the three MANDATORY skills load on their domain, not on self-trigger.',
    };
  return {
    roots: [],
    text:
      'No skill directory found next to the router or in the personal skills dir — the ' +
      'router is active but the skills may not be installed; verify the install ' +
      '(docs/installation.md) before relying on a skill load.',
  };
}

export function buildSessionStartContext(projectRoot = null) {
  const r = scanSessionOverlays(process.cwd(), null, projectRoot);
  return r ? r.text : null;
}

/**
 * Scan the session's overlay registry and compose the floor in ONE place —
 * the session hook and the doctor share this seam, so the doctor's
 * budget-omission count is provably the number the session would omit (a
 * count computed against a different string would be a lie with a number).
 * Fail-open: an absent or unreadable registry leaves the canonical floor
 * standing with a named error for the doctor.
 */
export function scanSessionOverlays(cwd, routerRoot = null, projectRoot = null) {
  const canonical = canonicalSessionFloor(routerRoot, projectRoot);
  if (!canonical) return null;
  let entries = [];
  let errors = [];
  try {
    ({ entries, errors } = parseSkillOverlays(join(cwd, '.trust', 'skills-overlay')));
  } catch (e) {
    errors = [`registry unreadable — ${e && e.message ? e.message : 'unknown error'}`];
  }
  const { text, omitted } = composeFloor({ canonicalFloor: canonical, overlays: entries, budget: 4000 });
  return { canonical, entries, errors, omitted, text };
}

/**
 * The canonical session floor — the pre-composition string the SessionStart
 * floor is built from. Exported so the doctor computes the overlay budget
 * omission against the SAME canonical floor the session receives; a count
 * computed against a different string would be a lie with a number.
 */
export function canonicalSessionFloor(routerRoot = null, projectRoot = null) {
  // routerRoot pins the lookup to one tree (the floor-composer CLI regenerates
  // a floor file for an arbitrary checkout). The session hook passes the
  // project cwd so an adopter's own router wins; installed user-level runtimes
  // (~/.tna) ship no router under plugin/, making that fallback load-bearing.
  const roots = routerRoot ? [routerRoot] : [projectRoot, ...ROUTER_ROOTS].filter(Boolean);
  for (const root of roots) {
    if (!root) continue;
    const texts = ROUTER_SOURCE_FILES.map((f) => join(root, f))
      .filter((p) => existsSync(p))
      .map((p) => readFileSync(p, 'utf8'));
    if (!texts.length) continue;
    const floor = extractFloor(texts.join('\n\n'));
    if (!floor) continue;
    return (
      'trust-no-agent — the router is installed. These rules are active in this session, ' +
      'quoted verbatim from the router (WORKFLOW.md + AGENTS.md):\n\n' +
      floor +
      '\n\n' +
      resolveSkillRoots().text
    );
  }
  return null;
}

/**
 * `--self-check`: report what this hook resolved, for the human verifying an
 * install.
 *
 * Why it exists: the hook fails OPEN by design, so its absence is silent — a
 * session with no floor looks exactly like a session with one, and the only
 * honest signal was the user noticing the rules were not there. This mode makes
 * the difference between "wired and quiet" and "not wired" observable without
 * breaking the fail-open contract: it is opt-in, and the hook paths the harness
 * calls stay exactly as before (2026-09-30).
 */
export function selfCheck() {
  const routerRoot = ROUTER_ROOTS.find((r) => r && existsSync(join(r, 'WORKFLOW.md')) && existsSync(join(r, 'AGENTS.md')));
  const skills = resolveSkillRoots();
  const classifier = existsSync(join(HERE, 'mandatory-gate.mjs'));
  const lines = [
    `router: ${routerRoot ? 'FOUND at ' + routerRoot : 'NOT FOUND (looked in: ' + ROUTER_ROOTS.filter(Boolean).join(', ') + ')'}`,
    `skills: ${skills.roots.length ? 'FOUND at ' + skills.roots.join(', ') : 'NOT FOUND'}`,
    `classifier: ${classifier ? 'FOUND at ' + join(HERE, 'mandatory-gate.mjs') : 'NOT FOUND'}`,
    `hooks: wired by the harness — if the floor does not appear at session start, re-check hooks.json (${join(HERE, '..', 'hooks', 'hooks.json')})`,
  ];
  process.stdout.write(lines.join('\n') + '\n');
}
