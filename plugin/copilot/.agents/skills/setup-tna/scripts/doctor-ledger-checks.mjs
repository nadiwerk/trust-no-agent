/**
 * doctor-ledger-checks.mjs — the ledger/corrective-tier audit lane.
 *
 * Extracted from doctor.mjs in the lane-splitting refactor (whale paydown,
 * same F29 pattern as gate-hook.mjs -> gate-floor/gate-prompt/gate-fastpath/
 * gate-veto): C4 ledger privacy/location, C4b enforcement-liveness beacon,
 * C5 corrective-tier starvation, C7 ledger audit rendering, and the C10 gate
 * meter. Every logic line below is verbatim from the pre-split doctor.mjs;
 * the exported async run seam is the only mechanical addition. No behavior
 * change is intended or permitted here.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { checkStarve, DEFAULT_GRACE_DAYS } from './corrective-tier.mjs';
import { pickLedgerPath, enforcementBeaconVerdict } from './doctor-checks.mjs';

export async function runLedgerChecks({ cwd, ROOT, repoMode, pass, warn, fail }) {
// ---- C4. ledger ----
// Two legitimate ledger locations: the upstream `.trust/progress.txt` (private,
// gitignored) and the adopter router's `progress.txt` at the project root
// (tracked, project convention). Doctor must read whichever exists — it used to
// assume the former, so on a real adopter ledger the audit never ran at all.
const trust = join(cwd, '.trust');
const { path: ledgerRel, shadowed } = pickLedgerPath({
  hasTrustLedger: existsSync(join(trust, 'progress.txt')),
  hasRootLedger: existsSync(join(cwd, 'progress.txt')),
});
const ledgerPath = ledgerRel ? join(cwd, ledgerRel) : null;
if (shadowed)
  warn(`two ledgers found: auditing "${ledgerRel}" while "${shadowed}" also exists — the audit reads one file, so say which is canonical or the other will shadow it silently`);
if (!existsSync(trust)) {
  warn('.trust/ ledger not created yet — created on first ship-log entry; add .trust/ to .gitignore to keep it private');
} else {
  try {
    const out = execFileSync('git', ['check-ignore', '.trust/progress.txt'], { cwd, encoding: 'utf8' });
    if (out.trim()) pass('.trust/ confirmed gitignored');
    else fail('.trust/ exists but is NOT gitignored — add .trust/ to .gitignore (private ledger)');
  } catch {
    // exit 1 = not ignored; exit 128 = not a git repo — distinguish
    try { execFileSync('git', ['rev-parse', '--git-dir'], { cwd, encoding: 'utf8' }); fail('.trust/ exists but is NOT gitignored — add .trust/ to .gitignore (private ledger)'); }
    catch { warn('not inside a git repo — cannot verify .trust/ is gitignored'); }
  }
}

// ---- C4b. enforcement-liveness beacon (F26 detector) ----
// gate-hook writes .trust/tna-enforcement-alive.json at every SessionStart
// since 1.1.4. A project whose ledger exists with no beacon either ran before
// the detector or ran with enforcement silently inert — the non-reproducing
// droid cold-start anomaly given a recurrence surface. WARN only: the beacon
// is observability, never installation proof.
{
  const beaconPath = join(trust, 'tna-enforcement-alive.json');
  let beaconTs = null;
  try { beaconTs = JSON.parse(readFileSync(beaconPath, 'utf8'))?.ts ?? null; } catch { beaconTs = null; }
  const verdict = enforcementBeaconVerdict({ beaconExists: existsSync(beaconPath), beaconTs, ledgerExists: Boolean(ledgerPath) });
  if (verdict?.level === 'warn') warn(verdict.message);
  else if (verdict?.level === 'pass') pass(verdict.message);
}

// ---- C5. corrective tier enforced (grace, then hard) ----
// lessons.md is the corrective memory tier; its writers are the make-it-so
// repair loop and the receipts lesson capture (see eval.mjs check 18). A
// ledger that grows while lessons.md never appears means lessons are being
// skipped. checkStarve (corrective-tier.mjs) turns that drift into a signal:
// WARN during the grace period, FAIL once grace is exhausted — after grace,
// lesson capture is mandatory, not optional.
if (ledgerPath) {
  const lessonsPath = join(trust, 'lessons.md');
  let ledgerText = '';
  try { ledgerText = readFileSync(ledgerPath, 'utf8'); } catch { ledgerText = 'unreadable'; }
  const graceDays = Number(process.env.TNA_DOCTOR_GRACE_DAYS ?? '') || DEFAULT_GRACE_DAYS;
  const res = checkStarve({
    ledgerText,
    lessonsExists: existsSync(lessonsPath),
    today: new Date(),
    graceDays,
  });
  if (res.level === 'fail') fail(res.message);
  else if (res.level === 'warn') warn(res.message);
  else pass('corrective tier healthy (lessons.md exists)');

  // ---- C7. ledger audit (Loaded:-gap / visual-gate / context-gap) ----
  // The audit is WARN, not FAIL: the ledger is private working memory and its
  // format is agent-written, so findings are leads for the next session to fix
  // (add the missing line or load the skill), not installation defects. The
  // verdict is three-valued (ledgerVerdict): "clean" and "unprovable" must not
  // print the same line — a blind audit reported as clean is the false green
  // this framework exists to prevent. Decision logic lives in ledger-audit.mjs,
  // tested by ledger-audit.test.mjs + doctor.test.mjs.
  try {
    const { auditLedger, ledgerVerdict, formatFindingGroup, formatFindingGroupNextDay, formatGrandfatheredByEntry } = await import('./ledger-audit.mjs');
    const { rollupLedgerFindings, gateFindingVerdict } = await import('./doctor-checks.mjs');
    // M8 needs the corrective tier's text (the L7 seam: omitted means M8 stays
    // silent). Read next to the ledger, degrade to null when the file is absent
    // — checkStarve above already reports a missing tier, so M8 must not turn
    // the same absence into a per-entry finding (one defect, one signal).
    let lessonsText = null;
    try { lessonsText = readFileSync(lessonsPath, 'utf8'); } catch { lessonsText = null; }
    const { findings, gaps, stats, triage } = auditLedger({ ledgerText, today: new Date(), lessonsText, root: cwd });
    const verdict = ledgerVerdict({ findings, gaps });
    if (verdict.level === 'clean') pass(`${verdict.message} — ${ledgerRel}`);
    // Findings present: the rollup line REPLACES the verdict wall (A+C, Master
    // 2026-10-14) — dev mode collapses to one badge line; adopters get the
    // rollup + the per-kind detail under the threshold. Triage (item 18) means
    // `findings` here is already the actionable set; historical entries are
    // named separately below WITH their reason, never silently dropped.
    else if (repoMode)
      warn(`dev-mode ledger — ${rollupLedgerFindings({ findings, total: findings.length })} — detail: node scripts/ledger-audit.mjs --detail --no-fail`);
    else
      warn(rollupLedgerFindings({ findings, total: findings.length }) + ` — ${ledgerRel}`);
    if (triage?.active && triage.grandfathered?.length) {
      const perEntry = formatGrandfatheredByEntry(triage.grandfathered);
      pass(`ledger triage: ${triage.grandfathered.length} historical finding(s) grandfathered through ${triage.grandfatherThrough} — per entry: ${perEntry.join('; ')} — detail: node scripts/ledger-audit.mjs --detail --no-fail`);
    }
    // One line per KIND, not per finding: the first live adopter run printed 18
    // warning lines and buried the two real signals in the wall. A check that
    // fires on everything is a check nobody reads — so each kind gets a count,
    // its entry dates, and the producer's own summary line (formatFindingGroup
    // lives with the messages it formats, not here).
    const byKind = new Map();
    for (const f of findings) {
      if (!byKind.has(f.kind)) byKind.set(f.kind, []);
      byKind.get(f.kind).push(f);
    }
    // C8b — the gate's findings are annotated, never filtered (2026-09-29: the
    // first design suppressed them as duplicates; measurement showed 22 of 33
    // are entries the literal audit cannot see, so suppression would have thrown
    // away real signal). Every gate finding is reported; the count that overlaps
    // the literal audit is a number in the message.
    // Kinds that arrive in BULK get the per-day rollup; the rest keep the flat
    // listing (a handful of findings reads better as dates than as counts). A
    // threshold rather than a per-kind special case: measured 2026-09-29, the
    // adopter ledger's next-gap ran to 44 findings and read as a wall, while a
    // three-finding kind stays legible as-is — a number the reader cannot scan
    // is the defect, whatever kind produced it.
    // (A+C, Master 2026-10-14) The rollup line above replaces the wall when
    // findings are bulk; per-kind lines survive only in ADOPTER mode under the
    // threshold so a small real signal still shows its dates. Dev mode prints
    // the rollup only — the framework's own ledger is never an adopter's lead.
    const BULK_THRESHOLD = 8;
    if (!repoMode && findings.length > BULK_THRESHOLD) {
      for (const [kind, list] of byKind) {
        if (kind === 'gated-loaded-gap') continue; // annotated below
        warn(formatFindingGroupNextDay(kind, list));
      }
    }
    const gateList = byKind.get('gated-loaded-gap') || [];
    if (gateList.length && !repoMode && findings.length <= BULK_THRESHOLD) {
      warn(formatFindingGroup('gated-loaded-gap', gateList));
      warn(gateFindingVerdict({ gateFindings: gateList.length, literalFindings: (byKind.get('loaded-gap') || []).length }).message);
    }

    // ---- C10. gate meter (WARN-only, hardening-general 06/AC8) ----
    // "Kuat" is measured, not asserted: veto fires from the project's
    // veto-fire log, fake-compliance detections from this audit's own
    // findings, TRIGGER scores from the evals evidence log. Every source is
    // optional — an absent source reads as "no data yet" inside the message,
    // and the verdict is warn-level by Master decision (a missing meter is a
    // gap in knowledge, never an install defect), so this block cannot fail
    // the install it reports on.
    try {
      const { parseVetoLog, parseTriggerTable, meterVerdict } = await import('./gate-meter.mjs');
      let vetoFires = 0;
      let violations = {};
      try {
        const meter = parseVetoLog(readFileSync(join(cwd, '.trust', 'tna-gate-log.jsonl'), 'utf8'));
        vetoFires = meter.fires;
        violations = meter.violations;
      } catch { /* no log yet = no data yet */ }
      let triggerRows = [];
      try {
        const battery = join(ROOT, 'evals', 'self-trigger-log.md');
        if (existsSync(battery)) triggerRows = parseTriggerTable(readFileSync(battery, 'utf8'));
      } catch { /* unreadable table = no data yet */ }
      const fakeDetects = findings.filter((f) => f.kind === 'fake-compliance').length;
      warn(meterVerdict({ vetoFires, fakeDetects, triggerRows, violations }).message);
    } catch (e) {
      warn(`gate meter could not run — ${e && e.message ? e.message : 'unknown error'}`);
    }

  } catch (e) {
    // Name the real failure: this block now covers grouping and the M4 call, so
    // blaming an unreadable module for any crash here is the confident-false-
    // signal class the audit exists to kill (roast finding 2026-09-19).
    warn(`ledger audit could not run — ${e && e.message ? e.message : 'unknown error'}`);
  }

  // M4 — the anti-blind-spot stat, finally consumed (it was computed and read
  // by nobody; a component with no consumer fails silently, per AGENTS.md §5).
  try {
    const { blindSpotWarning } = await import('./doctor-checks.mjs');
    const { auditLedger } = await import('./ledger-audit.mjs');
    const { stats } = auditLedger({ ledgerText, today: new Date() });
    for (const msg of blindSpotWarning(stats)) warn(msg);
  } catch { /* the audit's own error above already reported; do not double-warn */ }
}

}
