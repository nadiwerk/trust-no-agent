/**
 * gate-prompt.mjs — the ADMISSION lane's prompt half (F29, 2026-12-16).
 *
 * Extracted from gate-hook.mjs in the lane-splitting refactor: prompt-side
 * admission concerns — the per-domain directives, the mandatory-domain
 * classification context, the opening-time obligation stamp, and the
 * enforcement-liveness beacon. The lazy-resilience contract is preserved
 * INSIDE the lane: a missing mandatory-gate leaves the classification inert
 * (never a load failure), exactly as the entrypoint's own try/catch did —
 * the difference is the resilience now travels with the code it protects.
 */
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export let classify = null;
export let mandatoryDomains = [];
let recommendSkills = null;
let formatRecommendations = null;
try {
  ({ classifyPrompt: classify, MANDATORY_DOMAINS: mandatoryDomains } = await import('./mandatory-gate.mjs'));
} catch {
  classify = null; // no classifier → the mandatory half is inert; advisory scan below still runs
}
try {
  ({ recommendSkillsForPrompt: recommendSkills, formatSkillRecommendations: formatRecommendations } = await import('./skill-recommendation.mjs'));
} catch {
  recommendSkills = null; // advisory recall is additive — never a load failure
}

// One directive per domain — the flag is a per-turn injection, so every
// sentence the skill's own body already carries is narration paid on every
// flag (measured 2026-11-30: 671 chars for a two-domain flag; gate-hook.test
// section S pins the bound).
const DOMAIN_INSTRUCTION = {
  'expect-fail': 'no production code or test without a failing test first',
  'root-cause': 'find the root cause before proposing a fix',
  receipts: 'no done-claim, commit, or PR without fresh in-session verification',
  'pr-flow': 'PR lifecycle discipline (recommended domain, not an Iron-Law gate)',
};


/**
 * Opening-time obligation (F1/F24, measured on devin 2026-12-15): operational
 * units — install/config/audit sessions — are shell-only, so write-detection
 * never engages and the done-gate saw nothing to evaluate; the session closed
 * with no receipt owed. The MANDATORY-domain classification already runs here
 * at admission, and that IS the unit opening: stamp it into the done-gate
 * state the Stop evaluation reads. Harness-agnostic by design — the file is
 * inert where no devin done-gate runs, and the obligation itself is real
 * regardless of which harness the session rides. Never throws: admission is
 * never broken by the obligation layer.
 */
/**
 * Enforcement-liveness beacon (F26, 2026-12-16). The droid first-session
 * ledger-overwrite anomaly was never reproducible — the suspected failure mode
 * is cold-start hooks not firing at all, which by construction leaves no
 * evidence of itself. This beacon is the recurrence detector: SessionStart
 * refreshes it, so post-hoc audit can correlate project activity against
 * enforcement presence. Harness-agnostic, fire-and-forget: the write must
 * never break the floor, the session, or the hook — fail-open beats
 * observability, always.
 */
export function writeEnforcementBeacon(cwd, event, payload) {
  try {
    const project = process.env.DEVIN_PROJECT_DIR || cwd || process.cwd();
    const dir = join(project, '.trust');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'tna-enforcement-alive.json'), JSON.stringify({
      ts: new Date().toISOString(),
      event,
      source: typeof payload?.source === 'string' ? payload.source : undefined,
    }) + '\n');
  } catch { /* observability never outranks the session */ }
}

export function stampDoneObligation(cwd, domains) {
  try {
    const project = process.env.DEVIN_PROJECT_DIR || cwd || process.cwd();
    const statePath = process.env.TNA_DONE_GATE_STATE || join(project, '.trust', 'done-gate-devin.json');
    let s = {};
    try { s = JSON.parse(readFileSync(statePath, 'utf8')); } catch { /* blank or unreadable — merge over */ }
    if (!s || typeof s !== 'object') s = {};
    s.obligationTs = Date.now();
    s.obligationDomains = domains;
    mkdirSync(dirname(statePath), { recursive: true });
    writeFileSync(statePath, JSON.stringify(s));
  } catch { /* the obligation layer never breaks admission */ }
}

export function buildPromptContext(prompt, cwd = process.cwd(), hitsOut = null) {
  if (!prompt) return null;
  const sections = [];
  let hits = [];
  if (classify) {
    try {
      const verdict = classify(prompt);
      hits = Object.entries(verdict ?? {})
        .filter(([, v]) => v)
        .map(([k]) => k);
    } catch {
      hits = [];
    }
  }

  // Registry recall is admission-facing, but a hit on a gate-managed skill is
  // not advisory: it is the same mandatory domain discovered through the
  // multilingual matcher rather than the legacy keyword table. Escalate those
  // names into the mandatory block and keep the advisory tier for the rest.
  let registryHits = [];
  if (recommendSkills) {
    try {
      registryHits = recommendSkills(prompt, { projectDir: cwd, exclude: hits, cap: 6 }).hits;
      for (const hit of registryHits) {
        if (DOMAIN_INSTRUCTION[hit.name] && !hits.includes(hit.name)) hits.push(hit.name);
      }
    } catch {
      registryHits = [];
    }
  }

  if (hits.length) {
    const lines = hits.map((h) => `- **${h}** — ${DOMAIN_INSTRUCTION[h]}`);
    const mandatoryOnly = hits.every((h) => mandatoryDomains.includes(h));
    sections.push(
      (mandatoryOnly
        ? 'trust-no-agent mandatory-gate flagged this request '
        : 'trust-no-agent gate flagged this request ') +
      '(keyword signal — verify, it is not proof of a violation):\n\n' +
      lines.join('\n') +
      '\n\nLoad each flagged skill before the work it governs — or name the false flag and proceed.'
    );
  }

  if (formatRecommendations && registryHits.length) {
    try {
      const advisory = registryHits.filter((hit) => !hits.includes(hit.name));
      const text = formatRecommendations(advisory);
      if (text) sections.push(text);
    } catch {
      /* advisory recall never breaks admission */
    }
  }
  if (Array.isArray(hitsOut)) hitsOut.push(...hits);
  return sections.length ? sections.join('\n\n') : null;
}

