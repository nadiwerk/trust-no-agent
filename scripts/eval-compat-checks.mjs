/**
 * eval-compat-checks.mjs — checks 35-40 of the static eval tier, extracted
 * from eval.mjs (file-budget split, 2026-12-06). Cohesive concern: the
 * multi-harness distribution + delegation contract surface — adapter matrix,
 * veto legibility docs, onboarding hardening, harness verdicts, the brief
 * contract, and the autonomy ladder. Behavior is verbatim preservation:
 * same markers, same err() calls, same order. eval.mjs wires this module
 * once; eval-adapter.test.mjs pins the checks HERE and the wiring THERE.
 */
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { COMPAT_REVIEW_BY_RE } from './review-pins.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export function runCompatChecks({ err, agentsText2, makeItSoText }) {
// ---- 35. The delegation contract is an adapter matrix, not one API (HARD) ----
// Origin: hardening-general 2026-10-12 (the "dead API" crack — enforcement
// rode `load_skills`, which does not exist on Claude Code or opencode V2, so a
// minor harness upgrade broke the whole discipline layer). Check 6b guards the
// PARAMETERIZED path only; this check guards the matrix: the router's §5 must
// name the matrix rule and the docs must carry the per-harness wiring.
// Retargeted 2026-11-02 (router-trim): the router kept the NAME and the rule
// and the per-harness wiring moved to docs/compatibility.md, where the veto
// table and the four-layer matrix already lived — the check follows the
// content instead of pinning prose the router no longer carries. A guard that
// stays pointed at the old location would pass on a router that names nothing.
// Fail-first proof: delete the matrix paragraph from the docs → RED here;
// restore → GREEN.
const compatText35 = readFileSync(join(ROOT, 'docs', 'compatibility.md'), 'utf8');
for (const [marker, where, why] of [
  [/adapter matrix/i, agentsText2,
    'AGENTS.md §5 must name the enforcement adapter matrix — one harness API (load_skills) already died under the framework once'],
  [/No single harness API carries enforcement/, agentsText2,
    'AGENTS.md §5 must state the no-single-API rule literally — otherwise the next dead parameter silently becomes the only path again'],
  [/tool\.execute\.before/, compatText35,
    'docs/compatibility.md must name the opencode veto adapter (tool.execute.before deny-by-throw)'],
  [/PreToolUse/, compatText35,
    'docs/compatibility.md must name the Claude/Codex pre-tool veto adapter'],
]) {
  if (!marker.test(where))
    err(`${marker.source} missing — ${why}`);
}

// ---- 36. The veto guarantee is legible per harness, doc-first where unproven (HARD) ----
// Origin: hardening-general 2026-10-12 (AC5/AC10). An adopter deciding where
// to rely on the veto must read, per harness, veto vs audit-only — and
// harnesses without a live veto proof (omp, Devin) must be marked doc-first
// WARN, never hostable-by-assertion. Both docs carry the same table markers
// so neither can drift into promising what was never proven.
for (const [file, text] of [
  ['docs/compatibility.md', readFileSync(join(ROOT, 'docs', 'compatibility.md'), 'utf8')],
  ['docs/installation.md', readFileSync(join(ROOT, 'docs', 'installation.md'), 'utf8')],
]) {
  for (const [marker, why] of [
    [/veto vs audit-only/i,
      'the doc must carry a per-harness veto-vs-audit-only table — the guarantee differs by harness'],
    [/doc-first/i,
      'the doc must mark unproven harnesses doc-first — a veto without a live proof is a proposal, not a guarantee'],
    [/audit-only/i,
      'the doc must carry at least one explicit audit-only row — a harness with no veto wired must be named, not left to implication'],
  ]) {
    if (!marker.test(text))
      err(`${file}: missing veto-guarantee marker ${marker} — ${why}`);
  }
  // Row discipline (full-enforcement 04/AC8): a table ROW claiming veto-level
  // must name its proof status in the same row — `proven live` with its
  // receipt, or `live check open` as an honest IOU. A bare `veto` with
  // neither is how the table inflates itself one adjective at a time.
  // Rows whose level is audit-only/doc-first are out of this rule's scope
  // (their honesty marker is the level itself); rows merely mentioning the
  // word `veto` in passing are not claims.
  const compatRows = readFileSync(join(ROOT, 'docs', 'compatibility.md'), 'utf8')
    .split('\n')
    .filter((l) => l.trim().startsWith('|'));
  for (const row of compatRows) {
    const cells = row.split('|').map((c) => c.trim());
    const level = cells[3] ?? '';
    if (/^veto\b/i.test(level) && !/proven live|live check open/i.test(row))
      err(`docs/compatibility.md: veto-level row names no proof status — ${row.slice(0, 90)}… (AC8: proven live, or live check open)`);
  }
}

// ---- 37. Onboarding hardening markers (HARD) ----
// Origin: newcomer-escalation ticket 01 (AC1/AC3/AC4/AC5). Each install step
// carries its one-line verification; adoption refuses dual-router setups;
// purge + sweep are documented; support starts from the doctor output.
// Prose without these markers rots silently — this check is the teeth.
{
  const installText = readFileSync(join(ROOT, 'docs', 'installation.md'), 'utf8');
  for (const [marker, why] of [
    [/Verify:/,
      'each install step must carry its one-line verification (AC1)'],
    [/dual-router/i,
      'adoption must refuse dual-router setups by name (AC3)'],
    [/purge/i,
      'stale-skill purge must be documented (AC4)'],
    [/sweep/i,
      'the post-adoption sweep must be documented (AC4 — purge without sweep leaves dead names)'],
    [/doctor output first/i,
      'support must start from the doctor output (AC5)'],
  ]) {
    if (!marker.test(installText))
      err(`docs/installation.md: missing onboarding marker ${marker} — ${why}`);
  }
  // Region discipline (Spec-axis finding): a global /Verify:/ passes while
  // the changed steps carry none. The adoption region and the de-adoption
  // region each carry their own Verify: line, so coverage is positional,
  // not incidental.
  const adoptRegion = installText.slice(
    installText.indexOf('## Adopting into an existing project'),
    installText.indexOf('### De-adoption'),
  );
  const deadoptRegion = installText.slice(installText.indexOf('### De-adoption'));
  for (const [label, region] of [['adoption', adoptRegion], ['de-adoption', deadoptRegion]]) {
    if (!/Verify:/.test(region))
      err(`docs/installation.md: ${label} region carries no Verify: line — verification must sit on the changed steps (AC1), not only on veto rows`);
  }
}

// ---- 38. Remaining-harness verdicts (HARD) ----
// Origin: full-enforcement ticket 03 (AC4/AC5). Every harness without a veto
// carries a written verdict — OMO names why audit-only is its ceiling, and
// omp/Devin carry dated live-proof plans with a review-by date. A silent gap
// reads as an oversight; a dated verdict reads as an owned decision.
{
  const compatText = readFileSync(join(ROOT, 'docs', 'compatibility.md'), 'utf8');
  for (const [marker, why] of [
    [/OMO verdict/i,
      'OMO must carry a written verdict: veto adapter or why audit-only is the ceiling (AC4)'],
    [/live-proof plan/i,
      'omp/Devin must carry dated live-proof plans, not an open-ended doc-first (AC5)'],
    [COMPAT_REVIEW_BY_RE,
      'the live-proof plans need a review-by date, or doc-first has no expiry (AC5)'],
  ]) {
    if (!marker.test(compatText))
      err(`docs/compatibility.md: missing verdict marker ${marker} — ${why}`);
  }
}

// ---- 39. Every delegation brief binds VERIFY + TIMEBOX + PARTIAL (HARD) ----
// Origin: findings-adaptation ticket 02 (AC4; J2 9-field brief, adapted). Two
// failure modes the J2 corpus found: a brief with no exact verification
// command leaves "verified" to the delegate's judgement (fabricated done),
// and a brief with no timebox has no partial-return trigger (silent overrun
// or a stalled delegate nobody collects). Scoped to §5 AND to make-it-so's
// delegation section — the two surfaces that WRITE briefs — so a mention
// elsewhere cannot pass; the template-scoped doctrine of check 33. The
// filled-example marker is separate from the placeholders on purpose: AC4
// asks for a template AND satu contoh terisi, and a template alone teaches
// the shape without ever showing the substance.
{
  const briefStart = agentsText2.indexOf('## 5. Delegation discipline');
  const briefEnd = agentsText2.indexOf('## 6.');
  const briefRegion = briefStart >= 0 && briefEnd > briefStart
    ? agentsText2.slice(briefStart, briefEnd) : '';
  if (!briefRegion)
    err('AGENTS.md §5 delegation discipline section missing — the brief contract must live where briefs are written');
  else
    for (const [marker, why] of [
      [/VERIFY: </,
        'the brief template must carry the VERIFY field with an exact-command placeholder — "run the tests" is not a command'],
      [/TIMEBOX: </,
        'the brief template must carry the TIMEBOX field — an unbounded brief has no partial-return trigger'],
      [/PARTIAL: </,
        'the brief template must carry the PARTIAL field — the shape of what returns when the box expires'],
      [/VERIFY: node /,
        'the brief contract must ship one FILLED example (a concrete command), not only placeholders — AC4 asks for template + satu contoh terisi'],
    ]) {
      if (!marker.test(briefRegion))
        err(`AGENTS.md §5 brief contract: missing ${marker} — ${why}`);
    }
  for (const [marker, why] of [
    [/VERIFY:/, 'make-it-so writes briefs — its delegation section must name the VERIFY field'],
    [/TIMEBOX/, 'make-it-so must name TIMEBOX — the executor-side half of the contract'],
    [/PARTIAL/, 'make-it-so must name PARTIAL — the expiry-return shape'],
  ]) {
    if (!marker.test(makeItSoText))
      err(`make-it-so delegation section: missing ${marker} — ${why}`);
  }
}

// ---- 40. The autonomy ladder decays read-time, per harness (HARD) ----
// Origin: findings-adaptation ticket 03 (AC5, spec US5). Trust must never be
// grant-and-forget: the adopter-facing doc must state the rungs, the decay
// window, and that the level is COMPUTED at read time (no stored level to
// rot — the auto-downgrade state machine the spec rejected). Guarded where
// the adopter reads it, next to the very table the ladder parses.
{
  const compatText40 = readFileSync(join(ROOT, 'docs', 'compatibility.md'), 'utf8');
  for (const [marker, why] of [
    [/audit-only\s*→\s*veto-proven\s*→\s*trusted/,
      'the doc must name the three rungs in ladder order (spec US5)'],
    [/30-day|30 days|DECAY_DAYS/,
      'the doc must state the decay window — a ladder without a window is a grant-and-forget with nicer words'],
    [/read[- ]time/i,
      'the doc must state decay is computed at read time (nothing mutates the table; promotion needs fresh human proof)'],
    [/autonomy-ladder\.mjs/,
      'the doc must point at the CLI that computes the ladder, or the rule stays prose-only'],
  ]) {
    if (!marker.test(compatText40))
      err(`docs/compatibility.md autonomy ladder: missing ${marker} — ${why}`);
  }
  if (!existsSync(join(ROOT, 'scripts', 'autonomy-ladder.mjs')))
    err('scripts/autonomy-ladder.mjs missing — the ladder must be a computed verdict, not a table claim');
}

}
