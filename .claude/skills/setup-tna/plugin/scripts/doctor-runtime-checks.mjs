/**
 * doctor-runtime-checks.mjs — the runtime-floor and hook-liveness lane.
 *
 * Extracted from doctor.mjs in the lane-splitting refactor (whale paydown,
 * same F29 pattern as gate-hook.mjs -> gate-floor/gate-prompt/gate-fastpath/
 * gate-veto): overlay-registry validation, out-of-process gate-hook loading,
 * onboarding consent, discipline-floor resolution, and receipt-staleness
 * surfacing. Every logic line below is verbatim from the pre-split
 * doctor.mjs; the exported async run seam is the only mechanical addition.
 * No behavior change is intended or permitted here.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { overlayVerdict, grandfatherVerdict, floorVerdict, resolveFloor, ROUTER_CANDIDATES } from './doctor-checks.mjs';
import { parseStamp } from './onboarding.mjs';

export async function runRuntimeChecks({ cwd, ROOT, repoMode, hooksWired, skillsFound, pass, warn, fail }) {
// ---- O. Overlay registry (decision composition 04; spec AC9/AC10/AC16) ----
// Trust COMPUTED at read time: every doctor run re-scans the registry — a
// mutated file changes the verdict with no cache in between (the
// computed-verdict culture, never a cached table claim). Deliberately OUTSIDE
// the ledgerPath block: the overlay tier is independent of the ledger, and
// the first version nested it inside — a checkout with no ledger saw no
// overlay verdict at all (the live P-tests caught it). The scan and the
// budget-omission count run through the SAME seam the session hook uses
// (scanSessionOverlays), so the number the doctor prints is the number the
// session would omit. Defects fail by name.
{
  let scanSessionOverlays = null;
  try { ({ scanSessionOverlays } = await import('./gate-floor.mjs')); } catch { /* reported by the G section below */ }
  const r = scanSessionOverlays ? scanSessionOverlays(cwd) : null;
  if (!r) {
    pass('overlay tier not present (optional — .trust/skills-overlay/)');
  } else {
    const ov = overlayVerdict({ errors: r.errors, entryCount: r.entries.length, omittedCount: r.omitted.length, tierPresent: existsSync(join(cwd, '.trust', 'skills-overlay')) });
    for (const l of ov.lines) { if (ov.level === 'fail') fail(l); else if (ov.level === 'warn') warn(l); else pass(l); }
  }
}

let gateHookAdapterSelfTest = 'not run';
// ---- G. The gate hook loads, proven OUT OF PROCESS (2026-11-03) ----
// The hook fails open by design, so a hook that cannot even LOAD is invisible:
// Node exits 1 before main() runs, and `--self-check` lives inside the same
// module. A doctor that imports the hook cannot see it either — it dies on the
// same throw (that is exactly what happened before this section existed). So
// the proof spawns the hook in a SEPARATE process and reads the answer:
//   - exit 0                            → loaded (the --self-check path ran)
//   - exit 0 + a `systemMessage` warning → the hook itself reported a load
//                                          failure and stayed fail-open
//   - any non-zero exit                  → a real installation defect, named
// A hook tree that is absent is not a defect here (adopter mode installs no
// hooks); the C2 section already reports whether any gate is wired at all.
{
  const hookCandidates = [join(ROOT, 'scripts', 'gate-hook.mjs'), join(cwd, 'scripts', 'gate-hook.mjs')];
  const hookPath = hookCandidates.find((p) => existsSync(p));
  if (!hookPath) {
    pass('gate hook not present in this install (nothing to load — see the C2 verdict)');
  } else {
    let probe = null;
    try {
      probe = spawnSync(process.execPath, [hookPath, '--self-check'], { cwd, encoding: 'utf8', timeout: 60000 });
    } catch { probe = null; }
    const out = `${probe?.stdout ?? ''}${probe?.stderr ?? ''}`;
    if (!probe || probe.status === null) {
      gateHookAdapterSelfTest = 'unproven — probe did not complete';
      warn(`gate hook could not be probed (${probe?.error?.code ?? 'no result'}) — reachability unproven`);
    } else if (probe.status !== 0) {
      gateHookAdapterSelfTest = `failed (exit ${probe.status})`;
      const why = (out.split('\n').find((l) => /Error|error/.test(l)) ?? out.split('\n')[0] ?? '').trim();
      fail(`gate hook FAILS TO LOAD (exit ${probe.status}) — the floor and the veto are inactive this session :: ${why}`);
    } else if (/could not load its modules/i.test(out)) {
      gateHookAdapterSelfTest = 'failed — module load failure reported by the hook';
      fail(`gate hook reports a module load failure — the floor and the veto are INACTIVE :: ${out.split('\n')[0].trim()}`);
    } else if (/router: NOT FOUND/i.test(out) || /classifier: NOT FOUND/i.test(out)) {
      gateHookAdapterSelfTest = 'incomplete — hook loaded but resolved no router/classifier';
      warn(`gate hook loads but resolves nothing: ${out.split('\n').filter((l) => /NOT FOUND/.test(l)).join(' | ')}`);
    } else {
      gateHookAdapterSelfTest = 'passed — gate-hook --self-check in a subprocess';
      pass(`gate hook loads and resolves its inputs (exit 0, --self-check)`);
    }
  }
}

// ---- ON. Onboarding consent (onboarding spec; AC12/AC13) ----
// The stamp is read fresh every run (computed at read time). A working
// install with no stamp is GRANDFATHERED — warn naming the CLI, never
// fail, so the update never reddens a machine that already works. A stamp
// that declines a component is recorded by name, loudly: a lighter install
// is a visible decision, never a silent one.
{
  let stamp = null;
  try { stamp = parseStamp(readFileSync(join(cwd, '.trust', 'onboarding.json'), 'utf8')); } catch { /* no stamp */ }
  if (!stamp) {
    const gv = grandfatherVerdict({ hooksWired, skillsFound });
    if (gv.level === 'warn') warn(gv.message);
    else pass(gv.message);
  } else {
    const declined = ['floor', 'hooks', 'overlays', 'evidenceGate'].filter((c) => stamp.components[c] === false);
    if (declined.length)
      warn(`onboarding consent: declined at onboarding (mechanically OFF): ${declined.join(', ')} — a lighter install is a visible decision`);
    else
      pass('onboarding consent: all components consented');
  }
}

// ---- C14. Discipline floor resolvable from the project's own router ----
// A merged adoption keeps the project's router as the only router and
// cherry-picks the framework's gates into it — a merge that drops the
// MANDATORY section or the Iron Laws leaves every FILE C1 checks present
// while the floor injection emits a NOT FOUND half (reinject.mjs exits 1).
// That is a silent hole no file-presence check sees: the install reports
// healthy on a floor that cannot be read back. This check resolves the floor
// from the router text itself — the same extraction the session injection
// uses — and weighs the verdict against the onboarding stamp's floor
// consent. resolveFloor imports reinject.mjs DYNAMICALLY, so a payload
// missing that file degrades this block to a named warn instead of killing
// the report (the K12 lesson: the checker must outlive the defect).
{
  const scanned = ROUTER_CANDIDATES.filter((f) => existsSync(join(cwd, f)));
  const routerText = scanned
    .map((f) => { try { return readFileSync(join(cwd, f), 'utf8'); } catch { return ''; } })
    .join('\n\n');
  let floorConsented = null;
  try {
    const s = parseStamp(readFileSync(join(cwd, '.trust', 'onboarding.json'), 'utf8'));
    floorConsented = s ? s.components.floor : null;
  } catch { /* unreadable stamp = unknown consent */ }
  try {
    const { lawsFound, mandatoryFound } = await resolveFloor(routerText);
    const res = floorVerdict({ mode: repoMode ? 'repo' : 'adopter', floorConsented, filesScanned: scanned, lawsFound, mandatoryFound });
    if (res.level === 'fail') fail(res.message);
    else if (res.level === 'warn') warn(res.message);
    else pass(res.message);
  } catch (e) {
    warn(`floor resolution could not run — ${e && e.message ? e.message : 'unknown error'}`);
  }
}

// ---- RS. Receipt staleness + grandfather (receipt-enforcement 06) ----
// The doctor surfaces the claims awaiting re-verification and the
// grandfathered pre-feature count as warns at session start (trust decays
// with time; the audit carries the hard rule).
{
  try {
    const ledgerText = readFileSync(join(cwd, '.trust', 'progress.txt'), 'utf8');
    const { auditLedgerReceipts } = await import('./receipt-enforcement.mjs');
    const { readTriagePolicy, triageStaleClaims } = await import('./ledger-audit.mjs');
    const rr = auditLedgerReceipts({ ledgerText, today: new Date(), root: cwd });
    for (const w of rr.warns) warn(w);
    const staleTriage = triageStaleClaims(rr.stale, readTriagePolicy(cwd));
    if (staleTriage.actionable.length)
      warn(`receipt staleness: ${staleTriage.actionable.length} ledger claim(s) older than the window await re-verification (re-run their cited gates before gating)`);
    if (staleTriage.note) pass(staleTriage.note);
  } catch { /* no ledger — nothing to surface */ }
}

  return { gateHookAdapterSelfTest };
}
